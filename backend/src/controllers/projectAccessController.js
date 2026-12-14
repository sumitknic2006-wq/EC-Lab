import mongoose from 'mongoose';
import Project from '../models/Project.js';
import ProjectAccess from '../models/ProjectAccess.js';
import { checkProjectAccess, ACCESS_LEVELS } from '../services/projectAccessService.js';
import {
  submitAccessRequest,
  approveAccessRequest,
  rejectAccessRequest,
  revokeAccessGrant,
} from '../services/projectAccessRequestService.js';
import {
  toPrivateDocumentDTO,
  toPrivateDocumentListDTO,
  toAccessRequestDTO,
  toAccessRequestListDTO,
} from '../utils/projectDTO.js';
import {
  uploadFileToS3,
  generatePresignedDownloadUrl,
  deleteFileFromS3,
  generateStorageKey,
} from '../services/s3StorageService.js';
import { validateUploadedFile, canUserUploadToProject } from '../middlewares/fileUploadMiddleware.js';



/**
 * Helper to resolve project by ObjectId or unique slug.
 */
async function resolveProject(identifier) {
  if (!identifier || typeof identifier !== 'string') {
    return null;
  }
  const cleanId = identifier.trim();
  if (mongoose.isValidObjectId(cleanId)) {
    return Project.findById(cleanId);
  }
  return Project.findOne({ slug: cleanId.toLowerCase() });
}

/**
 * GET /api/v1/projects/:id/access-status
 * Checks the authenticated user's access status and permissions for a project.
 */
export const getProjectAccessStatus = async (req, res, next) => {
  try {
    const project = await resolveProject(req.params.id);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    const [viewCheck, downloadCheck] = await Promise.all([
      checkProjectAccess(project, req.user, ACCESS_LEVELS.VIEW_PRIVATE),
      checkProjectAccess(project, req.user, ACCESS_LEVELS.DOWNLOAD_ALL),
    ]);

    const activeRecord = await ProjectAccess.findOne({
      project: project._id,
      user: req.user._id,
    })
      .populate('project', 'title slug department academicYear category')
      .populate('user', 'name email rollNumber department')
      .populate('decidedBy', 'name email role')
      .sort({ createdAt: -1 });

    let accessType = 'none';
    if (viewCheck.isAuthorized) {
      accessType = viewCheck.reason || 'approved_grant';
    }

    return res.status(200).json({
      status: 'success',
      data: {
        access: {
          isAuthorized: viewCheck.isAuthorized,
          canViewPrivateDocs: viewCheck.isAuthorized,
          canDownloadSchematicsAndCode: downloadCheck.isAuthorized,
          accessLevel: downloadCheck.isAuthorized
            ? ACCESS_LEVELS.DOWNLOAD_ALL
            : viewCheck.isAuthorized
            ? ACCESS_LEVELS.VIEW_PRIVATE
            : null,
          reason: viewCheck.reason,
          expiresAt: activeRecord?.expiresAt || null,
          activeRequest: activeRecord ? toAccessRequestDTO(activeRecord) : null,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/projects/:id/files
 * Lists private document metadata for an authorized user.
 * Explicitly sanitizes and omits S3 storage keys and infrastructure URLs.
 */
export const getProjectPrivateFiles = async (req, res, next) => {
  try {
    const project = await resolveProject(req.params.id);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    const authCheck = await checkProjectAccess(project, req.user, ACCESS_LEVELS.VIEW_PRIVATE);
    if (!authCheck.isAuthorized) {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: Approved private document permission required',
        reason: authCheck.reason,
      });
    }

    return res.status(200).json({
      status: 'success',
      data: {
        files: toPrivateDocumentListDTO(project.privateFiles || []),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/projects/:id/access-requests
 * Submits a new private resource access request.
 */
export const submitAccessRequestController = async (req, res, next) => {
  try {
    const project = await resolveProject(req.params.id);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    const { purpose, accessLevel } = req.body;

    const result = await submitAccessRequest(project._id, req.user._id, {
      accessLevel: accessLevel || ACCESS_LEVELS.VIEW_PRIVATE,
      purpose,
    });

    if (!result.success) {
      const reasonMap = {
        purpose_required: { status: 400, message: 'Access request purpose is required' },
        purpose_exceeds_max_length: { status: 400, message: 'Purpose cannot exceed 500 characters' },
        invalid_access_level: { status: 400, message: 'Invalid access level requested' },
        missing_parameters: { status: 400, message: 'Project and purpose are required' },
        invalid_project_id: { status: 404, message: 'Invalid project identifier' },
        project_not_found: { status: 404, message: 'Project not found' },
        project_not_approved: { status: 400, message: 'Access requests can only be submitted for approved projects' },
        requester_is_admin: { status: 400, message: 'Administrators already have full institutional access' },
        requester_is_owner: { status: 400, message: 'Project owners already have full access to their projects' },
        requester_is_team_member: { status: 400, message: 'Team members already have full access to their projects' },
        requester_is_faculty_guide: { status: 400, message: 'Faculty guides already have full access to supervised projects' },
        active_grant_already_exists: { status: 409, message: 'You already possess an active approved access grant for this project' },
        pending_request_already_exists: { status: 409, message: 'A pending access request is already under evaluation for this project' },
        duplicate_active_request: { status: 409, message: 'An active access request or grant already exists for this project' },
      };

      const errorInfo = reasonMap[result.reason] || {
        status: 400,
        message: `Failed to submit access request: ${result.reason}`,
      };

      return res.status(errorInfo.status).json({
        status: 'fail',
        message: errorInfo.message,
        reason: result.reason,
      });
    }

    const populatedDoc = await ProjectAccess.findById(result.request._id)
      .populate('project', 'title slug department academicYear category')
      .populate('user', 'name email rollNumber department')
      .lean();

    return res.status(201).json({
      status: 'success',
      message: 'Access request submitted successfully for faculty/admin review',
      data: {
        request: toAccessRequestDTO(populatedDoc),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/access-requests/my-requests
 * Retrieves all access requests submitted by the currently authenticated user.
 */
export const getMyAccessRequests = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 10;
    const skip = (page - 1) * limit;

    const query = { user: req.user._id };

    if (req.query.status && typeof req.query.status === 'string') {
      const allowed = ['pending', 'approved', 'rejected', 'revoked', 'expired'];
      const st = req.query.status.trim().toLowerCase();
      if (allowed.includes(st)) {
        query.status = st;
      }
    }

    const [total, requests] = await Promise.all([
      ProjectAccess.countDocuments(query),
      ProjectAccess.find(query)
        .populate('project', 'title slug department academicYear category laboratory')
        .populate('decidedBy', 'name email role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return res.status(200).json({
      status: 'success',
      data: {
        requests: toAccessRequestListDTO(requests),
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/access-requests/queue
 * Retrieves pending and historical access requests for faculty and administrators.
 * Scoped by server session:
 * - Admin has global institutional queue access.
 * - Faculty sees requests for supervised projects only.
 * - Prevents self-review (requester cannot review their own request).
 */
export const getAccessRequestQueue = async (req, res, next) => {
  try {
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);

    const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 10;
    const skip = (page - 1) * limit;

    const filterConditions = [];

    // Security Gate 1: Exclude self-requests from reviewer queue
    filterConditions.push({ user: { $ne: req.user._id } });

    // Security Gate 2: Scoping by role
    if (req.user.role === 'admin') {
      // Global institutional oversight
    } else if (req.user.role === 'faculty') {
      // Find projects strictly supervised by this faculty member's verified ObjectId
      const supervisedProjects = await Project.find({
        'facultyGuides.faculty': req.user._id,
      }).select('_id').lean();

      const supervisedProjectIds = supervisedProjects.map((p) => p._id);
      filterConditions.push({ project: { $in: supervisedProjectIds } });
    } else {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: insufficient permissions',
      });
    }

    // Status filter
    const allowedStatuses = ['pending', 'approved', 'rejected', 'revoked', 'expired'];
    if (req.query.status && typeof req.query.status === 'string') {
      const st = req.query.status.trim().toLowerCase();
      if (st === 'all') {
        // all statuses
      } else if (allowedStatuses.includes(st)) {
        filterConditions.push({ status: st });
      } else {
        return res.status(400).json({
          status: 'fail',
          message: `Invalid status filter. Allowed values: ${allowedStatuses.join(', ')}, or 'all'`,
        });
      }
    } else {
      // Default to active pending requests requiring review
      filterConditions.push({ status: 'pending' });
    }

    // Optional project filter
    if (req.query.projectId && typeof req.query.projectId === 'string') {
      if (mongoose.isValidObjectId(req.query.projectId)) {
        filterConditions.push({ project: req.query.projectId });
      }
    }

    const query = filterConditions.length === 1 ? filterConditions[0] : { $and: filterConditions };

    const [total, requests] = await Promise.all([
      ProjectAccess.countDocuments(query),
      ProjectAccess.find(query)
        .populate('project', 'title slug department academicYear category laboratory')
        .populate('user', 'name email rollNumber department')
        .populate('decidedBy', 'name email role')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const totalPages = Math.ceil(total / limit) || 1;

    return res.status(200).json({
      status: 'success',
      data: {
        requests: toAccessRequestListDTO(requests),
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/access-requests/:id/approve
 * Approves a pending access request with an optional future expiry timestamp.
 */
export const approveAccessRequestController = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid access request ID',
      });
    }

    const { expiresAt } = req.body;

    const result = await approveAccessRequest(id, req.user._id, { expiresAt });

    if (!result.success) {
      const reasonMap = {
        invalid_request_id: { status: 400, message: 'Invalid access request ID' },
        request_not_found: { status: 404, message: 'Access request not found' },
        project_not_found: { status: 404, message: 'Associated project not found' },
        self_review_forbidden: { status: 403, message: 'Reviewers are forbidden from approving their own access requests' },
        owner_cannot_review: { status: 403, message: 'Student project owners cannot approve access requests' },
        unauthorized_reviewer: { status: 403, message: 'Access denied: You are not authorized to decide requests for this project' },
        expires_at_must_be_future_date: { status: 400, message: 'Expiry timestamp must be a valid future date' },
        concurrent_update_conflict: { status: 409, message: 'Concurrent modification conflict: request was updated by another action' },
      };

      const errorInfo = reasonMap[result.reason] || {
        status: 400,
        message: `Failed to approve access request: ${result.reason}`,
      };

      return res.status(errorInfo.status).json({
        status: 'fail',
        message: errorInfo.message,
        reason: result.reason,
      });
    }

    const populated = await ProjectAccess.findById(result.grant._id)
      .populate('project', 'title slug department academicYear category')
      .populate('user', 'name email rollNumber department')
      .populate('decidedBy', 'name email role')
      .lean();

    return res.status(200).json({
      status: 'success',
      message: 'Access request approved successfully',
      data: {
        grant: toAccessRequestDTO(populated),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/access-requests/:id/reject
 * Rejects a pending access request with mandatory constructive feedback reason.
 */
export const rejectAccessRequestController = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid access request ID',
      });
    }

    const { reason } = req.body;
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'A rejection reason is required',
      });
    }

    const result = await rejectAccessRequest(id, req.user._id, { reason });

    if (!result.success) {
      const reasonMap = {
        invalid_request_id: { status: 400, message: 'Invalid access request ID' },
        rejection_reason_required: { status: 400, message: 'A rejection reason is required' },
        reason_exceeds_max_length: { status: 400, message: 'Rejection reason cannot exceed 500 characters' },
        request_not_found: { status: 404, message: 'Access request not found' },
        project_not_found: { status: 404, message: 'Associated project not found' },
        self_review_forbidden: { status: 403, message: 'Reviewers are forbidden from rejecting their own access requests' },
        owner_cannot_review: { status: 403, message: 'Student project owners cannot reject access requests' },
        unauthorized_reviewer: { status: 403, message: 'Access denied: You are not authorized to decide requests for this project' },
        concurrent_update_conflict: { status: 409, message: 'Concurrent modification conflict: request was updated by another action' },
      };

      const errorInfo = reasonMap[result.reason] || {
        status: 400,
        message: `Failed to reject access request: ${result.reason}`,
      };

      return res.status(errorInfo.status).json({
        status: 'fail',
        message: errorInfo.message,
        reason: result.reason,
      });
    }

    const populated = await ProjectAccess.findById(result.record._id)
      .populate('project', 'title slug department academicYear category')
      .populate('user', 'name email rollNumber department')
      .populate('decidedBy', 'name email role')
      .lean();

    return res.status(200).json({
      status: 'success',
      message: 'Access request rejected successfully',
      data: {
        record: toAccessRequestDTO(populated),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/v1/access-requests/:id/revoke
 * Revokes an existing approved access grant with mandatory reason.
 */
export const revokeAccessGrantController = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid access grant ID',
      });
    }

    const { reason } = req.body;
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json({
        status: 'fail',
        message: 'A revocation reason is required',
      });
    }

    const result = await revokeAccessGrant(id, req.user._id, { reason });

    if (!result.success) {
      const reasonMap = {
        invalid_request_id: { status: 400, message: 'Invalid access grant ID' },
        revocation_reason_required: { status: 400, message: 'A revocation reason is required' },
        reason_exceeds_max_length: { status: 400, message: 'Revocation reason cannot exceed 500 characters' },
        grant_not_found: { status: 404, message: 'Access grant not found' },
        project_not_found: { status: 404, message: 'Associated project not found' },
        cannot_revoke_expired_grant: { status: 400, message: 'Cannot revoke an access grant that has already expired' },
        self_review_forbidden: { status: 403, message: 'Reviewers are forbidden from revoking their own access grants' },
        owner_cannot_review: { status: 403, message: 'Student project owners cannot revoke access grants' },
        unauthorized_reviewer: { status: 403, message: 'Access denied: You are not authorized to decide grants for this project' },
        concurrent_update_conflict: { status: 409, message: 'Concurrent modification conflict: grant was updated by another action' },
      };

      const errorInfo = reasonMap[result.reason] || {
        status: 400,
        message: `Failed to revoke access grant: ${result.reason}`,
      };

      return res.status(errorInfo.status).json({
        status: 'fail',
        message: errorInfo.message,
        reason: result.reason,
      });
    }

    const populated = await ProjectAccess.findById(result.record._id)
      .populate('project', 'title slug department academicYear category')
      .populate('user', 'name email rollNumber department')
      .populate('decidedBy', 'name email role')
      .lean();

    return res.status(200).json({
      status: 'success',
      message: 'Access grant revoked successfully',
      data: {
        record: toAccessRequestDTO(populated),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/v1/projects/:id/files
 * Securely uploads a private project document to S3 and registers its metadata.
 * Restricts upload permission to project owner, assigned team members, and admins.
 * Automatically cleans up the S3 object if MongoDB registration fails.
 */
export const uploadProjectPrivateFile = async (req, res, next) => {
  let uploadedStorageKey = null;
  let uploadedVersionId = null;
  let s3RollbackAttempted = false;

  const attemptUploadRollback = async () => {
    if (!uploadedStorageKey || s3RollbackAttempted) {
      return;
    }
    s3RollbackAttempted = true;
    try {
      const rollbackResult = await deleteFileFromS3(uploadedStorageKey, uploadedVersionId);
      if (!rollbackResult?.deleted) {
        console.error(
          `[S3 Upload Rollback Failed] reason=${rollbackResult?.reason || 'unknown'} hasVersionId=${Boolean(uploadedVersionId)}`
        );
      }
    } catch (cleanupErr) {
      console.error(
        `[S3 Upload Rollback Exception] errorName=${cleanupErr?.name || 'Error'} hasVersionId=${Boolean(uploadedVersionId)}`
      );
    }
  };

  try {
    const project = req.project || (await resolveProject(req.params.id));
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

    // Validate body metadata
    const { title, fileType } = req.body;
    if (!title || typeof title !== 'string' || title.trim().length < 3 || title.trim().length > 100) {
      return res.status(400).json({
        status: 'fail',
        message: 'File title is required and must be between 3 and 100 characters',
      });
    }

    // Validate uploaded file (size, extension, magic bytes, text validity)
    const validation = await validateUploadedFile(req.file, fileType);
    if (!validation.isValid) {
      return res.status(400).json({
        status: 'fail',
        message: validation.error,
      });
    }

    // Generate server-side unpredictable storage key
    const storageKey = generateStorageKey(project._id, validation.extension);

    // Test simulation hook for S3 failure in test environments
    if (process.env.NODE_ENV !== 'production' && req.headers['x-test-simulate-s3-failure'] === 'true') {
      throw new Error('Simulated S3 transmission failure');
    }

    // Stream buffer to AWS S3
    const uploadResult = await uploadFileToS3({
      buffer: req.file.buffer,
      storageKey,
      mimeType: validation.mimeType,
      originalFileName: validation.sanitizedName,
    });
    uploadedStorageKey = uploadResult?.storageKey || storageKey;
    uploadedVersionId = uploadResult?.versionId || null;

    // Test simulation hook for upload latency in test environments
    if (process.env.NODE_ENV !== 'production' && req.headers['x-test-simulate-delay-ms']) {
      const delayMs = parseInt(req.headers['x-test-simulate-delay-ms'], 10) || 0;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    // Atomically register file subdocument in MongoDB
    const newFileSubdoc = {
      title: title.trim(),
      fileType,
      storageKey,
      s3VersionId: uploadedVersionId,
      originalFileName: validation.sanitizedName,
      mimeType: validation.mimeType,
      fileSizeBytes: req.file.buffer.length,
      uploadedAt: new Date(),
    };

    let updatedProject;
    try {
      // Test simulation hook for MongoDB failure in test environments
      if (process.env.NODE_ENV !== 'production' && req.headers['x-test-simulate-db-failure'] === 'true') {
        throw new Error('Simulated MongoDB persistence failure for rollback testing');
      }

      updatedProject = await Project.findByIdAndUpdate(
        project._id,
        { $push: { privateFiles: newFileSubdoc } },
        { returnDocument: 'after', runValidators: true }
      );
    } catch (dbError) {
      // S3 / MongoDB Consistency: Compensate by deleting the exact uploaded S3 object version
      await attemptUploadRollback();
      throw dbError;
    }

    // Find the newly pushed subdocument to generate response DTO
    const savedFile = updatedProject.privateFiles[updatedProject.privateFiles.length - 1];

    return res.status(201).json({
      status: 'success',
      message: 'Private document uploaded and secured successfully',
      data: {
        file: toPrivateDocumentDTO(savedFile),
      },
    });
  } catch (error) {
    // If error occurred after upload but before completion, ensure S3 rollback
    await attemptUploadRollback();
    next(error);
  }
};

/**
 * GET /api/v1/projects/:id/files/:fileId/download
 * Generates a short-lived presigned download URL for an authorized user.
 * Strictly verifies 'download_schematics_and_code' access permission.
 * Never exposes storageKey in the client response.
 */
export const downloadProjectPrivateFile = async (req, res, next) => {
  try {
    const project = await resolveProject(req.params.id);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    // Strict Authorization Verification: Require DOWNLOAD_ALL before resolving file subdocuments
    const authCheck = await checkProjectAccess(project, req.user, ACCESS_LEVELS.DOWNLOAD_ALL);
    if (!authCheck.isAuthorized) {
      if (authCheck.grantedLevel === ACCESS_LEVELS.VIEW_PRIVATE) {
        return res.status(403).json({
          status: 'fail',
          message: 'Access denied: Downloading schematics and code requires approved download permission (view_private_docs is insufficient)',
          reason: 'insufficient_access_level',
        });
      }

      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: You do not have permission to download private files for this project',
        reason: authCheck.reason,
      });
    }

    // Locate the private file subdocument only after authorization succeeds
    const file = project.privateFiles?.id(req.params.fileId);
    if (!file) {
      return res.status(404).json({
        status: 'fail',
        message: 'Private document not found in this project',
      });
    }

    // Generate short-lived presigned download URL (300 seconds)
    const { downloadUrl, expiresInSeconds } = await generatePresignedDownloadUrl({
      storageKey: file.storageKey,
      originalFileName: file.originalFileName,
      mimeType: file.mimeType,
      expiresIn: 300,
    });

    return res.status(200).json({
      status: 'success',
      data: {
        downloadUrl,
        expiresInSeconds,
        file: toPrivateDocumentDTO(file),
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/v1/projects/:id/files/:fileId
 * Deletes a private document from S3 and removes its registration in MongoDB.
 * Restricted to project owner and administrators.
 */
const activeFileDeletes = new Set();

export const deleteProjectPrivateFile = async (req, res, next) => {
  let deleteLockKey = null;
  try {
    const project = await resolveProject(req.params.id);
    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found',
      });
    }

    // Authorization: Project owner or admin only
    const userId = String(req.user._id);
    const isOwner = String(project.submittedBy?._id || project.submittedBy) === userId;
    const isAdmin = req.user.role === 'admin';

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        status: 'fail',
        message: 'Access denied: Only project owners or administrators can delete project documents',
      });
    }

    // Locate the private file subdocument
    const file = project.privateFiles?.id(req.params.fileId);
    if (!file) {
      return res.status(404).json({
        status: 'fail',
        message: 'Private document not found in this project',
      });
    }

    // Prevent overlapping concurrent S3/DB delete races on the same document
    const candidateLockKey = `${String(project._id)}:${String(file._id)}`;
    if (activeFileDeletes.has(candidateLockKey)) {
      return res.status(409).json({
        status: 'fail',
        reason: 'concurrent_delete_in_progress',
        message: 'Document deletion is already in progress. Please refresh and try again.',
      });
    }
    deleteLockKey = candidateLockKey;
    activeFileDeletes.add(deleteLockKey);

    // Permanently delete target S3 object version (fails closed on legacy null-VersionId records in versioned storage)
    const deleteResult = await deleteFileFromS3(file.storageKey, file.s3VersionId ?? null);
    if (!deleteResult?.deleted) {
      const statusCode = deleteResult?.statusCode || 500;
      return res.status(statusCode).json({
        status: statusCode < 500 ? 'fail' : 'error',
        reason: deleteResult?.reason || 's3_delete_failed',
        message:
          deleteResult?.error ||
          'Failed to permanently delete file from storage; document metadata was preserved.',
      });
    }

    // Atomically pull file only if subdocument still exists (prevents inconsistent state across processes)
    const pullResult = await Project.updateOne(
      { _id: project._id, 'privateFiles._id': file._id },
      { $pull: { privateFiles: { _id: file._id } } }
    );
    if (!pullResult || pullResult.modifiedCount !== 1) {
      return res.status(409).json({
        status: 'fail',
        reason: 'concurrent_file_modification',
        message: 'Private document was concurrently removed or modified.',
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Private document removed successfully',
    });
  } catch (error) {
    next(error);
  } finally {
    if (deleteLockKey) {
      activeFileDeletes.delete(deleteLockKey);
    }
  }
};

export default {
  getProjectAccessStatus,
  getProjectPrivateFiles,
  submitAccessRequestController,
  getMyAccessRequests,
  getAccessRequestQueue,
  approveAccessRequestController,
  rejectAccessRequestController,
  revokeAccessGrantController,
  uploadProjectPrivateFile,
  downloadProjectPrivateFile,
  deleteProjectPrivateFile,
};

