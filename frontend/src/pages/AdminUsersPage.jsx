import React, { useEffect, useState } from 'react';
import { Users, Warehouse, Plus, Settings, ShieldAlert } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from '../api/client.js';

const warehouseSchema = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9\-_]+$/, 'Uppercase letters, numbers, - or _ only'),
  name: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(200),
});

export default function AdminUsersPage() {
  const [tab, setTab] = useState('users');
  const [users, setUsers] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [editUser, setEditUser] = useState(null);
  const [userForm, setUserForm] = useState({ role: 'STAFF', status: 'ACTIVE', warehouseIds: [], unlock: false });

  const [showWhModal, setShowWhModal] = useState(false);
  const [whForm, setWhForm] = useState({ code: '', name: '', location: '' });
  const [modalError, setModalError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [uRes, wRes] = await Promise.all([
        apiRequest('/api/users'),
        apiRequest('/api/inventory/warehouses'),
      ]);
      setUsers(uRes.users || []);
      setWarehouses(wRes.warehouses || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openUserEditor = (u) => {
    setModalError('');
    setEditUser(u);
    setUserForm({
      role: u.role,
      status: u.status,
      warehouseIds: (u.warehouseAssignments || []).map((a) => a.warehouseId),
      unlock: false,
    });
  };

  const toggleWarehouseSelection = (id) => {
    setUserForm((prev) => ({
      ...prev,
      warehouseIds: prev.warehouseIds.includes(id)
        ? prev.warehouseIds.filter((x) => x !== id)
        : [...prev.warehouseIds, id],
    }));
  };

  const saveUser = async (e) => {
    e.preventDefault();
    setModalError('');
    setNotice('');
    try {
      const res = await apiRequest(`/api/users/${editUser.id}`, {
        method: 'PATCH',
        body: userForm,
      });
      setNotice(res.message || 'User updated.');
      setEditUser(null);
      await load();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const createWarehouse = async (e) => {
    e.preventDefault();
    setModalError('');
    const parsed = warehouseSchema.safeParse({
      ...whForm,
      code: whForm.code.toUpperCase(),
    });
    if (!parsed.success) {
      setModalError(parsed.error.issues[0].message);
      return;
    }
    try {
      await apiRequest('/api/inventory/warehouses', { method: 'POST', body: parsed.data });
      setShowWhModal(false);
      setWhForm({ code: '', name: '', location: '' });
      await load();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const toggleWarehouseActive = async (w) => {
    try {
      await apiRequest(`/api/inventory/warehouses/${w.id}`, {
        method: 'PATCH',
        body: { isActive: !w.isActive },
      });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Users & Warehouses</h1>
          <p className="text-sm text-slate-500">
            Activate pending accounts, assign roles and warehouses. Changing a role or deactivating a user terminates their active sessions.
          </p>
        </div>
        {tab === 'warehouses' && (
          <button
            type="button"
            onClick={() => {
              setModalError('');
              setShowWhModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
          >
            <Plus className="w-4 h-4" /> Add Warehouse
          </button>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setTab('users')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold ${
            tab === 'users' ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
          }`}
        >
          <Users className="w-4 h-4" /> Users ({users.length})
        </button>
        <button
          type="button"
          onClick={() => setTab('warehouses')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold ${
            tab === 'warehouses' ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
          }`}
        >
          <Warehouse className="w-4 h-4" /> Warehouses ({warehouses.length})
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
      )}
      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs">{notice}</div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500 text-center py-10">Loading administration records...</div>
      ) : tab === 'users' ? (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">User</th>
                <th className="px-4 py-3 text-left">Department</th>
                <th className="px-4 py-3 text-center">Role</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-left">Assigned Warehouses</th>
                <th className="px-4 py-3 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{u.fullName}</div>
                    <div className="text-xs text-slate-500">{u.email}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{u.department || '—'}</td>
                  <td className="px-4 py-3 text-center">
                    <span className="px-2 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-800">
                      {u.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                        u.status === 'ACTIVE'
                          ? 'bg-emerald-100 text-emerald-700'
                          : u.status === 'PENDING'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {u.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {u.role !== 'STAFF' ? (
                      <span className="text-slate-400 italic">All warehouses ({u.role})</span>
                    ) : (u.warehouseAssignments || []).length === 0 ? (
                      <span className="text-amber-600">None assigned</span>
                    ) : (
                      u.warehouseAssignments.map((w) => w.warehouseName.split(' - ')[0]).join(', ')
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => openUserEditor(u)}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold"
                    >
                      <Settings className="w-3.5 h-3.5" /> Configure
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">Code</th>
                <th className="px-4 py-3 text-left">Name</th>
                <th className="px-4 py-3 text-left">Location</th>
                <th className="px-4 py-3 text-center">Status</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {warehouses.map((w) => (
                <tr key={w.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono text-xs font-bold text-slate-800">{w.code}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">{w.name}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{w.location}</td>
                  <td className="px-4 py-3 text-center">
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                        w.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {w.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleWarehouseActive(w)}
                      className="text-xs font-semibold text-indigo-600 hover:underline"
                    >
                      {w.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* User Edit Modal */}
      {editUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <h2 className="text-lg font-bold text-slate-900">Manage User Account</h2>
            <p className="text-xs text-slate-500 mb-4">
              {editUser.fullName} ({editUser.email})
            </p>

            {modalError && (
              <div className="mb-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {modalError}
              </div>
            )}

            <form onSubmit={saveUser} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Role</label>
                  <select
                    value={userForm.role}
                    onChange={(e) => setUserForm({ ...userForm, role: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="STAFF">STAFF</option>
                    <option value="MANAGER">MANAGER</option>
                    <option value="ADMIN">ADMIN</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Account Status</label>
                  <select
                    value={userForm.status}
                    onChange={(e) => setUserForm({ ...userForm, status: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="PENDING">PENDING</option>
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="DEACTIVATED">DEACTIVATED</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Assigned Warehouses (enforced for Staff)
                </label>
                <div className="space-y-1.5 max-h-40 overflow-y-auto p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  {warehouses.map((w) => (
                    <label key={w.id} className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={userForm.warehouseIds.includes(w.id)}
                        onChange={() => toggleWarehouseSelection(w.id)}
                        className="rounded border-slate-300 text-indigo-600"
                      />
                      <span className="font-mono font-semibold">{w.code}</span> — {w.name}
                    </label>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={userForm.unlock}
                  onChange={(e) => setUserForm({ ...userForm, unlock: e.target.checked })}
                  className="rounded border-slate-300 text-indigo-600"
                />
                Clear login lockout (if temporarily locked)
              </label>

              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>Changing role or setting status to PENDING/DEACTIVATED immediately terminates all active sessions.</span>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditUser(null)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Warehouse Modal */}
      {showWhModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <h2 className="text-lg font-bold text-slate-900 mb-4">Add Warehouse</h2>
            {modalError && (
              <div className="mb-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {modalError}
              </div>
            )}
            <form onSubmit={createWarehouse} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Warehouse Code *</label>
                <input
                  required
                  value={whForm.code}
                  onChange={(e) => setWhForm({ ...whForm, code: e.target.value })}
                  placeholder="e.g. WH-SBH"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg uppercase"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Warehouse Name *</label>
                <input
                  required
                  value={whForm.name}
                  onChange={(e) => setWhForm({ ...whForm, name: e.target.value })}
                  placeholder="Kota Kinabalu Hub"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Location *</label>
                <input
                  required
                  value={whForm.location}
                  onChange={(e) => setWhForm({ ...whForm, location: e.target.value })}
                  placeholder="Sepanggar, Sabah"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowWhModal(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Create Warehouse
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
