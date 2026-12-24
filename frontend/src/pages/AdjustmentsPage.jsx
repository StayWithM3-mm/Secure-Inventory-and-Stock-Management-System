import React, { useEffect, useState } from 'react';
import { Plus, Check, X, ShieldAlert } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

const adjustmentSchema = z.object({
  productId: z.string().uuid('Select a product'),
  warehouseId: z.string().uuid('Select a warehouse'),
  quantityDelta: z.coerce
    .number()
    .int()
    .min(-100000)
    .max(100000)
    .refine((v) => v !== 0, 'Quantity delta cannot be zero'),
  reason: z.string().trim().min(5, 'Reason must be at least 5 characters').max(400),
});

export default function AdjustmentsPage() {
  const { user } = useAuth();
  const [adjustments, setAdjustments] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [products, setProducts] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ productId: '', warehouseId: '', quantityDelta: -1, reason: '' });
  const [submitting, setSubmitting] = useState(false);

  const canReview = user && ['MANAGER', 'ADMIN'].includes(user.role);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : '';
      const [adjRes, whRes, prodRes] = await Promise.all([
        apiRequest(`/api/inventory/adjustments${qs}`),
        apiRequest('/api/inventory/warehouses'),
        apiRequest('/api/inventory/products'),
      ]);
      setAdjustments(adjRes.adjustments || []);
      setWarehouses(whRes.warehouses || []);
      setProducts(prodRes.products || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [statusFilter]);

  const handleRequestSubmit = async (e) => {
    e.preventDefault();
    setActionError('');
    const parsed = adjustmentSchema.safeParse(form);
    if (!parsed.success) {
      setActionError(parsed.error.issues[0].message);
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest('/api/inventory/adjustments', {
        method: 'POST',
        body: parsed.data,
      });
      setShowModal(false);
      setForm({ productId: '', warehouseId: warehouses[0]?.id || '', quantityDelta: -1, reason: '' });
      await load();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReview = async (id, decision) => {
    setError('');
    const notes = window.prompt(`Optional review notes for ${decision}:`) ?? '';
    try {
      await apiRequest(`/api/inventory/adjustments/${id}/${decision}`, {
        method: 'POST',
        body: { reviewNotes: notes },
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
          <h1 className="text-2xl font-bold text-slate-900">Stock Adjustments</h1>
          <p className="text-sm text-slate-500">
            Request inventory corrections (damage, count variance). Separation of duties: reviewers cannot approve their own requests.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setActionError('');
            setForm((prev) => ({
              ...prev,
              warehouseId: prev.warehouseId || warehouses[0]?.id || '',
              productId: prev.productId || products[0]?.id || '',
            }));
            setShowModal(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm"
        >
          <Plus className="w-4 h-4" />
          Request Adjustment
        </button>
      </div>

      <div className="flex items-center gap-2">
        {['', 'PENDING', 'APPROVED', 'REJECTED'].map((s) => (
          <button
            key={s || 'ALL'}
            type="button"
            onClick={() => setStatusFilter(s)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
              statusFilter === s ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
            }`}
          >
            {s || 'All'}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
            <tr>
              <th className="px-4 py-3 text-left">Product</th>
              <th className="px-4 py-3 text-left">Warehouse</th>
              <th className="px-4 py-3 text-right">Delta</th>
              <th className="px-4 py-3 text-left">Reason</th>
              <th className="px-4 py-3 text-left">Requested By</th>
              <th className="px-4 py-3 text-center">Status</th>
              {canReview && <th className="px-4 py-3 text-right">Review</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={canReview ? 7 : 6} className="px-4 py-8 text-center text-xs text-slate-400">
                  Loading adjustments...
                </td>
              </tr>
            ) : adjustments.length === 0 ? (
              <tr>
                <td colSpan={canReview ? 7 : 6} className="px-4 py-8 text-center text-xs text-slate-400">
                  No adjustment requests found.
                </td>
              </tr>
            ) : (
              adjustments.map((adj) => {
                const isOwnRequest = user && adj.requestedBy === user.id;
                return (
                  <tr key={adj.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{adj.product.name}</div>
                      <div className="text-xs text-slate-500">{adj.product.sku}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">{adj.warehouse.code}</td>
                    <td className="px-4 py-3 text-right font-bold">
                      <span className={adj.quantityDelta > 0 ? 'text-emerald-600' : 'text-rose-600'}>
                        {adj.quantityDelta > 0 ? `+${adj.quantityDelta}` : adj.quantityDelta}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700 max-w-xs">
                      <div>{adj.reason}</div>
                      {adj.reviewNotes && (
                        <div className="text-[11px] text-slate-400 mt-0.5">Review: {adj.reviewNotes}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div>{adj.requestedByEmail}</div>
                      <div className="text-[11px] text-slate-400">
                        {new Date(adj.createdAt).toLocaleDateString()}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-xs font-semibold ${
                          adj.status === 'PENDING'
                            ? 'bg-amber-100 text-amber-800'
                            : adj.status === 'APPROVED'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {adj.status}
                      </span>
                      {adj.reviewedByEmail && (
                        <div className="text-[10px] text-slate-400 mt-0.5">by {adj.reviewedByEmail}</div>
                      )}
                    </td>
                    {canReview && (
                      <td className="px-4 py-3 text-right">
                        {adj.status === 'PENDING' ? (
                          isOwnRequest ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 px-2 py-1 rounded">
                              <ShieldAlert className="w-3 h-3" /> Own request (SoD)
                            </span>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleReview(adj.id, 'approve')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                              >
                                <Check className="w-3.5 h-3.5" /> Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReview(adj.id, 'reject')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
                              >
                                <X className="w-3.5 h-3.5" /> Reject
                              </button>
                            </div>
                          )
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <h2 className="text-lg font-bold text-slate-900 mb-1">Request Stock Adjustment</h2>
            <p className="text-xs text-slate-500 mb-4">
              Enter a positive number to add stock or negative number to deduct stock. Requires Manager/Admin approval.
            </p>

            {actionError && (
              <div className="mb-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {actionError}
              </div>
            )}

            <form onSubmit={handleRequestSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Warehouse *</label>
                <select
                  required
                  value={form.warehouseId}
                  onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select warehouse...</option>
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Product *</label>
                <select
                  required
                  value={form.productId}
                  onChange={(e) => setForm({ ...form, productId: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select product...</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.sku} — {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Quantity Delta (e.g. -2 or +5) *</label>
                <input
                  type="number"
                  required
                  value={form.quantityDelta}
                  onChange={(e) => setForm({ ...form, quantityDelta: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reason *</label>
                <textarea
                  rows="3"
                  required
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                  placeholder="Describe cycle count variance, damaged goods, etc."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  {submitting ? 'Submitting...' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
