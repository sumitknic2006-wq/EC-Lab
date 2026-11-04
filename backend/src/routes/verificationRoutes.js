import { Router } from 'express';
import { verifyQrCode } from '../controllers/verificationController.js';
import { qrVerificationLimiter } from '../middlewares/rateLimiter.js';

const router = Router();

/**
 * Public Academic Project Verification Routes (Phase 7D.2A)
 * 
 * - Fully public endpoint; does not require session authentication.
 * - Rate-limited to protect against high-frequency enumeration.
 * - Never returns private assets or issues authentication tokens.
 */
router.get(
  '/qr/:qrCodeIdentifier',
  qrVerificationLimiter,
  verifyQrCode
);

export default router;
