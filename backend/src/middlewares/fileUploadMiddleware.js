import path from 'path';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { fileTypeFromBuffer } from 'file-type';
import mongoose from 'mongoose';
import Project from '../models/Project.js';

/**
 * File Upload Security Middleware & Validation Engine
 * Enforces strict 50 MB limits, upload rate limiting,
 * in-flight concurrency limiting, pre-Multer authorization,
 * magic-byte verification, MIME allowlisting, text validation,
 * and filename sanitization.
 */

export const MAX_FILE_SIZE_BYTES = 52428800; // 50 MB (matching Project schema)

/**
 * Evaluates whether an authenticated user is permitted to upload private files to a project.
 * Policy:
 * - Admin: allowed
 * - Project Owner (submittedBy): allowed
 * - Assigned Team Member (teamMembers[].user): allowed
 * - Assigned Faculty Guide: NOT allowed (faculty review projects, but do not author or upload files)
 * - Inactive users / external users: denied
 *
 * @param {Object} project - Project document or object
 * @param {Object} user - Authenticated user document or session object
 * @returns {boolean}
 */
export function canUserUploadToProject(project, user) {
  if (!project || !user || user.isActive === false) {
    return false;
  }

  const userId = String(user._id || user.id || '');
  if (!userId) return false;

  // 1. System Administrator
  if (user.role === 'admin') {
    return true;
  }

  // 2. Project Owner (submitting student)
  const ownerId = String(project.submittedBy?._id || project.submittedBy || '');
  if (ownerId && ownerId === userId) {
    return true;
  }

  // 3. Linked Team Member
  if (Array.isArray(project.teamMembers)) {
    const isTeamMember = project.teamMembers.some((member) => {
      const memberUserId = String(member.user?._id || member.user || '');
      return memberUserId && memberUserId === userId;
    });
    if (isTeamMember) {
      return true;
    }
  }

  // Assigned faculty guides (project.facultyGuides) are explicitly excluded from upload rights
  return false;
}

/**
 * Lightweight Pre-Multer Upload Authorization Middleware
 * Executes BEFORE handleSingleUpload('file') so that unauthorized users,
 * invalid IDs, or non-existent projects are rejected before buffering any multipart bytes.
 */
export const requireProjectUploadAccess = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!id || typeof id !== 'string' || !mongoose.isValidObjectId(id.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid project ID',
      });
    }

    if (!req.user || req.user.isActive === false) {
      return res.status(401).json({
        status: 'fail',
        message: 'Authentication required or account is inactive',
      });
    }

    const cleanId = id.trim();
    const project = await Project.findById(cleanId);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    if (!canUserUploadToProject(project, req.user)) {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: Only project owners, team members, or administrators can upload private project documents',
      });
    }

    // Pass validated project context to downstream controller to avoid duplicate DB query
    req.project = project;
    next();
  } catch (error) {
    next(error);
  }
};

/**
 * In-Flight Upload Concurrency Limiter (Per Process)
 * Enforces a maximum of 2 simultaneous active file upload operations per Node.js process.
 * Acquires a slot before Multer parses the multipart request.
 * Releases the slot exactly once across all outcomes:
 * - Normal response completion (res 'finish')
 * - Client disconnect / socket closure (res 'close')
 * - Request abort / error (req 'aborted', req 'error')
 */
const MAX_CONCURRENT_UPLOADS = 2;
let activeUploadsCount = 0;

export function getActiveUploadsCount() {
  return activeUploadsCount;
}

export function resetActiveUploadsCount() {
  activeUploadsCount = 0;
}

export const uploadConcurrencyLimiter = (req, res, next) => {
  if (activeUploadsCount >= MAX_CONCURRENT_UPLOADS) {
    return res.status(429).json({
      status: 'fail',
      message: 'Too many concurrent uploads in progress. Maximum 2 simultaneous uploads allowed per process. Please retry shortly.',
    });
  }

  // Acquire slot
  activeUploadsCount++;
  let released = false;

  const releaseSlot = () => {
    if (!released) {
      released = true;
      activeUploadsCount = Math.max(0, activeUploadsCount - 1);
    }
  };

  // Wire up lifecycle events to guarantee exactly-once release
  res.on('finish', releaseSlot);
  res.on('close', releaseSlot);
  req.on('aborted', releaseSlot);
  req.on('error', releaseSlot);

  next();
};

// Configure Multer memory storage with strict single-file and byte limits
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

/**
 * Dedicated rate limiter for private document uploads.
 * Restricts uploads to 30 requests per 15-minute window per IP.
 */
export const uploadLimiter = rateLimit({

  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req) => {
    if (process.env.NODE_ENV !== 'production' && req.headers['x-test-client-id']) {
      return `upload_test_${req.headers['x-test-client-id']}`;
    }
    return req.ip;
  },
  message: {
    status: 'fail',
    message: 'Too many upload requests. Please try again after 15 minutes.',
  },
});

/**
 * Multer single file upload handler with friendly error responses.
 */
export const handleSingleUpload = (fieldName = 'file') => {
  const multerMiddleware = upload.single(fieldName);

  return (req, res, next) => {
    multerMiddleware(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({
            status: 'fail',
            message: `File size exceeds the 50 MB limit (${MAX_FILE_SIZE_BYTES} bytes maximum)`,
          });
        }
        if (err.code === 'LIMIT_UNEXPECTED_FILE') {
          return res.status(400).json({
            status: 'fail',
            message: `Unexpected upload field. Please use '${fieldName}'`,
          });
        }
        return res.status(400).json({
          status: 'fail',
          message: err.message || 'File upload error',
        });
      }
      next();
    });
  };
};

// Strict list of disallowed executable, script, and web markup extensions
const DISALLOWED_EXTENSIONS = new Set([
  'exe', 'bat', 'cmd', 'sh', 'bin', 'msi', 'html', 'htm', 'xhtml',
  'svg', 'xml', 'js', 'mjs', 'ts', 'php', 'py', 'jar', 'vbs', 'com',
  'scr', 'dll', 'so', 'dylib', 'pif', 'ps1', 'vbe', 'wsf', 'reg'
]);

// Allowed document categories corresponding to Project privateFileSchema
export const ALLOWED_FILE_TYPES = [
  'circuit_schematic',
  'pcb_layout',
  'gerber_archive',
  'firmware_source',
  'full_technical_report',
  'bill_of_materials',
  'other',
];

// Recognized binary extensions and their canonical MIME types
const ALLOWED_BINARY_EXTENSIONS = {
  pdf: ['application/pdf'],
  zip: ['application/zip', 'application/x-zip-compressed'],
  gz: ['application/gzip', 'application/x-gzip'],
  tar: ['application/x-tar'],
  png: ['image/png'],
  jpg: ['image/jpeg'],
  jpeg: ['image/jpeg'],
};

// Recognized plain text extensions for code, CSV, and CAD manufacturing files
const ALLOWED_TEXT_EXTENSIONS = new Set([
  'txt', 'csv', 'c', 'h', 'cpp', 'hpp', 'ino', 'v', 'vhd', 'vhdl',
  'gbr', 'ger', 'drl', 'json', 'md'
]);

/**
 * Validates plain text buffers to ensure they contain safe printable characters
 * and no embedded binary null bytes or HTML/script injection vectors.
 */
function validateTextBuffer(buffer) {
  // Check the first 8 KB for binary null bytes
  const sampleSize = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleSize; i++) {
    const byte = buffer[i];
    // Check for null byte (common in binaries masquerading as text)
    if (byte === 0x00) {
      return { isValid: false, error: 'Binary null bytes detected in text file' };
    }
  }

  // Convert sample to string and check for dangerous injection signatures
  const sampleText = buffer.slice(0, sampleSize).toString('utf8').toLowerCase();
  const dangerousPatterns = [
    /<script/i,
    /<html/i,
    /<\?php/i,
    /<!doctype/i,
    /<svg/i,
    /<iframe/i,
    /javascript:/i,
    /onload=/i,
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(sampleText)) {
      return { isValid: false, error: 'Prohibited markup or script content detected in text file' };
    }
  }

  return { isValid: true };
}

/**
 * Sanitizes a filename: extracts the basename, strips path traversal,
 * replaces non-alphanumeric chars with underscores, and preserves the extension.
 */
export function sanitizeFileName(originalName = '') {
  const baseName = path.basename(originalName).trim();
  const ext = path.extname(baseName).toLowerCase().replace('.', '');
  const nameWithoutExt = path.basename(baseName, path.extname(baseName))
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 80);

  const cleanName = ext ? `${nameWithoutExt || 'file'}.${ext}` : (nameWithoutExt || 'file');
  return {
    cleanName,
    extension: ext,
  };
}

/**
 * Comprehensive validation engine for uploaded files:
 * 1. Verifies presence and non-zero size up to 50 MB.
 * 2. Checks filename extension against dangerous blacklist.
 * 3. Inspects magic-bytes from buffer using file-type.
 * 4. Cross-checks detected magic bytes against declared extension.
 * 5. Strictly inspects plain text/CSV files for null bytes and scripts.
 * 6. Validates category against Project schema enum.
 *
 * @param {Object} file - Multer file object
 * @param {string} declaredFileType - Category enum value
 * @returns {Promise<{ isValid: boolean, error?: string, sanitizedName?: string, mimeType?: string, extension?: string }>}
 */
export async function validateUploadedFile(file, declaredFileType) {
  if (!file || !file.buffer || file.buffer.length === 0) {
    return { isValid: false, error: 'No file uploaded or file is empty' };
  }

  if (file.buffer.length > MAX_FILE_SIZE_BYTES) {
    return {
      isValid: false,
      error: `File size exceeds the 50 MB limit (${file.buffer.length} bytes)`,
    };
  }

  // Validate declared category enum
  if (!declaredFileType || !ALLOWED_FILE_TYPES.includes(declaredFileType)) {
    return {
      isValid: false,
      error: `Invalid fileType. Allowed values: ${ALLOWED_FILE_TYPES.join(', ')}`,
    };
  }

  const { cleanName, extension } = sanitizeFileName(file.originalname);

  if (!extension) {
    return { isValid: false, error: 'Files must have a valid file extension' };
  }

  // Reject blacklisted dangerous extensions
  if (DISALLOWED_EXTENSIONS.has(extension)) {
    return {
      isValid: false,
      error: `File extension '.${extension}' is not permitted for security reasons`,
    };
  }

  // Magic byte inspection
  const detectedType = await fileTypeFromBuffer(file.buffer);

  if (detectedType) {
    // Binary file detected
    const allowedMimesForExt = ALLOWED_BINARY_EXTENSIONS[extension];

    // Reject if binary extension is not in our allowed binary list
    if (!allowedMimesForExt) {
      // Check if it's an unrecognized binary file
      return {
        isValid: false,
        error: `Binary file format '.${extension}' is not supported or does not match recognized extensions`,
      };
    }

    // Cross-check: detected MIME must match the declared extension's expected MIME
    if (!allowedMimesForExt.includes(detectedType.mime)) {
      return {
        isValid: false,
        error: `File content (${detectedType.mime}) does not match the extension '.${extension}'`,
      };
    }

    return {
      isValid: true,
      sanitizedName: cleanName,
      mimeType: detectedType.mime,
      extension,
    };
  }

  // If fileTypeFromBuffer returned undefined, check if it's an allowed text format
  if (ALLOWED_TEXT_EXTENSIONS.has(extension)) {
    const textValidation = validateTextBuffer(file.buffer);
    if (!textValidation.isValid) {
      return { isValid: false, error: textValidation.error };
    }

    let textMime = 'text/plain';
    if (extension === 'csv') textMime = 'text/csv';
    if (extension === 'json') textMime = 'application/json';

    return {
      isValid: true,
      sanitizedName: cleanName,
      mimeType: textMime,
      extension,
    };
  }

  return {
    isValid: false,
    error: `Unsupported file format '.${extension}'. Allowed extensions include PDF, ZIP, GZ, CSV, and code/manufacturing files`,
  };
}

export default {
  handleSingleUpload,
  uploadLimiter,
  validateUploadedFile,
  sanitizeFileName,
  canUserUploadToProject,
  requireProjectUploadAccess,
  uploadConcurrencyLimiter,
  getActiveUploadsCount,
  resetActiveUploadsCount,
  MAX_FILE_SIZE_BYTES,
  ALLOWED_FILE_TYPES,
};
