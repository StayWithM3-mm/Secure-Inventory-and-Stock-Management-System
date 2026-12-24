import React, { useEffect, useState } from 'react';
import { Search, Plus, ArrowDownToLine, ArrowUpFromLine, AlertTriangle } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from '../api/client.js';

const movementSchema = z.object({
  productId: z.string().uuid('Select a product'),
  warehouseId: z.string().uuid('Select a warehouse'),
  type: z.enum(['IN', 'OUT']),
  quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1').max(1000000),
  reference: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(400).optional(),
});

export default function StockPage() {
  const [tab, setTab] = useState('levels');
  const [stock, setStock] = useState([]);
  const [movements, setMovements] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [products, setProducts] = useState([]);
  const [q, setQ] = useState('');
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({
    productId: '',
    warehouseId: '',
    type: 'IN',
    quantity: 1,
    reference: '',
    notes: '',
  });
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (warehouseFilter) params.set('warehouseId', warehouseFilter);
      if (lowStockOnly) params.set('lowStock', 'true');

      const movParams = new URLSearchParams();
      if (warehouseFilter) movParams.set('warehouseId', warehouseFilter);

      const [stockRes, movRes, whRes, prodRes] = await Promise.all([
        apiRequest(`/api/inventory/stock?${params.toString()}`),
        apiRequest(`/api/inventory/movements?${movParams.toString()}`),
        apiRequest('/api/inventory/warehouses'),
        apiRequest('/api/inventory/products'),
      ]);
      setStock(stockRes.stock || []);
      setMovements(movRes.movements || []);
      setWarehouses(whRes.warehouses || []);
      setProducts(prodRes.products || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [warehouseFilter, lowStockOnly]);

  const handleSearch = (e) => {
    e.preventDefault();
    loadData();
  };

  const handleMovementSubmit = async (e) => {
    e.preventDefault();
    setFormError('');
    const parsed = movementSchema.safeParse(form);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0].message);
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest('/api/inventory/movements', {
        method: 'POST',
        body: parsed.data,
      });
      setShowModal(false);
      setForm({ productId: '', warehouseId: warehouses[0]?.id || '', type: 'IN', quantity: 1, reference: '', notes: '' });
      await loadData();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Stock & Movements</h1>
          <p className="text-sm text-slate-500">
            Search live stock levels, monitor low-stock thresholds, and record stock IN/OUT (never below zero).
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFormError('');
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
          Record Stock Movement
        </button>
      </div>

      {/* Filters & Tabs */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('levels')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
              tab === 'levels' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Current Stock ({stock.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('movements')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
              tab === 'movements' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            Movement History ({movements.length})
          </button>
        </div>

        <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search SKU, name, category..."
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <select
            value={warehouseFilter}
            onChange={(e) => setWarehouseFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="">All Accessible Warehouses</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
          {tab === 'levels' && (
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={lowStockOnly}
                onChange={(e) => setLowStockOnly(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600"
              />
              Low-stock only
            </label>
          )}
          <button
            type="submit"
            className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
          >
            Filter
          </button>
        </form>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500 text-center py-10">Loading inventory records...</div>
      ) : tab === 'levels' ? (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">SKU</th>
                <th className="px-4 py-3 text-left">Product</th>
                <th className="px-4 py-3 text-left">Category</th>
                <th className="px-4 py-3 text-left">Warehouse</th>
                <th className="px-4 py-3 text-right">Quantity</th>
                <th className="px-4 py-3 text-right">Min Level</th>
                <th className="px-4 py-3 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {stock.length === 0 ? (
                <tr>
                  <td colSpan="7" className="px-4 py-10 text-center text-xs text-slate-400">
                    No stock entries matched your filters.
                  </td>
                </tr>
              ) : (
                stock.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{row.product.sku}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{row.product.name}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{row.product.category}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      <span className="font-semibold">{row.warehouse.code}</span> · {row.warehouse.name}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-slate-900">
                      {row.quantity} <span className="text-xs font-normal text-slate-500">{row.product.unit}</span>
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-slate-500">{row.product.minStockLevel}</td>
                    <td className="px-4 py-3 text-center">
                      {row.isLowStock ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                          <AlertTriangle className="w-3 h-3" /> Low Stock
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700">
                          Healthy
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">Timestamp</th>
                <th className="px-4 py-3 text-left">Type</th>
                <th className="px-4 py-3 text-left">Product</th>
                <th className="px-4 py-3 text-left">Warehouse</th>
                <th className="px-4 py-3 text-right">Change</th>
                <th className="px-4 py-3 text-left">Reference / Notes</th>
                <th className="px-4 py-3 text-left">Performed By</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {movements.length === 0 ? (
                <tr>
                  <td colSpan="7" className="px-4 py-10 text-center text-xs text-slate-400">
                    No stock movements found.
                  </td>
                </tr>
              ) : (
                movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {new Date(m.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold ${
                          m.type === 'IN'
                            ? 'bg-emerald-100 text-emerald-700'
                            : m.type === 'OUT'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-indigo-100 text-indigo-700'
                        }`}
                      >
                        {m.type === 'IN' ? (
                          <ArrowDownToLine className="w-3 h-3" />
                        ) : (
                          <ArrowUpFromLine className="w-3 h-3" />
                        )}
                        {m.type}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{m.product.name}</div>
                      <div className="text-xs text-slate-500">{m.product.sku}</div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">{m.warehouse.code}</td>
                    <td className="px-4 py-3 text-right text-xs">
                      <div className="font-bold text-slate-900">{m.quantity}</div>
                      <div className="text-slate-400">
                        {m.previousQty} → {m.newQty}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {m.reference && <div className="font-mono text-slate-800">{m.reference}</div>}
                      {m.notes && <div className="text-slate-500">{m.notes}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{m.performedByEmail}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Record Movement Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <h2 className="text-lg font-bold text-slate-900 mb-1">Record Stock Movement</h2>
            <p className="text-xs text-slate-500 mb-4">
              Stock OUT is strictly validated server-side so inventory can never drop below zero.
            </p>

            {formError && (
              <div className="mb-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {formError}
              </div>
            )}

            <form onSubmit={handleMovementSubmit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Movement Type</label>
                <div className="grid grid-cols-2 gap-2">
                  {['IN', 'OUT'].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setForm({ ...form, type: t })}
                      className={`py-2 rounded-lg text-xs font-bold border ${
                        form.type === t
                          ? t === 'IN'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-rose-600 text-white border-rose-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      STOCK {t}
                    </button>
                  ))}
                </div>
              </div>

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
                <label className="block text-xs font-semibold text-slate-700 mb-1">Quantity *</label>
                <input
                  type="number"
                  min="1"
                  max="1000000"
                  required
                  value={form.quantity}
                  onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Delivery / Order Reference</label>
                <input
                  type="text"
                  value={form.reference}
                  onChange={(e) => setForm({ ...form, reference: e.target.value })}
                  placeholder="e.g. DO-2026-0412"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes</label>
                <textarea
                  rows="2"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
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
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : 'Submit Movement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
