import { Router } from 'express';
import { getFacultyDirectory } from '../controllers/facultyController.js';
import { requireAuth } from '../middlewares/authMiddleware.js';

const router = Router();

/**
 * Verified Faculty Directory Routes (/api/v1/faculty)
 * - Requires active session authentication (requireAuth)
 * - Returns only active faculty accounts with minimal non-PII fields
 */
router.get('/directory', requireAuth, getFacultyDirectory);

export default router;
