import React, { useEffect, useState } from 'react';
import { Plus, Archive, RotateCcw, Edit3 } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

const productSchema = z.object({
  sku: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9\-_]+$/, 'SKU: letters, numbers, - and _ only'),
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().min(2).max(80),
  unit: z.string().trim().min(1).max(24),
  unitPrice: z.coerce.number().min(0),
  minStockLevel: z.coerce.number().int().min(0),
  supplierId: z.string().uuid().nullable().optional(),
  description: z.string().trim().max(500).optional(),
});

const supplierSchema = z.object({
  name: z.string().trim().min(2).max(140),
  contactName: z.string().trim().max(120).optional(),
  email: z.string().trim().email('Invalid email').optional().or(z.literal('')),
  phone: z.string().trim().max(30).regex(/^[+0-9\-\s()]*$/, 'Invalid phone').optional().or(z.literal('')),
  address: z.string().trim().max(300).optional(),
});

export default function CatalogPage() {
  const { user } = useAuth();
  const canEdit = user && ['MANAGER', 'ADMIN'].includes(user.role);

  const [tab, setTab] = useState('products');
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [prodModal, setProdModal] = useState(null); // null | { mode, id?, data }
  const [supModal, setSupModal] = useState(null);
  const [modalError, setModalError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = includeArchived ? '?includeArchived=true' : '';
      const [pRes, sRes] = await Promise.all([
        apiRequest(`/api/inventory/products${qs}`),
        apiRequest(`/api/inventory/suppliers${qs}`),
      ]);
      setProducts(pRes.products || []);
      setSuppliers(sRes.suppliers || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [includeArchived]);

  const saveProduct = async (e) => {
    e.preventDefault();
    setModalError('');
    const payload = {
      ...prodModal.data,
      supplierId: prodModal.data.supplierId || null,
    };
    const parsed = productSchema.safeParse(payload);
    if (!parsed.success) {
      setModalError(parsed.error.issues[0].message);
      return;
    }

    try {
      if (prodModal.mode === 'create') {
        await apiRequest('/api/inventory/products', { method: 'POST', body: parsed.data });
      } else {
        await apiRequest(`/api/inventory/products/${prodModal.id}`, { method: 'PATCH', body: parsed.data });
      }
      setProdModal(null);
      await load();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const toggleArchiveProduct = async (p) => {
    try {
      await apiRequest(`/api/inventory/products/${p.id}`, {
        method: 'PATCH',
        body: { isArchived: !p.isArchived },
      });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  const saveSupplier = async (e) => {
    e.preventDefault();
    setModalError('');
    const parsed = supplierSchema.safeParse(supModal.data);
    if (!parsed.success) {
      setModalError(parsed.error.issues[0].message);
      return;
    }

    try {
      if (supModal.mode === 'create') {
        await apiRequest('/api/inventory/suppliers', { method: 'POST', body: parsed.data });
      } else {
        await apiRequest(`/api/inventory/suppliers/${supModal.id}`, { method: 'PATCH', body: parsed.data });
      }
      setSupModal(null);
      await load();
    } catch (err) {
      setModalError(err.message);
    }
  };

  const toggleArchiveSupplier = async (s) => {
    try {
      await apiRequest(`/api/inventory/suppliers/${s.id}`, {
        method: 'PATCH',
        body: { isArchived: !s.isArchived },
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
          <h1 className="text-2xl font-bold text-slate-900">Products & Suppliers</h1>
          <p className="text-sm text-slate-500">
            {canEdit
              ? 'Create, edit, and archive catalog products and approved suppliers.'
              : 'Read-only product and supplier catalog (Manager/Admin required to modify).'}
          </p>
        </div>

        {canEdit && (
          <div className="flex items-center gap-2">
            {tab === 'products' ? (
              <button
                type="button"
                onClick={() => {
                  setModalError('');
                  setProdModal({
                    mode: 'create',
                    data: {
                      sku: '',
                      name: '',
                      category: '',
                      unit: 'pcs',
                      unitPrice: 0,
                      minStockLevel: 10,
                      supplierId: '',
                      description: '',
                    },
                  });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
              >
                <Plus className="w-4 h-4" /> Add Product
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setModalError('');
                  setSupModal({
                    mode: 'create',
                    data: { name: '', contactName: '', email: '', phone: '', address: '' },
                  });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
              >
                <Plus className="w-4 h-4" /> Add Supplier
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('products')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
              tab === 'products' ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
            }`}
          >
            Products ({products.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('suppliers')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
              tab === 'suppliers' ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-600'
            }`}
          >
            Suppliers ({suppliers.length})
          </button>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
            className="rounded border-slate-300 text-indigo-600"
          />
          Show archived
        </label>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
      )}

      {loading ? (
        <div className="text-sm text-slate-500 text-center py-10">Loading catalog...</div>
      ) : tab === 'products' ? (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 text-left">SKU</th>
                <th className="px-4 py-3 text-left">Product</th>
                <th className="px-4 py-3 text-left">Category</th>
                <th className="px-4 py-3 text-left">Supplier</th>
                <th className="px-4 py-3 text-right">Unit Price (RM)</th>
                <th className="px-4 py-3 text-right">Min Stock</th>
                {canEdit && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.map((p) => (
                <tr key={p.id} className={p.isArchived ? 'bg-slate-50 text-slate-400' : 'hover:bg-slate-50'}>
                  <td className="px-4 py-3 font-mono text-xs">{p.sku}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">
                      {p.name}{' '}
                      {p.isArchived && (
                        <span className="ml-1 px-1.5 py-0.5 text-[10px] rounded bg-slate-200 text-slate-600">
                          ARCHIVED
                        </span>
                      )}
                    </div>
                    {p.description && <div className="text-xs text-slate-500">{p.description}</div>}
                  </td>
                  <td className="px-4 py-3 text-xs">{p.category}</td>
                  <td className="px-4 py-3 text-xs">{p.supplier?.name || '—'}</td>
                  <td className="px-4 py-3 text-right font-medium">{Number(p.unitPrice).toFixed(2)}</td>
                  <td className="px-4 py-3 text-right text-xs">
                    {p.minStockLevel} {p.unit}
                  </td>
                  {canEdit && (
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => {
                          setModalError('');
                          setProdModal({
                            mode: 'edit',
                            id: p.id,
                            data: {
                              sku: p.sku,
                              name: p.name,
                              category: p.category,
                              unit: p.unit,
                              unitPrice: Number(p.unitPrice),
                              minStockLevel: p.minStockLevel,
                              supplierId: p.supplierId || '',
                              description: p.description || '',
                            },
                          });
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                      >
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleArchiveProduct(p)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-rose-600"
                      >
                        {p.isArchived ? (
                          <>
                            <RotateCcw className="w-3.5 h-3.5" /> Restore
                          </>
                        ) : (
                          <>
                            <Archive className="w-3.5 h-3.5" /> Archive
                          </>
                        )}
                      </button>
                    </td>
                  )}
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
                <th className="px-4 py-3 text-left">Supplier Name</th>
                <th className="px-4 py-3 text-left">Contact</th>
                <th className="px-4 py-3 text-left">Email & Phone</th>
                <th className="px-4 py-3 text-left">Address</th>
                {canEdit && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((s) => (
                <tr key={s.id} className={s.isArchived ? 'bg-slate-50 text-slate-400' : 'hover:bg-slate-50'}>
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {s.name}
                    {s.isArchived && (
                      <span className="ml-2 px-1.5 py-0.5 text-[10px] rounded bg-slate-200 text-slate-600">
                        ARCHIVED
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs">{s.contactName || '—'}</td>
                  <td className="px-4 py-3 text-xs">
                    <div>{s.email || '—'}</div>
                    <div className="text-slate-500">{s.phone || ''}</div>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{s.address || '—'}</td>
                  {canEdit && (
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => {
                          setModalError('');
                          setSupModal({
                            mode: 'edit',
                            id: s.id,
                            data: {
                              name: s.name,
                              contactName: s.contactName || '',
                              email: s.email || '',
                              phone: s.phone || '',
                              address: s.address || '',
                            },
                          });
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:underline"
                      >
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleArchiveSupplier(s)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-rose-600"
                      >
                        {s.isArchived ? 'Restore' : 'Archive'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Product Modal */}
      {prodModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200">
            <h2 className="text-lg font-bold text-slate-900 mb-4">
              {prodModal.mode === 'create' ? 'Create Product' : 'Edit Product'}
            </h2>
            {modalError && (
              <div className="mb-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {modalError}
              </div>
            )}
            <form onSubmit={saveProduct} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">SKU *</label>
                  <input
                    required
                    value={prodModal.data.sku}
                    onChange={(e) => setProdModal({ ...prodModal, data: { ...prodModal.data, sku: e.target.value } })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Category *</label>
                  <input
                    required
                    value={prodModal.data.category}
                    onChange={(e) =>
                      setProdModal({ ...prodModal, data: { ...prodModal.data, category: e.target.value } })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Product Name *</label>
                <input
                  required
                  value={prodModal.data.name}
                  onChange={(e) => setProdModal({ ...prodModal, data: { ...prodModal.data, name: e.target.value } })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Unit *</label>
                  <input
                    required
                    value={prodModal.data.unit}
                    onChange={(e) => setProdModal({ ...prodModal, data: { ...prodModal.data, unit: e.target.value } })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Price (RM) *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={prodModal.data.unitPrice}
                    onChange={(e) =>
                      setProdModal({ ...prodModal, data: { ...prodModal.data, unitPrice: e.target.value } })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Min Stock *</label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={prodModal.data.minStockLevel}
                    onChange={(e) =>
                      setProdModal({ ...prodModal, data: { ...prodModal.data, minStockLevel: e.target.value } })
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier</label>
                <select
                  value={prodModal.data.supplierId}
                  onChange={(e) =>
                    setProdModal({ ...prodModal, data: { ...prodModal.data, supplierId: e.target.value } })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">None</option>
                  {suppliers
                    .filter((s) => !s.isArchived)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows="2"
                  value={prodModal.data.description}
                  onChange={(e) =>
                    setProdModal({ ...prodModal, data: { ...prodModal.data, description: e.target.value } })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setProdModal(null)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Save Product
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Supplier Modal */}
      {supModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200">
            <h2 className="text-lg font-bold text-slate-900 mb-4">
              {supModal.mode === 'create' ? 'Add Supplier' : 'Edit Supplier'}
            </h2>
            {modalError && (
              <div className="mb-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
                {modalError}
              </div>
            )}
            <form onSubmit={saveSupplier} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Supplier Name *</label>
                <input
                  required
                  value={supModal.data.name}
                  onChange={(e) => setSupModal({ ...supModal, data: { ...supModal.data, name: e.target.value } })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Person</label>
                <input
                  value={supModal.data.contactName}
                  onChange={(e) =>
                    setSupModal({ ...supModal, data: { ...supModal.data, contactName: e.target.value } })
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={supModal.data.email}
                    onChange={(e) => setSupModal({ ...supModal, data: { ...supModal.data, email: e.target.value } })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Phone</label>
                  <input
                    value={supModal.data.phone}
                    onChange={(e) => setSupModal({ ...supModal, data: { ...supModal.data, phone: e.target.value } })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Address</label>
                <textarea
                  rows="2"
                  value={supModal.data.address}
                  onChange={(e) => setSupModal({ ...supModal, data: { ...supModal.data, address: e.target.value } })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSupModal(null)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  Save Supplier
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
