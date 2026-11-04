import { Router } from 'express';
import {
  getPublicProjects,
  getPublicProjectBySlug,
  submitProject,
  getMySubmissions,
  getReviewQueue,
  reviewProject,
} from '../controllers/projectController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';
import { verifyCsrf } from '../middlewares/csrfMiddleware.js';
import { getProjectQrCode } from '../controllers/verificationController.js';
import { qrVerificationLimiter } from '../middlewares/rateLimiter.js';

const router = Router();

/**
 * Authenticated Student Project Submission Routes
 * - Requires active session authentication (requireAuth)
 * - Requires student or admin role (requireRole)
 * - Mutating routes require Synchronizer CSRF Token (verifyCsrf)
 */
router.post(
  '/',
  requireAuth,
  requireRole('student', 'admin'),
  verifyCsrf,
  submitProject
);

router.get(
  '/my-submissions',
  requireAuth,
  requireRole('student', 'admin'),
  getMySubmissions
);

/**
 * Faculty & Admin Project Review Workflow Routes
 * - Review queue retrieval for assigned faculty guides and admins
 * - State transition review endpoint (submitted -> under_review -> approved/rejected)
 * - Mutating review transitions require Synchronizer CSRF Token (verifyCsrf)
 */
import {
  getProjectAccessStatus,
  getProjectPrivateFiles,
  submitAccessRequestController,
  uploadProjectPrivateFile,
  downloadProjectPrivateFile,
  deleteProjectPrivateFile,
} from '../controllers/projectAccessController.js';
import {
  handleSingleUpload,
  uploadLimiter,
  requireProjectUploadAccess,
  uploadConcurrencyLimiter,
} from '../middlewares/fileUploadMiddleware.js';

router.get(
  '/review-queue',
  requireAuth,
  requireRole('faculty', 'admin'),
  getReviewQueue
);

router.patch(
  '/:id/review',
  requireAuth,
  requireRole('faculty', 'admin'),
  verifyCsrf,
  reviewProject
);

/**
 * Project Private Resource Access & Permissions Routes
 * - Check current user's access status & active request
 * - List private file metadata (authorized users only)
 * - Submit access request for private resources (authenticated with CSRF)
 * - Securely upload private project document (Pre-Multer auth, concurrency limiting, CSRF, 50MB limit)
 * - Generate short-lived presigned download URL (download_schematics_and_code permission required)
 * - Delete private document (owner/admin only with CSRF)
 */
router.get(
  '/:id/access-status',
  requireAuth,
  getProjectAccessStatus
);

router.get(
  '/:id/files',
  requireAuth,
  getProjectPrivateFiles
);

router.post(
  '/:id/files',
  requireAuth,
  uploadLimiter,
  verifyCsrf,
  requireProjectUploadAccess,
  uploadConcurrencyLimiter,
  handleSingleUpload('file'),
  uploadProjectPrivateFile
);

router.get(
  '/:id/files/:fileId/download',
  requireAuth,
  downloadProjectPrivateFile
);

router.delete(
  '/:id/files/:fileId',
  requireAuth,
  verifyCsrf,
  deleteProjectPrivateFile
);

router.post(
  '/:id/access-requests',
  requireAuth,
  verifyCsrf,
  submitAccessRequestController
);

/**
 * Public Project Repository Routes
 * Read-only access to approved academic projects.
 * NOTE: Specific subpaths like /:id/qrcode MUST be registered before /:slug.
 */
router.get('/', getPublicProjects);
router.get('/:id/qrcode', qrVerificationLimiter, getProjectQrCode);
router.get('/:slug', getPublicProjectBySlug);


export default router;
