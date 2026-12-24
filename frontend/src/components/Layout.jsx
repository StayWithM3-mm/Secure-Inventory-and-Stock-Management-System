import React, { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Boxes,
  ArrowLeftRight,
  SlidersHorizontal,
  Package,
  FileText,
  Users,
  ShieldAlert,
  UserCircle,
  LogOut,
  ShieldCheck,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';

const ROLE_BADGE = {
  ADMIN: 'bg-rose-100 text-rose-700 border-rose-200',
  MANAGER: 'bg-indigo-100 text-indigo-700 border-indigo-200',
  STAFF: 'bg-emerald-100 text-emerald-700 border-emerald-200',
};

export default function Layout({ children }) {
  const { user, profile, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, roles: ['ADMIN', 'MANAGER', 'STAFF'] },
    { to: '/stock', label: 'Stock & Movements', icon: Boxes, roles: ['ADMIN', 'MANAGER', 'STAFF'] },
    { to: '/adjustments', label: 'Adjustments', icon: SlidersHorizontal, roles: ['ADMIN', 'MANAGER', 'STAFF'] },
    { to: '/catalog', label: 'Products & Suppliers', icon: Package, roles: ['ADMIN', 'MANAGER', 'STAFF'] },
    { to: '/documents', label: 'Delivery Documents', icon: FileText, roles: ['ADMIN', 'MANAGER', 'STAFF'] },
    { to: '/admin', label: 'Users & Warehouses', icon: Users, roles: ['ADMIN'] },
    { to: '/audit', label: 'Audit Logs', icon: ShieldAlert, roles: ['ADMIN'] },
    { to: '/profile', label: 'Profile & Security', icon: UserCircle, roles: ['ADMIN', 'MANAGER', 'STAFF'] },
  ].filter((item) => user && item.roles.includes(user.role));

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen flex bg-slate-50">
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-slate-900 text-slate-100 flex flex-col transform transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-600 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="font-bold text-sm tracking-tight text-white">SecureInv</div>
              <div className="text-[11px] text-slate-400">Stock Management</div>
            </div>
          </div>
          <button
            type="button"
            className="lg:hidden text-slate-400 hover:text-white"
            onClick={() => setMobileOpen(false)}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 bg-slate-950/40">
          <div className="text-xs font-medium text-white truncate">
            {profile?.fullName || user?.email}
          </div>
          <div className="text-[11px] text-slate-400 truncate mt-0.5">{user?.email}</div>
          <div className="mt-3 flex items-center justify-between">
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${
                ROLE_BADGE[user?.role] || 'bg-slate-100 text-slate-700'
              }`}
            >
              {user?.role}
            </span>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-rose-400 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between sticky top-0 z-20">
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500">
              <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-600" />
              <span>HTTPS + Server-Side Session + CSRF Protected</span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {user?.role === 'STAFF' && profile?.warehouseAssignments?.length > 0 && (
              <span className="hidden md:inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                Assigned: {profile.warehouseAssignments.map((w) => w.warehouseName.split(' - ')[0]).join(', ')}
              </span>
            )}
            <span className="text-xs text-slate-500">Idle timeout: 15m</span>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-8 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
