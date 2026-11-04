import QRCode from 'qrcode';

/**
 * QR Code Service & Canonical Host Verification Engine (Phase 7D.2A)
 * 
 * Provides server-side QR generation, canonical host resolution,
 * identifier validation, and canonical verification URL synthesis.
 */

/**
 * Validates the format of a QR code identifier.
 * Safe format: 5 to 64 alphanumeric characters, underscores, and hyphens.
 * Prevents directory traversal, script injection, and SQL/NoSQL injection payloads.
 *
 * @param {string} identifier - Candidate QR identifier
 * @returns {boolean} True if format matches valid specification
 */
export function isValidQrIdentifier(identifier) {
  if (!identifier || typeof identifier !== 'string') {
    return false;
  }
  const trimmed = identifier.trim();
  // Standard format: e.g. ECLAB-2026-B8D24C19 or custom test identifiers
  return /^[A-Za-z0-9_-]{5,64}$/.test(trimmed);
}

/**
 * Resolves and validates the canonical host for QR verification URLs.
 * 
 * Requirements:
 * - In production: Must be set and MUST be a valid HTTPS URL.
 * - In non-production: Defaults to configured QR_CANONICAL_HOST or CLIENT_URL.
 * - Does not accept client-controlled headers or request bodies.
 * 
 * @returns {string} Normalized canonical host without trailing slash
 * @throws {Error} If production configuration is missing or insecure
 */
export function getQrCanonicalHost() {
  const isProduction = process.env.NODE_ENV === 'production';
  const configuredHost = process.env.QR_CANONICAL_HOST?.trim();

  if (isProduction) {
    if (!configuredHost) {
      throw new Error(
        'FATAL: QR_CANONICAL_HOST environment variable must be set in production.'
      );
    }

    try {
      const parsed = new URL(configuredHost);
      if (parsed.protocol !== 'https:') {
        throw new Error(
          'FATAL: QR_CANONICAL_HOST must use HTTPS protocol in production.'
        );
      }
      return `${parsed.protocol}//${parsed.host}`;
    } catch (urlErr) {
      throw new Error(
        `FATAL: QR_CANONICAL_HOST is not a valid HTTPS URL: ${urlErr.message}`
      );
    }
  }

  // Non-production fallback
  if (configuredHost) {
    try {
      const parsed = new URL(configuredHost);
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      return configuredHost.replace(/\/+$/, '');
    }
  }

  const clientFallback = process.env.CLIENT_URL?.split(',')[0]?.trim();
  if (clientFallback) {
    return clientFallback.replace(/\/+$/, '');
  }

  return 'http://localhost:5173';
}

/**
 * Builds the canonical public verification URL for an academic project.
 *
 * @param {string} qrCodeIdentifier - Verified QR identifier
 * @returns {string} Full canonical verification URL
 */
export function getCanonicalVerificationUrl(qrCodeIdentifier) {
  if (!isValidQrIdentifier(qrCodeIdentifier)) {
    throw new Error('Invalid QR code identifier format');
  }
  const host = getQrCanonicalHost();
  return `${host}/verify/qr/${encodeURIComponent(qrCodeIdentifier.trim())}`;
}

/**
 * Generates an SVG string representation of the QR code encoding the canonical URL.
 *
 * @param {string} text - Canonical URL or payload to encode
 * @param {Object} [options] - Optional QRCode library options
 * @returns {Promise<string>} SVG XML string
 */
export async function generateQrSvg(text, options = {}) {
  if (!text || typeof text !== 'string') {
    throw new Error('QR payload must be a non-empty string');
  }

  return QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 2,
    color: {
      dark: '#0f172a', // Deep slate for sharp contrast on light cards
      light: '#ffffff',
    },
    ...options,
  });
}

/**
 * Generates a PNG binary Buffer of the QR code encoding the canonical URL.
 *
 * @param {string} text - Canonical URL or payload to encode
 * @param {Object} [options] - Optional QRCode library options
 * @returns {Promise<Buffer>} PNG image buffer
 */
export async function generateQrPngBuffer(text, options = {}) {
  if (!text || typeof text !== 'string') {
    throw new Error('QR payload must be a non-empty string');
  }

  return QRCode.toBuffer(text, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 300,
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
    ...options,
  });
}
