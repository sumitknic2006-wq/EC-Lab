/**
 * Server-side approved-origin validator for optional public flowchartImageUrl values.
 * Blocks SSRF/internal destinations (localhost, private IPs, link-local/metadata endpoints)
 * and limits external hosts to the explicit CSP-approved origins in frontend/vercel.json.
 */

export const APPROVED_EXTERNAL_IMAGE_ORIGINS = Object.freeze([
  'https://ec-lab-backend-2rxn.onrender.com',
  'https://ec-lab-private-storage-2026.s3.ap-southeast-2.amazonaws.com',
  'https://raw.githubusercontent.com',
]);

function isPrivateOrBlockedIpv4(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function isBlockedInternalHostname(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog' ||
    host === '::1' ||
    host === '::' ||
    host === '0:0:0:0:0:0:0:1'
  ) {
    return true;
  }

  if (isPrivateOrBlockedIpv4(host)) return true;

  if (
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('::ffff:')
  ) {
    return true;
  }

  return false;
}

/**
 * Validates optional flowchartImageUrl on project submission.
 * Accepts null/blank or safe same-origin relative path or HTTPS URL on approved origins.
 */
export function validateFlowchartImageUrl(rawUrl) {
  if (rawUrl === null || rawUrl === undefined || rawUrl === '') {
    return { valid: true, normalizedUrl: null };
  }
  if (typeof rawUrl !== 'string') {
    return { valid: false, error: 'Flowchart image URL must be a valid string' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalizedUrl: null };
  }

  if (trimmed.length > 2048) {
    return { valid: false, error: 'Flowchart image URL cannot exceed 2048 characters' };
  }

  if (trimmed.startsWith('//')) {
    return { valid: false, error: 'Protocol-relative flowchart image URLs are not permitted' };
  }

  if (trimmed.startsWith('/')) {
    return { valid: true, normalizedUrl: trimmed };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Flowchart image URL must be a valid URL' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Flowchart image URL must not contain embedded credentials' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'External flowchart image URLs must use HTTPS' };
  }

  if (isBlockedInternalHostname(parsed.hostname)) {
    return {
      valid: false,
      error: 'Flowchart image URL cannot reference localhost, private networks, or internal metadata addresses',
    };
  }

  if (!APPROVED_EXTERNAL_IMAGE_ORIGINS.includes(parsed.origin)) {
    return {
      valid: false,
      error:
        'External flowchart image URL must originate from an approved host (raw.githubusercontent.com or official EC LAB storage)',
    };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}
