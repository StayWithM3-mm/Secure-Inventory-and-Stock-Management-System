import React, { useEffect, useState } from 'react';
import { User, KeyRound, CheckCircle2, AlertCircle } from 'lucide-react';
import { z } from 'zod';
import { apiRequest, setCsrfToken } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

const profileSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  phone: z.string().trim().max(30).regex(/^[+0-9\-\s()]*$/, 'Invalid phone format').optional(),
  department: z.string().trim().max(100).optional(),
});

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: z
      .string()
      .min(12, 'New password must be at least 12 characters')
      .regex(/[A-Z]/, 'Include an uppercase letter')
      .regex(/[a-z]/, 'Include a lowercase letter')
      .regex(/[0-9]/, 'Include a number')
      .regex(/[^A-Za-z0-9]/, 'Include a special character'),
    confirmPassword: z.string(),
  })
  .refine((d) => d.newPassword === d.confirmPassword, {
    message: 'New passwords do not match',
    path: ['confirmPassword'],
  });

export default function ProfilePage() {
  const { user, profile, refreshProfile } = useAuth();
  const [form, setForm] = useState({ fullName: '', phone: '', department: '' });
  const [profMsg, setProfMsg] = useState({ type: '', text: '' });
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [pwMsg, setPwMsg] = useState({ type: '', text: '' });

  useEffect(() => {
    if (profile) {
      setForm({
        fullName: profile.fullName || '',
        phone: profile.phone || '',
        department: profile.department || '',
      });
    }
  }, [profile]);

  const handleProfileSave = async (e) => {
    e.preventDefault();
    setProfMsg({ type: '', text: '' });
    const parsed = profileSchema.safeParse(form);
    if (!parsed.success) {
      setProfMsg({ type: 'error', text: parsed.error.issues[0].message });
      return;
    }

    try {
      await apiRequest('/api/users/me', {
        method: 'PATCH',
        body: {
          fullName: parsed.data.fullName,
          phone: parsed.data.phone || null,
          department: parsed.data.department || null,
        },
      });
      await refreshProfile();
      setProfMsg({ type: 'success', text: 'Profile updated successfully.' });
    } catch (err) {
      setProfMsg({ type: 'error', text: err.message });
    }
  };

  const handlePasswordChange = async (e) => {
    e.preventDefault();
    setPwMsg({ type: '', text: '' });
    const parsed = passwordSchema.safeParse(pwForm);
    if (!parsed.success) {
      setPwMsg({ type: 'error', text: parsed.error.issues[0].message });
      return;
    }

    try {
      const res = await apiRequest('/api/auth/password', {
        method: 'POST',
        body: {
          currentPassword: parsed.data.currentPassword,
          newPassword: parsed.data.newPassword,
        },
      });
      if (res.csrfToken) setCsrfToken(res.csrfToken);
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setPwMsg({ type: 'success', text: res.message || 'Password updated.' });
    } catch (err) {
      setPwMsg({ type: 'error', text: err.message });
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Profile & Security</h1>
        <p className="text-sm text-slate-500">Manage your personal details and rotate your password.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Profile Form */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center gap-2 mb-4">
            <User className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-900">Personal Profile</h2>
          </div>

          {profMsg.text && (
            <div
              className={`mb-4 p-3 rounded-lg text-xs flex items-center gap-2 border ${
                profMsg.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {profMsg.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              <span>{profMsg.text}</span>
            </div>
          )}

          <form onSubmit={handleProfileSave} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email (read-only)</label>
              <input
                disabled
                value={user?.email || ''}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-slate-50 text-slate-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name *</label>
              <input
                required
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Department</label>
              <input
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Phone</label>
              <input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="pt-2 border-t border-slate-100 text-xs text-slate-600">
              <span className="font-semibold">Role:</span> {user?.role}
              {user?.role === 'STAFF' && (
                <div className="mt-1">
                  <span className="font-semibold">Assigned Warehouses:</span>{' '}
                  {(profile?.warehouseAssignments || []).length > 0
                    ? profile.warehouseAssignments.map((w) => w.warehouseName).join(', ')
                    : 'None assigned (contact Admin)'}
                </div>
              )}
            </div>

            <button
              type="submit"
              className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
            >
              Update Profile
            </button>
          </form>
        </div>

        {/* Password Change Form */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-sm">
          <div className="flex items-center gap-2 mb-4">
            <KeyRound className="w-4 h-4 text-indigo-600" />
            <h2 className="text-sm font-bold text-slate-900">Change Password</h2>
          </div>

          {pwMsg.text && (
            <div
              className={`mb-4 p-3 rounded-lg text-xs flex items-center gap-2 border ${
                pwMsg.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {pwMsg.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              <span>{pwMsg.text}</span>
            </div>
          )}

          <form onSubmit={handlePasswordChange} className="space-y-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Current Password *</label>
              <input
                type="password"
                required
                value={pwForm.currentPassword}
                onChange={(e) => setPwForm({ ...pwForm, currentPassword: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                New Password (12+ chars, upper, lower, number, symbol) *
              </label>
              <input
                type="password"
                required
                value={pwForm.newPassword}
                onChange={(e) => setPwForm({ ...pwForm, newPassword: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm New Password *</label>
              <input
                type="password"
                required
                value={pwForm.confirmPassword}
                onChange={(e) => setPwForm({ ...pwForm, confirmPassword: e.target.value })}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <p className="text-[11px] text-slate-500">
              Updating your password rotates your session token and automatically signs out all other active sessions.
            </p>
            <button
              type="submit"
              className="w-full py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
            >
              Change Password
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
