import { useState, useEffect, useRef, useCallback } from 'react';
import { AuthContext } from './authContext';
import { runSessionBootstrap } from './sessionBootstrap';
import {
  fetchCsrfToken,
  getMe,
  login as apiLogin,
  signup as apiSignup,
  logout as apiLogout,
} from '../services/api';

/**
 * AuthProvider
 * Centralizes client-side authentication state backed by secure HTTP-only cookies
 * and in-memory CSRF tokens.
 *
 * Security guarantees:
 * - Passwords, session IDs, and tokens are NEVER stored in localStorage or sessionStorage.
 * - Initial state is always verified against MongoDB via GET /api/v1/auth/me.
 * - CSRF token is obtained on initialization and refreshed upon session regeneration.
 * - Startup cold-start retries are strictly bounded and scoped to idempotent GET bootstrap requests.
 */
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [retryingAuth, setRetryingAuth] = useState(false);
  const [authError, setAuthError] = useState(null);

  const isMountedRef = useRef(true);
  const activeBootstrapControllerRef = useRef(null);

  const executeBootstrap = useCallback(async ({ isManualRetry = false } = {}) => {
    if (activeBootstrapControllerRef.current) {
      activeBootstrapControllerRef.current.abort();
    }

    const controller = new AbortController();
    activeBootstrapControllerRef.current = controller;

    if (isManualRetry && isMountedRef.current) {
      setRetryingAuth(true);
      setAuthError('Retrying connection to SMART LAB backend...');
    }

    try {
      const result = await runSessionBootstrap({
        fetchCsrf: fetchCsrfToken,
        fetchUser: getMe,
        signal: controller.signal,
        onStatusUpdate: (statusMessage) => {
          if (isMountedRef.current && activeBootstrapControllerRef.current === controller) {
            setAuthError(statusMessage);
          }
        },
      });

      if (isMountedRef.current && activeBootstrapControllerRef.current === controller) {
        setUser(result.user);
        setAuthError(result.error);
        setLoading(false);
        setRetryingAuth(false);
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        return;
      }
      if (isMountedRef.current && activeBootstrapControllerRef.current === controller) {
        setUser(null);
        setAuthError(
          'The backend service is temporarily unavailable or waking up. Public pages remain accessible, or you can retry connecting.'
        );
        setLoading(false);
        setRetryingAuth(false);
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const controller = new AbortController();
    activeBootstrapControllerRef.current = controller;

    runSessionBootstrap({
      fetchCsrf: fetchCsrfToken,
      fetchUser: getMe,
      signal: controller.signal,
      onStatusUpdate: (statusMessage) => {
        if (isMountedRef.current && activeBootstrapControllerRef.current === controller) {
          setAuthError(statusMessage);
        }
      },
    })
      .then((result) => {
        if (isMountedRef.current && activeBootstrapControllerRef.current === controller) {
          setUser(result.user);
          setAuthError(result.error);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') {
          return;
        }
        if (isMountedRef.current && activeBootstrapControllerRef.current === controller) {
          setUser(null);
          setAuthError(
            'The backend service is temporarily unavailable or waking up. Public pages remain accessible, or you can retry connecting.'
          );
          setLoading(false);
        }
      });

    return () => {
      isMountedRef.current = false;
      controller.abort();
      if (activeBootstrapControllerRef.current && activeBootstrapControllerRef.current !== controller) {
        activeBootstrapControllerRef.current.abort();
      }
    };
  }, []);

  const retryConnection = useCallback(() => {
    if (retryingAuth) {
      return Promise.resolve();
    }
    return executeBootstrap({ isManualRetry: true });
  }, [executeBootstrap, retryingAuth]);

  /**
   * Performs user login.
   * @param {Object} credentials - { email, password }
   * @returns {Promise<Object>} Safe user DTO
   */
  const login = async (credentials) => {
    setAuthError(null);
    try {
      const response = await apiLogin(credentials);
      const authenticatedUser = response?.data?.user;
      setUser(authenticatedUser || null);
      return authenticatedUser;
    } catch (err) {
      if (err.status === 403 && err.message?.toLowerCase().includes('csrf')) {
        await fetchCsrfToken().catch(() => {});
      }
      throw err;
    }
  };

  /**
   * Registers a new student account (public student-only registration).
   * @param {Object} userData - { name, email, password, department, rollNumber }
   * @returns {Promise<Object>} Safe user DTO
   */
  const signup = async (userData) => {
    setAuthError(null);
    try {
      const response = await apiSignup(userData);
      const registeredUser = response?.data?.user;
      setUser(registeredUser || null);
      return registeredUser;
    } catch (err) {
      if (err.status === 403 && err.message?.toLowerCase().includes('csrf')) {
        await fetchCsrfToken().catch(() => {});
      }
      throw err;
    }
  };

  /**
   * Logs out the current user, destroys the server session, and clears client state.
   */
  const logout = async () => {
    try {
      await apiLogout();
    } catch (err) {
      console.warn('Logout server notification notice:', err.message);
    } finally {
      setUser(null);
      await fetchCsrfToken().catch(() => {});
    }
  };

  /**
   * Refreshes the user's profile state directly from MongoDB.
   */
  const refreshUser = async () => {
    try {
      const response = await getMe();
      if (response?.data?.user) {
        setUser(response.data.user);
        return response.data.user;
      }
      setUser(null);
      return null;
    } catch (err) {
      if (err.status === 401) {
        setUser(null);
      }
      throw err;
    }
  };

  const value = {
    user,
    loading,
    retryingAuth,
    authError,
    isAuthenticated: Boolean(user),
    isStudent: user?.role === 'student',
    isFaculty: user?.role === 'faculty',
    isAdmin: user?.role === 'admin',
    login,
    signup,
    logout,
    refreshUser,
    retryConnection,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export default AuthProvider;
