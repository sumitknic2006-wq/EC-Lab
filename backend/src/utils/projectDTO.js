/**
 * EC LAB - Public Project DTO Utility
 * Transforms internal Project documents into public-safe responses using an explicit allowlist.
 * Ensures zero exposure of private files, storage keys, source code URLs, student roll numbers,
 * nfcTagUrl, or internal review and user identifiers.
 */

import { getCanonicalVerificationUrl, isValidQrIdentifier } from '../services/qrCodeService.js';

/**
 * Transforms an approved Project document into a public-safe detail DTO.
 * Includes the full abstract for individual project overview pages.
 *
 * @param {Object} project - Mongoose document or plain JavaScript object
 * @returns {Object|null} Public project DTO, or null if the project is missing or not approved
 */
export function toPublicProjectDTO(project) {
  if (!project) {
    return null;
  }

  // Support both Mongoose document instances and plain objects
  const doc = typeof project.toObject === 'function' ? project.toObject() : project;

  // Security gate: Only approved projects may appear publicly
  if (doc.status !== 'approved') {
    return null;
  }

  return {
    id: String(doc._id || doc.id),
    title: doc.title,
    slug: doc.slug,
    academicYear: doc.academicYear,
    semester: doc.semester,
    department: doc.department,
    laboratory: doc.laboratory,
    summary: doc.summary,
    abstract: doc.abstract,
    category: doc.category,
    tags: Array.isArray(doc.tags) ? doc.tags.map((tag) => String(tag)) : [],
    publicDemoVideoUrl: doc.publicDemoVideoUrl || null,
    flowchartImageUrl: doc.flowchartImageUrl || null,
    teamMembers: Array.isArray(doc.teamMembers)
      ? doc.teamMembers.map((member) => ({
          name: member.name,
          contribution: member.contribution ?? null,
        }))
      : [],
    facultyGuides: Array.isArray(doc.facultyGuides)
      ? doc.facultyGuides.map((guide) => ({
          name: guide.name,
          designation: guide.designation ?? null,
          department: guide.department ?? null,
        }))
      : [],
    qrCodeIdentifier: doc.qrCodeIdentifier,
    qrCodeAssetUrl: doc.qrCodeAssetUrl || null,
    canonicalUrl:
      doc.qrCodeIdentifier && isValidQrIdentifier(doc.qrCodeIdentifier)
        ? getCanonicalVerificationUrl(doc.qrCodeIdentifier)
        : null,
    isApproved: true,
    createdAt: doc.createdAt,
  };
}

/**
 * Transforms an approved Project document into a public-safe list item DTO.
 * Omits the full abstract to optimize mobile/catalogue payload size,
 * while preserving summary and other public metadata.
 *
 * @param {Object} project - Mongoose document or plain JavaScript object
 * @returns {Object|null} Public project list item DTO, or null if not approved
 */
export function toPublicProjectListItemDTO(project) {
  const detailDTO = toPublicProjectDTO(project);
  if (!detailDTO) {
    return null;
  }

  // Explicitly omit full abstract from list items for payload optimization
  const { abstract, ...listItemDTO } = detailDTO;
  return listItemDTO;
}

/**
 * Transforms an array of Project documents into an array of public-safe list DTOs,
 * filtering out any projects that are not approved and omitting the full abstract.
 *
 * @param {Array} projects - Array of Project documents
 * @returns {Array} Array of public project list item DTOs
 */
export function toPublicProjectListDTO(projects) {
  if (!Array.isArray(projects)) {
    return [];
  }
  return projects.map(toPublicProjectListItemDTO).filter(Boolean);
}

/**
 * Transforms a Project document into a student-facing submission DTO.
 * Used for project submission confirmations and the student's own submissions list.
 * Excludes private files, reviewer internal IDs, and private NFC endpoints.
 *
 * @param {Object} project - Mongoose document or plain JavaScript object
 * @returns {Object|null} Student-safe submission DTO
 */
export function toStudentProjectDTO(project) {
  if (!project) {
    return null;
  }

  const doc = typeof project.toObject === 'function' ? project.toObject() : project;

  return {
    id: String(doc._id || doc.id),
    title: doc.title,
    slug: doc.slug,
    academicYear: doc.academicYear,
    semester: doc.semester,
    department: doc.department,
    laboratory: doc.laboratory,
    summary: doc.summary,
    abstract: doc.abstract,
    category: doc.category,
    tags: Array.isArray(doc.tags) ? doc.tags.map((tag) => String(tag)) : [],
    publicDemoVideoUrl: doc.publicDemoVideoUrl || null,
    flowchartImageUrl: doc.flowchartImageUrl || null,
    sourceCodeRepository: doc.sourceCodeRepository
      ? {
          url: doc.sourceCodeRepository.url || null,
          isPrivate: Boolean(doc.sourceCodeRepository.isPrivate),
          accessNotes: doc.sourceCodeRepository.accessNotes || null,
        }
      : null,
    teamMembers: Array.isArray(doc.teamMembers)
      ? doc.teamMembers.map((member) => ({
          name: member.name,
          rollNumber: member.rollNumber,
          contribution: member.contribution ?? null,
        }))
      : [],
    facultyGuides: Array.isArray(doc.facultyGuides)
      ? doc.facultyGuides.map((guide) => ({
          name: guide.name,
          designation: guide.designation ?? null,
          department: guide.department ?? null,
        }))
      : [],
    qrCodeIdentifier: doc.qrCodeIdentifier,
    status: doc.status,
    canonicalUrl:
      doc.status === 'approved' && doc.qrCodeIdentifier && isValidQrIdentifier(doc.qrCodeIdentifier)
        ? getCanonicalVerificationUrl(doc.qrCodeIdentifier)
        : null,
    submittedBy: String(doc.submittedBy?._id || doc.submittedBy),
    reviewFeedback: doc.status === 'rejected' ? doc.reviewFeedback : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Transforms a Project document into a reviewer-facing DTO for faculty and admin review queues.
 * Includes student identity, academic metadata, and review history, but excludes
 * private S3 storage keys and physical NFC tag configuration URLs.
 *
 * @param {Object} project - Mongoose document or plain JavaScript object
 * @returns {Object|null} Reviewer-safe project DTO
 */
export function toReviewProjectDTO(project) {
  if (!project) {
    return null;
  }

  const doc = typeof project.toObject === 'function' ? project.toObject() : project;

  return {
    id: String(doc._id || doc.id),
    title: doc.title,
    slug: doc.slug,
    academicYear: doc.academicYear,
    semester: doc.semester,
    department: doc.department,
    laboratory: doc.laboratory,
    summary: doc.summary,
    abstract: doc.abstract,
    category: doc.category,
    tags: Array.isArray(doc.tags) ? doc.tags.map((tag) => String(tag)) : [],
    publicDemoVideoUrl: doc.publicDemoVideoUrl || null,
    flowchartImageUrl: doc.flowchartImageUrl || null,
    sourceCodeRepository: doc.sourceCodeRepository
      ? {
          url: doc.sourceCodeRepository.url || null,
          isPrivate: Boolean(doc.sourceCodeRepository.isPrivate),
          accessNotes: doc.sourceCodeRepository.accessNotes || null,
        }
      : null,
    teamMembers: Array.isArray(doc.teamMembers)
      ? doc.teamMembers.map((member) => ({
          name: member.name,
          rollNumber: member.rollNumber,
          contribution: member.contribution ?? null,
        }))
      : [],
    facultyGuides: Array.isArray(doc.facultyGuides)
      ? doc.facultyGuides.map((guide) => ({
          faculty: guide.faculty ? String(guide.faculty._id || guide.faculty) : null,
          name: guide.name,
          designation: guide.designation ?? null,
          department: guide.department ?? null,
        }))
      : [],
    qrCodeIdentifier: doc.qrCodeIdentifier,
    status: doc.status,
    submittedBy: typeof doc.submittedBy === 'object' && doc.submittedBy !== null
      ? {
          id: String(doc.submittedBy._id || doc.submittedBy.id),
          name: doc.submittedBy.name || null,
          email: doc.submittedBy.email || null,
          rollNumber: doc.submittedBy.rollNumber || null,
          department: doc.submittedBy.department || null,
        }
      : String(doc.submittedBy),
    reviewedBy: doc.reviewedBy
      ? (typeof doc.reviewedBy === 'object' && doc.reviewedBy !== null
          ? {
              id: String(doc.reviewedBy._id || doc.reviewedBy.id),
              name: doc.reviewedBy.name || null,
              email: doc.reviewedBy.email || null,
              role: doc.reviewedBy.role || null,
            }
          : String(doc.reviewedBy))
      : null,
    reviewedAt: doc.reviewedAt || null,
    reviewFeedback: doc.reviewFeedback || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Transforms an array of Project documents into an array of reviewer-safe project DTOs.
 *
 * @param {Array} projects - Array of Project documents
 * @returns {Array} Array of review project DTOs
 */
export function toReviewProjectListDTO(projects) {
  if (!Array.isArray(projects)) {
    return [];
  }
  return projects.map(toReviewProjectDTO).filter(Boolean);
}

/**
 * Transforms an internal private file subdocument into a client-safe DTO.
 * Explicitly excludes storageKey and internal S3 storage infrastructure paths.
 *
 * @param {Object} file - File subdocument or plain object
 * @returns {Object|null} Client-safe private document DTO
 */
export function toPrivateDocumentDTO(file) {
  if (!file) {
    return null;
  }

  const doc = typeof file.toObject === 'function' ? file.toObject() : file;

  return {
    id: String(doc._id || doc.id),
    title: doc.title,
    fileType: doc.fileType,
    originalFileName: doc.originalFileName,
    mimeType: doc.mimeType,
    fileSizeBytes: doc.fileSizeBytes,
    uploadedAt: doc.uploadedAt,
  };
}

/**
 * Transforms an array of private file subdocuments into an array of client-safe DTOs.
 *
 * @param {Array} files
 * @returns {Array}
 */
export function toPrivateDocumentListDTO(files) {
  if (!Array.isArray(files)) {
    return [];
  }
  return files.map(toPrivateDocumentDTO).filter(Boolean);
}

/**
 * Transforms a ProjectAccess document into an access-request DTO.
 * Sanitizes project, user, and reviewer attributions.
 *
 * @param {Object} request - ProjectAccess document or plain object
 * @returns {Object|null} Sanitized access request DTO
 */
export function toAccessRequestDTO(request) {
  if (!request) {
    return null;
  }

  const doc = typeof request.toObject === 'function' ? request.toObject() : request;

  let projectData = null;
  if (doc.project) {
    if (typeof doc.project === 'object' && doc.project !== null) {
      projectData = {
        id: String(doc.project._id || doc.project.id),
        title: doc.project.title || null,
        slug: doc.project.slug || null,
        department: doc.project.department || null,
        academicYear: doc.project.academicYear || null,
        category: doc.project.category || null,
      };
    } else {
      projectData = String(doc.project);
    }
  }

  let userData = null;
  if (doc.user) {
    if (typeof doc.user === 'object' && doc.user !== null) {
      userData = {
        id: String(doc.user._id || doc.user.id),
        name: doc.user.name || null,
        email: doc.user.email || null,
        rollNumber: doc.user.rollNumber || null,
        department: doc.user.department || null,
      };
    } else {
      userData = String(doc.user);
    }
  }

  let decidedByData = null;
  if (doc.decidedBy) {
    if (typeof doc.decidedBy === 'object' && doc.decidedBy !== null) {
      decidedByData = {
        id: String(doc.decidedBy._id || doc.decidedBy.id),
        name: doc.decidedBy.name || null,
        email: doc.decidedBy.email || null,
        role: doc.decidedBy.role || null,
      };
    } else {
      decidedByData = String(doc.decidedBy);
    }
  }

  return {
    id: String(doc._id || doc.id),
    project: projectData,
    user: userData,
    accessLevel: doc.accessLevel,
    status: doc.status,
    purpose: doc.purpose,
    decidedBy: decidedByData,
    decidedAt: doc.decidedAt || null,
    expiresAt: doc.expiresAt || null,
    rejectionReason: doc.rejectionReason || null,
    revocationReason: doc.revocationReason || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * Transforms an array of ProjectAccess documents into an array of sanitized access request DTOs.
 *
 * @param {Array} requests
 * @returns {Array}
 */
export function toAccessRequestListDTO(requests) {
  if (!Array.isArray(requests)) {
    return [];
  }
  return requests.map(toAccessRequestDTO).filter(Boolean);
}

export default {
  toPublicProjectDTO,
  toPublicProjectListItemDTO,
  toPublicProjectListDTO,
  toStudentProjectDTO,
  toReviewProjectDTO,
  toReviewProjectListDTO,
  toPrivateDocumentDTO,
  toPrivateDocumentListDTO,
  toAccessRequestDTO,
  toAccessRequestListDTO,
};


