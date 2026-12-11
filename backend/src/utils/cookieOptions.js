/**
 * Shared Session Cookie Configuration Utility
 * Centralizes normalization and security defaults so express-session creation
 * and clearCookie() calls always share identical cookie attributes.
 */

const VALID_SAMESITE_VALUES = new Set(['lax', 'strict', 'none']);

/**
 * Normalizes a raw COOKIE_SAMESITE string without masking invalid explicit values.
 * @param {string|undefined} rawValue
 * @returns {string}
 */
export function normalizeCookieSameSite(rawValue) {
  if (rawValue === undefined || rawValue === null) {
    return 'lax';
  }
  const normalized = String(rawValue).trim().toLowerCase();
  return normalized || 'lax';
}

/**
 * Returns validated base cookie attributes shared by express-session and res.clearCookie().
 * Ensures Secure cookies are always enabled in production and whenever SameSite=None is used.
 */
export function getCookieOptions() {
  const sameSiteRaw = normalizeCookieSameSite(process.env.COOKIE_SAMESITE);
  const sameSite = VALID_SAMESITE_VALUES.has(sameSiteRaw) ? sameSiteRaw : 'lax';
  const secure = process.env.NODE_ENV === 'production' || sameSite === 'none';

  return {
    path: '/',
    httpOnly: true,
    secure,
    sameSite,
  };
}

export default {
  normalizeCookieSameSite,
  getCookieOptions,
};
