import process from 'node:process';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const DISALLOWED_PROD_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  '0:0:0:0:0:0:0:1',
  '[0:0:0:0:0:0:0:1]',
  '0.0.0.0',
]);

function validateProductionApiBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new Error(
      'Production build failed: VITE_API_BASE_URL must be explicitly configured.'
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'Production build failed: VITE_API_BASE_URL is not a valid URL.'
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(
      'Production build failed: VITE_API_BASE_URL must use HTTPS protocol.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error(
      'Production build failed: VITE_API_BASE_URL must not contain embedded credentials.'
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (DISALLOWED_PROD_HOSTS.has(host) || host.endsWith('.localhost') || /^127\./.test(host)) {
    throw new Error(
      'Production build failed: VITE_API_BASE_URL cannot reference localhost, loopback, or unspecified addresses.'
    );
  }
}

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && mode === 'production') {
    const fileEnv = loadEnv(mode, process.cwd(), 'VITE_');
    const resolvedApiUrl = Object.prototype.hasOwnProperty.call(process.env, 'VITE_API_BASE_URL')
      ? process.env.VITE_API_BASE_URL
      : fileEnv.VITE_API_BASE_URL;
    validateProductionApiBaseUrl(resolvedApiUrl);
  }

  return {
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      port: 5173,
    },
  };
});
