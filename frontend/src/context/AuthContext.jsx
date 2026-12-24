import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, setCsrfToken, setUnauthorizedHandler } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sessionNotice, setSessionNotice] = useState('');

  const clearAuth = useCallback((notice = '') => {
    setUser(null);
    setProfile(null);
    setCsrfToken('');
    if (notice) setSessionNotice(notice);
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const me = await apiRequest('/api/auth/me', { skipUnauthorizedCallback: true });
      setUser(me.user);
      setCsrfToken(me.csrfToken);
      const profRes = await apiRequest('/api/users/me', { skipUnauthorizedCallback: true });
      setProfile(profRes.user);
    } catch (_err) {
      clearAuth();
    } finally {
      setLoading(false);
    }
  }, [clearAuth]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearAuth('Your session expired or was revoked. Please sign in again.');
    });
    refreshSession();
  }, [clearAuth, refreshSession]);

  const login = async (email, password) => {
    setSessionNotice('');
    const data = await apiRequest('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      skipUnauthorizedCallback: true,
    });
    setUser(data.user);
    setCsrfToken(data.csrfToken);
    const profRes = await apiRequest('/api/users/me');
    setProfile(profRes.user);
    return data.user;
  };

  const logout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', skipUnauthorizedCallback: true });
    } catch (_err) {
      // Clear local state regardless
    }
    clearAuth();
  };

  const refreshProfile = async () => {
    const profRes = await apiRequest('/api/users/me');
    setProfile(profRes.user);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        sessionNotice,
        setSessionNotice,
        login,
        logout,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
