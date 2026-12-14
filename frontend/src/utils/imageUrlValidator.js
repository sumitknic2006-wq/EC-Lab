/**
 * Validated approved-origin strategy for external project diagram / flowchart images.
 * Matches frontend/vercel.json Content-Security-Policy `img-src` without permitting
 * broad `https:` wildcards, localhost, private networks, link-local metadata endpoints,
 * or unsafe schemes.
 */

export const APPROVED_EXTERNAL_IMAGE_ORIGINS = Object.freeze([
  'https://ec-lab-backend-2rxn.onrender.com',
  'https://ec-lab-private-storage-2026.s3.ap-southeast-2.amazonaws.com',
  'https://raw.githubusercontent.com',
]);

function isPrivateOrBlockedIpv4(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) {
    return false;
  }
  const octets = match.slice(1).map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }

  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Link-local & cloud metadata (169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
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

  if (isPrivateOrBlockedIpv4(host)) {
    return true;
  }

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
 * Validates optional flowchart/diagram image URL input against approved CSP origins.
 */
export function validateFlowchartImageUrl(rawUrl, { currentOrigin } = {}) {
  if (rawUrl === null || rawUrl === undefined) {
    return { valid: true, normalizedUrl: null };
  }
  if (typeof rawUrl !== 'string') {
    return { valid: false, reason: 'invalid_type', error: 'Flowchart image URL must be a string.' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalizedUrl: null };
  }

  if (trimmed.length > 2048) {
    return { valid: false, reason: 'too_long', error: 'Flowchart image URL exceeds 2048 characters.' };
  }

  // Reject protocol-relative //host URLs
  if (trimmed.startsWith('//')) {
    return { valid: false, reason: 'protocol_relative', error: 'Protocol-relative image URLs are not permitted.' };
  }

  // Allow safe root-relative same-origin asset paths (e.g., /images/diagram.png)
  if (trimmed.startsWith('/')) {
    return { valid: true, normalizedUrl: trimmed };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'malformed_url', error: 'Flowchart image URL is malformed.' };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      reason: 'embedded_credentials',
      error: 'Flowchart image URL must not contain embedded credentials.',
    };
  }

  const resolvedCurrentOrigin =
    typeof currentOrigin === 'string' && currentOrigin.trim()
      ? currentOrigin.trim()
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : null;

  if (resolvedCurrentOrigin && parsed.origin === resolvedCurrentOrigin) {
    if (!isBlockedInternalHostname(parsed.hostname) || parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return { valid: true, normalizedUrl: parsed.toString() };
    }
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      reason: 'non_https_protocol',
      error: 'External flowchart image URLs must use HTTPS.',
    };
  }

  if (isBlockedInternalHostname(parsed.hostname)) {
    return {
      valid: false,
      reason: 'blocked_internal_host',
      error: 'Localhost, private network, and metadata image URLs are prohibited.',
    };
  }

  if (!APPROVED_EXTERNAL_IMAGE_ORIGINS.includes(parsed.origin)) {
    return {
      valid: false,
      reason: 'unapproved_origin',
      error:
        'External flowchart images must be hosted on an approved origin (raw.githubusercontent.com or official EC LAB storage).',
    };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

/**
 * Returns true strictly when a non-empty flowchart URL is safe and permitted by CSP to render in <img>.
 */
export function isApprovedRenderableImageUrl(rawUrl, currentOrigin) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return false;
  }
  const check = validateFlowchartImageUrl(rawUrl, { currentOrigin });
  return check.valid && Boolean(check.normalizedUrl);
}
