import { Router } from 'express';
import {
  createFaculty,
  listFaculty,
  updateFaculty,
} from '../controllers/adminController.js';
import { requireAuth, requireRole } from '../middlewares/authMiddleware.js';
import { verifyCsrf } from '../middlewares/csrfMiddleware.js';

const router = Router();

/**
 * Institutional Administrator Management Routes (/api/v1/admin)
 * - Strictly authenticated and restricted to role: 'admin'
 * - Mutating operations require Synchronizer CSRF Token (verifyCsrf)
 */
router.use(requireAuth, requireRole('admin'));

router.post('/faculty', verifyCsrf, createFaculty);
router.get('/faculty', listFaculty);
router.patch('/faculty/:id', verifyCsrf, updateFaculty);

export default router;
