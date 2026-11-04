import mongoose from 'mongoose';
import Project from '../models/Project.js';
import { toPublicProjectDTO } from '../utils/projectDTO.js';
import {
  isValidQrIdentifier,
  getCanonicalVerificationUrl,
  generateQrSvg,
  generateQrPngBuffer,
} from '../services/qrCodeService.js';

/**
 * Public Academic Project Verification Controller (Phase 7D.2A)
 *
 * Implements public QR code verification and on-demand QR image generation.
 * Security Invariants:
 * - Publicly accessible without session authentication.
 * - Queries strictly approved projects (`status === 'approved'`).
 * - Emits allowlisted toPublicProjectDTO exclusively.
 * - Zero leakage of privateFiles, storage keys, nfcTagUrl, or roll numbers.
 * - Emits verificationMethod: 'QR_REGISTRY_RECORD' (never fabricates NFC hardware verification).
 */

/**
 * GET /api/v1/verify/qr/:qrCodeIdentifier
 * Public endpoint to verify an academic project record using its unique QR identifier.
 */
export const verifyQrCode = async (req, res, next) => {
  try {
    const { qrCodeIdentifier } = req.params;

    // 1. Strict identifier format validation
    if (!qrCodeIdentifier || !isValidQrIdentifier(qrCodeIdentifier)) {
      res.set({
        'Cache-Control': 'no-store',
      });
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid QR code identifier format',
      });
    }

    const cleanIdentifier = qrCodeIdentifier.trim();

    // 2. Query project: Must be approved
    const project = await Project.findOne({
      qrCodeIdentifier: cleanIdentifier,
      status: 'approved',
    }).lean();

    // 3. Reject missing or unapproved projects safely
    if (!project) {
      res.set({
        'Cache-Control': 'no-store',
      });
      return res.status(404).json({
        status: 'fail',
        message: 'Academic project record not found or has not been approved',
      });
    }

    // 4. Transform through strict public allowlist DTO
    const publicProject = toPublicProjectDTO(project);
    if (!publicProject) {
      res.set({
        'Cache-Control': 'no-store',
      });
      return res.status(404).json({
        status: 'fail',
        message: 'Academic project record not found or has not been approved',
      });
    }

    // 5. Build canonical verification URL
    const canonicalUrl = getCanonicalVerificationUrl(cleanIdentifier);

    // 6. Set anti-caching headers for real-time verification status
    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    });

    // 7. Return verified record with metadata
    return res.status(200).json({
      status: 'success',
      data: {
        verification: {
          verificationMethod: 'QR_REGISTRY_RECORD',
          verified: true,
          verifiedAt: new Date().toISOString(),
          canonicalUrl,
        },
        project: publicProject,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/v1/projects/:id/qrcode
 * Generates an on-demand QR code image encoding the canonical verification URL.
 * Supports SVG (default) and PNG formats.
 */
export const getProjectQrCode = async (req, res, next) => {
  try {
    const { id } = req.params;

    // 1. Validate Mongoose ObjectId
    if (!id || typeof id !== 'string' || !mongoose.isValidObjectId(id.trim())) {
      return res.status(400).json({
        status: 'fail',
        message: 'Invalid project ID',
      });
    }

    // 2. Query project: Must be approved
    const project = await Project.findOne({
      _id: id.trim(),
      status: 'approved',
    }).select('qrCodeIdentifier status').lean();

    if (!project) {
      return res.status(404).json({
        status: 'fail',
        message: 'Project not found or has not been approved',
      });
    }

    // 3. Resolve canonical verification URL
    const canonicalUrl = getCanonicalVerificationUrl(project.qrCodeIdentifier);

    // 4. Validate format: svg (default) or png; reject unsupported formats safely
    const rawFormat = (req.query.format || 'svg').toLowerCase().trim();
    if (rawFormat !== 'svg' && rawFormat !== 'png') {
      return res.status(400).json({
        status: 'fail',
        message: 'Unsupported format requested. Supported formats are: svg, png',
      });
    }

    // 5. Determine disposition: attachment when download=true, inline otherwise
    const isDownload = req.query.download === 'true' || req.query.download === '1';
    const dispositionType = isDownload ? 'attachment' : 'inline';

    if (rawFormat === 'png') {
      const pngBuffer = await generateQrPngBuffer(canonicalUrl);
      res.set({
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=3600, s-maxage=3600',
        'Content-Disposition': `${dispositionType}; filename="eclab-qr-${project.qrCodeIdentifier}.png"`,
      });
      return res.send(pngBuffer);
    }

    // Default to crisp vector SVG
    const svgString = await generateQrSvg(canonicalUrl);
    res.set({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600, s-maxage=3600',
      'Content-Disposition': `${dispositionType}; filename="eclab-qr-${project.qrCodeIdentifier}.svg"`,
    });
    return res.send(svgString);
  } catch (error) {
    next(error);
  }
};
