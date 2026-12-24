import React, { useEffect, useState } from 'react';
import { Upload, Download, Trash2, FileText, ShieldCheck } from 'lucide-react';
import { apiDownload, apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

const ALLOWED_EXT = ['.pdf', '.jpg', '.jpeg', '.png'];
const MAX_SIZE_BYTES = 5 * 1024 * 1024;

export default function DocumentsPage() {
  const { user } = useAuth();
  const [documents, setDocuments] = useState([]);
  const [warehouses, setWarehouses] = useState([]);
  const [warehouseFilter, setWarehouseFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [file, setFile] = useState(null);
  const [warehouseId, setWarehouseId] = useState('');
  const [documentType, setDocumentType] = useState('DELIVERY_ORDER');
  const [referenceCode, setReferenceCode] = useState('');
  const [uploading, setUploading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const qs = warehouseFilter ? `?warehouseId=${warehouseFilter}` : '';
      const [docRes, whRes] = await Promise.all([
        apiRequest(`/api/files${qs}`),
        apiRequest('/api/inventory/warehouses'),
      ]);
      setDocuments(docRes.documents || []);
      const whList = whRes.warehouses || [];
      setWarehouses(whList);
      if (!warehouseId && whList.length > 0) setWarehouseId(whList[0].id);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [warehouseFilter]);

  const handleUpload = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!file) {
      setError('Please choose a PDF, JPG, or PNG file to upload.');
      return;
    }
    if (!warehouseId) {
      setError('Please select a warehouse.');
      return;
    }

    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXT.some((ext) => lower.endsWith(ext))) {
      setError('Client validation: Only PDF, JPG, and PNG files are allowed.');
      return;
    }
    if (file.size > MAX_SIZE_BYTES) {
      setError('Client validation: File exceeds maximum size of 5 MB.');
      return;
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('warehouseId', warehouseId);
    formData.append('documentType', documentType);
    if (referenceCode.trim()) formData.append('referenceCode', referenceCode.trim());

    setUploading(true);
    try {
      await apiRequest('/api/files', {
        method: 'POST',
        body: formData,
        isFormData: true,
      });
      setSuccess('Document validated (extension, MIME, magic bytes, size) and stored securely outside web root.');
      setFile(null);
      setReferenceCode('');
      const inputEl = document.getElementById('doc-file-input');
      if (inputEl) inputEl.value = '';
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (doc) => {
    setError('');
    try {
      await apiDownload(`/api/files/${doc.id}`, doc.originalName);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleDelete = async (doc) => {
    if (!window.confirm(`Permanently delete "${doc.originalName}"?`)) return;
    setError('');
    try {
      await apiRequest(`/api/files/${doc.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Delivery Orders & Invoices</h1>
        <p className="text-sm text-slate-500">
          Upload and download verified documents (PDF, JPG, PNG · max 5 MB). Stored with random UUID filenames outside the web root.
        </p>
      </div>

      {/* Upload Form Card */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
        <div className="flex items-center gap-2 mb-3">
          <ShieldCheck className="w-4 h-4 text-emerald-600" />
          <h2 className="text-sm font-bold text-slate-900">Secure Document Upload</h2>
        </div>

        {error && (
          <div className="mb-3 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
        )}
        {success && (
          <div className="mb-3 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs">
            {success}
          </div>
        )}

        <form onSubmit={handleUpload} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Warehouse *</label>
            <select
              required
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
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
            <label className="block text-xs font-semibold text-slate-700 mb-1">Document Type</label>
            <select
              value={documentType}
              onChange={(e) => setDocumentType(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="DELIVERY_ORDER">Delivery Order</option>
              <option value="INVOICE">Invoice</option>
              <option value="OTHER">Other</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Reference Code</label>
            <input
              type="text"
              value={referenceCode}
              onChange={(e) => setReferenceCode(e.target.value)}
              placeholder="INV-2026-009"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">File (PDF/JPG/PNG, ≤5MB) *</label>
            <input
              id="doc-file-input"
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="w-full text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100"
            />
          </div>

          <button
            type="submit"
            disabled={uploading}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold disabled:opacity-60"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Validating...' : 'Upload'}
          </button>
        </form>
      </div>

      {/* Filter & List */}
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-slate-800">Stored Documents ({documents.length})</h2>
        <select
          value={warehouseFilter}
          onChange={(e) => setWarehouseFilter(e.target.value)}
          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
        >
          <option value="">All Accessible Warehouses</option>
          {warehouses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.code} — {w.name}
            </option>
          ))}
        </select>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
            <tr>
              <th className="px-4 py-3 text-left">Document</th>
              <th className="px-4 py-3 text-left">Type / Ref</th>
              <th className="px-4 py-3 text-left">Warehouse</th>
              <th className="px-4 py-3 text-right">Size</th>
              <th className="px-4 py-3 text-left">Uploaded By</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan="6" className="px-4 py-8 text-center text-xs text-slate-400">
                  Loading documents...
                </td>
              </tr>
            ) : documents.length === 0 ? (
              <tr>
                <td colSpan="6" className="px-4 py-8 text-center text-xs text-slate-400">
                  No documents uploaded yet.
                </td>
              </tr>
            ) : (
              documents.map((doc) => (
                <tr key={doc.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-indigo-500 shrink-0" />
                      <div>
                        <div className="font-medium text-slate-900">{doc.originalName}</div>
                        <div className="text-[11px] font-mono text-slate-400">SHA256: {doc.sha256Hash.slice(0, 16)}…</div>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                      {doc.documentType.replace('_', ' ')}
                    </span>
                    {doc.referenceCode && <div className="font-mono text-slate-500 mt-0.5">{doc.referenceCode}</div>}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-700">{doc.warehouseLabel}</td>
                  <td className="px-4 py-3 text-right text-xs text-slate-600">
                    {(doc.sizeBytes / 1024).toFixed(1)} KB
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    <div>{doc.uploadedByEmail}</div>
                    <div className="text-[11px] text-slate-400">{new Date(doc.createdAt).toLocaleString()}</div>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => handleDownload(doc)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-xs font-semibold"
                    >
                      <Download className="w-3.5 h-3.5" /> Download
                    </button>
                    {user?.role === 'ADMIN' && (
                      <button
                        type="button"
                        onClick={() => handleDelete(doc)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-rose-600 hover:bg-rose-50 text-xs font-semibold"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
