import React, { useEffect, useState } from 'react';
import { ShieldAlert, Lock, RefreshCw } from 'lucide-react';
import { apiRequest } from '../api/client.js';

const SEV_BADGE = {
  INFO: 'bg-slate-100 text-slate-700',
  WARN: 'bg-amber-100 text-amber-800',
  HIGH: 'bg-rose-100 text-rose-700',
  CRITICAL: 'bg-rose-600 text-white',
};

export default function AuditLogsPage() {
  const [events, setEvents] = useState([]);
  const [stats, setStats] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [filters, setFilters] = useState({ service: '', severity: '', q: '' });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (targetPage = page) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(targetPage), limit: '25' });
      if (filters.service) params.set('service', filters.service);
      if (filters.severity) params.set('severity', filters.severity);
      if (filters.q.trim()) params.set('q', filters.q.trim());

      const [evRes, stRes] = await Promise.all([
        apiRequest(`/api/audit/events?${params.toString()}`),
        apiRequest('/api/audit/stats'),
      ]);
      setEvents(evRes.events || []);
      setPagination(evRes.pagination || { page: 1, totalPages: 1, total: 0 });
      setStats(stRes.stats || null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(page);
  }, [page, filters.service, filters.severity]);

  const handleFilterSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    load(1);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Security Audit Logs</h1>
          <p className="text-sm text-slate-500">
            Admin-only security trail. Protected by PostgreSQL immutability trigger (append-only, secrets scrubbed).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <Lock className="w-3.5 h-3.5" /> Append-Only Enforced
          </span>
          <button
            type="button"
            onClick={() => load(page)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500 font-semibold uppercase">Total Audit Records</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{stats.totalEvents}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500 font-semibold uppercase">Failed Logins (24h)</div>
            <div className="text-2xl font-bold text-amber-600 mt-1">{stats.failedLogins24h}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500 font-semibold uppercase">Access Denials (24h)</div>
            <div className="text-2xl font-bold text-rose-600 mt-1">{stats.accessDenials24h}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-xs text-slate-500 font-semibold uppercase">High / Critical (24h)</div>
            <div className="text-2xl font-bold text-rose-700 mt-1">{stats.highSeverity24h}</div>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <form
        onSubmit={handleFilterSubmit}
        className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center gap-3"
      >
        <select
          value={filters.service}
          onChange={(e) => {
            setPage(1);
            setFilters({ ...filters, service: e.target.value });
          }}
          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
        >
          <option value="">All Services</option>
          <option value="auth">auth</option>
          <option value="users">users</option>
          <option value="inventory">inventory</option>
          <option value="files">files</option>
          <option value="audit">audit</option>
        </select>

        <select
          value={filters.severity}
          onChange={(e) => {
            setPage(1);
            setFilters({ ...filters, severity: e.target.value });
          }}
          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
        >
          <option value="">All Severities</option>
          <option value="INFO">INFO</option>
          <option value="WARN">WARN</option>
          <option value="HIGH">HIGH</option>
          <option value="CRITICAL">CRITICAL</option>
        </select>

        <input
          type="text"
          value={filters.q}
          onChange={(e) => setFilters({ ...filters, q: e.target.value })}
          placeholder="Search action, email, IP..."
          className="flex-1 min-w-[200px] px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
        />

        <button
          type="submit"
          className="px-4 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800"
        >
          Apply Filters
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">{error}</div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 uppercase border-b border-slate-200">
            <tr>
              <th className="px-4 py-3 text-left">Timestamp</th>
              <th className="px-4 py-3 text-left">Service</th>
              <th className="px-4 py-3 text-center">Severity</th>
              <th className="px-4 py-3 text-left">Action</th>
              <th className="px-4 py-3 text-left">Actor</th>
              <th className="px-4 py-3 text-left">IP</th>
              <th className="px-4 py-3 text-left">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan="7" className="px-4 py-8 text-center text-xs text-slate-400">
                  Loading audit logs...
                </td>
              </tr>
            ) : events.length === 0 ? (
              <tr>
                <td colSpan="7" className="px-4 py-8 text-center text-xs text-slate-400">
                  No audit events match your filters.
                </td>
              </tr>
            ) : (
              events.map((ev) => (
                <tr key={ev.id} className="hover:bg-slate-50 align-top">
                  <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                    {new Date(ev.timestamp).toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{ev.service}</td>
                  <td className="px-4 py-2.5 text-center">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold ${
                        SEV_BADGE[ev.severity] || 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {(ev.severity === 'HIGH' || ev.severity === 'CRITICAL') && <ShieldAlert className="w-3 h-3" />}
                      {ev.severity}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900">{ev.action}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-700">
                    <div>{ev.actorEmail || 'anonymous'}</div>
                    {ev.actorRole && <div className="text-[10px] text-slate-400">{ev.actorRole}</div>}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{ev.ipAddress || '—'}</td>
                  <td className="px-4 py-2.5 text-[11px] font-mono text-slate-600 max-w-xs break-all">
                    {ev.details ? JSON.stringify(ev.details) : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      <div className="flex items-center justify-between text-xs text-slate-600">
        <span>
          Page {pagination.page} of {pagination.totalPages} ({pagination.total} events)
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= pagination.totalPages}
            onClick={() => setPage((p) => p + 1)}
            className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
