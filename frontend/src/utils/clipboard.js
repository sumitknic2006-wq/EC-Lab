/**
 * EC LAB - Clipboard Utility
 * Copies plain text to the user's system clipboard in a secure, dependency-free manner.
 * Supports the modern asynchronous navigator.clipboard API with an off-screen
 * textarea fallback for broader browser and environment compatibility.
 *
 * @param {string} text - Plain text string to copy
 * @returns {Promise<boolean>} Resolves to true when copied; rejects with Error if failed
 */
export async function copyToClipboard(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('No text provided to copy');
  }

  // 1. Try modern asynchronous Clipboard API (supported in secure HTTPS / localhost contexts)
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission rejected, user denied prompt, or restricted context; proceed to fallback
    }
  }

  // 2. Off-screen textarea fallback with document.execCommand('copy')
  if (typeof document !== 'undefined') {
    try {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-999999px';
      textArea.style.top = '-999999px';
      textArea.setAttribute('readonly', '');
      textArea.setAttribute('aria-hidden', 'true');
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();

      const successful = document.execCommand('copy');
      document.body.removeChild(textArea);

      if (successful) {
        return true;
      }
    } catch {
      // Fallback failed
    }
  }

  throw new Error('Clipboard access denied or not supported in this browser environment');
}

export default copyToClipboard;
