import { Router } from 'express';
import {
  getMyAccessRequests,
  getAccessRequestQueue,
  approveAccessRequestController,
  rejectAccessRequestController,
  revokeAccessGrantController,
} from '../controllers/projectAccessController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';
import { verifyCsrf } from '../middlewares/csrfMiddleware.js';

const router = Router();

/**
 * User Access Requests Routes
 * - Authenticated users can list their own access requests across all projects
 */
router.get(
  '/my-requests',
  requireAuth,
  getMyAccessRequests
);

/**
 * Faculty & Admin Access Request Management Queue
 * - Scoped to supervised projects for faculty guides; global institutional queue for admins
 */
router.get(
  '/queue',
  requireAuth,
  requireRole('faculty', 'admin'),
  getAccessRequestQueue
);

/**
 * Decision Endpoints (Approve, Reject, Revoke)
 * - Require faculty or admin role
 * - Enforce Synchronizer CSRF Token verification
 */
router.patch(
  '/:id/approve',
  requireAuth,
  requireRole('faculty', 'admin'),
  verifyCsrf,
  approveAccessRequestController
);

router.patch(
  '/:id/reject',
  requireAuth,
  requireRole('faculty', 'admin'),
  verifyCsrf,
  rejectAccessRequestController
);

router.patch(
  '/:id/revoke',
  requireAuth,
  requireRole('faculty', 'admin'),
  verifyCsrf,
  revokeAccessGrantController
);

export default router;
