import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Package,
  AlertTriangle,
  Warehouse,
  ClipboardList,
  ArrowUpRight,
  ArrowDownRight,
  ShieldAlert,
  RefreshCw,
} from 'lucide-react';
import { apiRequest } from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

export default function DashboardPage() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [auditStats, setAuditStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const summaryRes = await apiRequest('/api/inventory/summary');
      setData(summaryRes);
      if (user?.role === 'ADMIN') {
        const statsRes = await apiRequest('/api/audit/stats').catch(() => null);
        if (statsRes) setAuditStats(statsRes.stats);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [user?.role]);

  if (loading) {
    return <div className="text-sm text-slate-500 py-12 text-center">Loading dashboard...</div>;
  }

  if (error) {
    return (
      <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm">
        Failed to load dashboard: {error}
      </div>
    );
  }

  const s = data?.summary || {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Operations Dashboard</h1>
          <p className="text-sm text-slate-500">
            {user?.role === 'STAFF'
              ? 'Showing inventory metrics scoped to your assigned warehouse(s).'
              : 'Global overview across all warehouses and stock activities.'}
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh
        </button>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Active Products</span>
            <Package className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">{s.totalProducts ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">{s.totalStockUnits ?? 0} total units on hand</div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Low Stock Alerts</span>
            <AlertTriangle className="w-5 h-5 text-amber-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-amber-600">{s.lowStockCount ?? 0}</div>
          <Link to="/stock" className="mt-1 inline-block text-xs font-medium text-indigo-600 hover:underline">
            Inspect low-stock items →
          </Link>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              {user?.role === 'STAFF' ? 'Assigned Warehouses' : 'Active Warehouses'}
            </span>
            <Warehouse className="w-5 h-5 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">{s.activeWarehouses ?? 0}</div>
          <div className="mt-1 text-xs text-slate-500">Active inventory locations</div>
        </div>

        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Pending Adjustments</span>
            <ClipboardList className="w-5 h-5 text-violet-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">{s.pendingAdjustmentsCount ?? 0}</div>
          <Link to="/adjustments" className="mt-1 inline-block text-xs font-medium text-indigo-600 hover:underline">
            Review adjustment queue →
          </Link>
        </div>
      </div>

      {/* Admin Security Monitoring Strip */}
      {user?.role === 'ADMIN' && auditStats && (
        <div className="bg-slate-900 text-white rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-rose-500/20 flex items-center justify-center">
              <ShieldAlert className="w-5 h-5 text-rose-400" />
            </div>
            <div>
              <div className="text-sm font-semibold">Security Monitoring (Last 24 Hours)</div>
              <div className="text-xs text-slate-400">Append-only audit trail across all microservices</div>
            </div>
          </div>
          <div className="flex flex-wrap gap-6 text-center">
            <div>
              <div className="text-lg font-bold">{auditStats.last24hEvents}</div>
              <div className="text-[11px] text-slate-400">Events</div>
            </div>
            <div>
              <div className="text-lg font-bold text-amber-400">{auditStats.failedLogins24h}</div>
              <div className="text-[11px] text-slate-400">Failed Logins</div>
            </div>
            <div>
              <div className="text-lg font-bold text-rose-400">{auditStats.accessDenials24h}</div>
              <div className="text-[11px] text-slate-400">Access Denials</div>
            </div>
            <Link
              to="/audit"
              className="self-center px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold"
            >
              View Audit Logs
            </Link>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Low Stock Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Low-Stock Items</h2>
            <span className="text-xs text-amber-600 font-semibold">At or below minimum</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-2.5 text-left">Product</th>
                  <th className="px-4 py-2.5 text-left">Warehouse</th>
                  <th className="px-4 py-2.5 text-right">Qty / Min</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.lowStockItems || []).length === 0 ? (
                  <tr>
                    <td colSpan="3" className="px-4 py-8 text-center text-xs text-slate-400">
                      All monitored products are above minimum stock levels.
                    </td>
                  </tr>
                ) : (
                  data.lowStockItems.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-slate-900">{item.product.name}</div>
                        <div className="text-xs text-slate-500">{item.product.sku}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{item.warehouse.code}</td>
                      <td className="px-4 py-2.5 text-right">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                          {item.quantity} / {item.product.minStockLevel} {item.product.unit}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recent Movements */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Recent Stock Movements</h2>
            <Link to="/stock" className="text-xs font-medium text-indigo-600 hover:underline">
              See all
            </Link>
          </div>
          <div className="divide-y divide-slate-100">
            {(data?.recentMovements || []).length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-400">No recent movements recorded.</div>
            ) : (
              data.recentMovements.map((m) => (
                <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        m.type === 'IN'
                          ? 'bg-emerald-50 text-emerald-600'
                          : m.type === 'OUT'
                          ? 'bg-rose-50 text-rose-600'
                          : 'bg-indigo-50 text-indigo-600'
                      }`}
                    >
                      {m.type === 'OUT' ? (
                        <ArrowDownRight className="w-4 h-4" />
                      ) : (
                        <ArrowUpRight className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">{m.product.name}</div>
                      <div className="text-xs text-slate-500">
                        {m.warehouse.code} · {m.performedByEmail}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-bold text-slate-800">
                      {m.type} {m.quantity} {m.product.unit}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {m.previousQty} → {m.newQty}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
