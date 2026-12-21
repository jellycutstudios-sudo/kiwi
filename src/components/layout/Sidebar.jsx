import { useState, useEffect, useRef } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { useOrderStore } from '../../stores/orderStore';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../../firebase';
import {
  LayoutDashboard, Utensils, Armchair,
  ChefHat, BarChart3, Users, UtensilsCrossed,
  Settings, Building2, ChevronLeft, ChevronRight, LogOut,
  Wallet, WalletCards, Smartphone, Bike, Package, HeartHandshake, Calendar, X, MonitorPlay, ReceiptText, BookOpen, RefreshCw,
  ChevronDown, Copy, Check, ShieldCheck, Plus,
  Eye, MapPin, Star, Layers
} from 'lucide-react';
import toast from 'react-hot-toast';
import HelpGuide from '../shared/HelpGuide';
import { useBusinessConfig } from '../../hooks/useBusinessConfig';
import { useUpdateStore } from '../../stores/updateStore';
import ThemeToggle from '../shared/ThemeToggle';
import SlidingTabPill from '../shared/SlidingTabPill';
import SidebarNavHighlight from './SidebarNavHighlight';

const NAV = [
  { key: 'dashboard', path: '/dashboard', icon: LayoutDashboard, label: 'dashboard', roles: ['admin', 'super_admin', 'manager', 'cashier'] },
  { key: 'pos', path: '/pos', icon: Utensils, label: 'pos', roles: ['admin', 'super_admin', 'manager', 'cashier', 'waiter', 'server', 'runner', 'captain'] },
  { key: 'tables', path: '/tables', icon: Armchair, label: 'tables', roles: ['admin', 'super_admin', 'manager', 'cashier', 'waiter', 'server', 'runner', 'captain'], requiredMode: 'table' },
  { key: 'online_orders', path: '/online-orders', icon: Smartphone, label: 'onlineOrders', roles: ['admin', 'super_admin', 'manager', 'cashier'], badgeType: 'onlineOrders', requiredMode: 'online' },
  { key: 'delivery_hub', path: '/admin/delivery-hub', icon: Bike, label: 'deliveryHub', roles: ['admin', 'super_admin', 'manager'], requiredMode: 'delivery_hub' },
  { key: 'kds', path: '/kds', icon: ChefHat, label: 'kitchen', roles: ['admin', 'super_admin', 'manager', 'kitchen'], requiredMode: 'kds' },
  { key: 'reports', path: '/reports', icon: BarChart3, label: 'reports', roles: ['admin', 'super_admin', 'manager'] },
];

const ADMIN_NAV = [
  { key: 'staff', path: '/admin/staff', icon: Users, label: 'staff', roles: ['admin', 'super_admin'] },
  { key: 'payroll', path: '/admin/payroll', icon: Wallet, label: 'payroll', roles: ['admin', 'super_admin'], requiredMode: 'payroll' },
  { key: 'expenses', path: '/admin/expenses', icon: WalletCards, label: 'expenses', roles: ['admin', 'super_admin', 'manager'] },
  { key: 'menu', path: '/admin/menu', icon: UtensilsCrossed, label: 'menu', roles: ['admin', 'super_admin', 'manager'] },
  { key: 'inventory', path: '/admin/inventory', icon: Package, label: 'inventory', roles: ['admin', 'super_admin', 'manager'], requiredMode: 'inventory' },
  { key: 'customers', path: '/admin/customers', icon: HeartHandshake, label: 'customers', roles: ['admin', 'super_admin', 'manager'], requiredMode: 'customers' },
  { key: 'reservations', path: '/admin/reservations', icon: Calendar, label: 'reservations', roles: ['admin', 'super_admin', 'manager'], requiredMode: 'reservations' },
  { key: 'transactions', path: '/admin/transactions', icon: ReceiptText, label: 'transactions', roles: ['admin', 'super_admin', 'manager'] },
  { key: 'posters', path: '/admin/posters', icon: MonitorPlay, label: 'posters', roles: ['admin', 'super_admin'], requiredMode: 'posters' },
  { key: 'settings', path: '/admin/settings', icon: Settings, label: 'settings', roles: ['admin', 'super_admin'] },
  { key: 'restaurants', path: '/admin/restaurants', icon: Building2, label: 'branches', roles: ['admin', 'super_admin'] },
];

export default function Sidebar({ collapsed, setCollapsed, mobileOpen, setMobileOpen }) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const user = useAuthStore(s => s.user);
  const staffDoc = useAuthStore(s => s.staffDoc);
  const signOut = useAuthStore(s => s.signOut);
  const restaurant = useAuthStore(s => s.restaurant);
  const unreadOnlineCount = useOrderStore(s => s.unreadOnlineCount ?? 0);
  const onlineOrders = useOrderStore(s => s.onlineOrders ?? []);
  const activeOrdersCount = useOrderStore(s => s.activeOrders?.length ?? 0);
  const role = staffDoc?.role ?? (user && !user.isAnonymous && !user.isPinLogin ? 'admin' : null);
  const { terms, hasMode, isBillOnly } = useBusinessConfig();
  const hasUpdate = useUpdateStore(s => s.hasUpdate);
  const isUpdating = useUpdateStore(s => s.isUpdating);
  const applyUpdate = useUpdateStore(s => s.applyUpdate);

  const switchRestaurant = useAuthStore(s => s.switchRestaurant);
  const [anyPlatformPaused, setAnyPlatformPaused] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  // Multi-Branch Outlet Switcher State
  const [availableOutlets, setAvailableOutlets] = useState([]);
  const [outletMenuOpen, setOutletMenuOpen] = useState(false);
  const outletDropdownRef = useRef(null);
  const outletTriggerRef = useRef(null);

  // Close outlet switcher on click outside
  useEffect(() => {
    if (!outletMenuOpen) return;
    const handleOutside = (e) => {
      if (
        outletDropdownRef.current && !outletDropdownRef.current.contains(e.target) &&
        outletTriggerRef.current && !outletTriggerRef.current.contains(e.target)
      ) {
        setOutletMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [outletMenuOpen]);

  // Query sibling branches for franchise owner or super admin
  const restId = restaurant?.id;
  const restBrandId = restaurant?.brandId;
  useEffect(() => {
    const currentRest = useAuthStore.getState().restaurant;
    if (role !== 'super_admin' && !restId) {
      setAvailableOutlets([]);
      return;
    }

    let q = null;
    if (role === 'super_admin') {
      q = collection(db, 'restaurants');
    } else if (role === 'admin' && !staffDoc?.isPinLogin) {
      if (restBrandId) {
        q = query(collection(db, 'restaurants'), where('brandId', '==', restBrandId));
      } else if (user?.uid) {
        q = query(collection(db, 'restaurants'), where('ownerUid', '==', user.uid));
      }
    }

    if (!q) {
      setAvailableOutlets(currentRest ? [currentRest] : []);
      return;
    }

    const unsub = onSnapshot(q, (snap) => {
      const latestRest = useAuthStore.getState().restaurant;
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      const filtered = role === 'super_admin'
        ? list
        : list.filter(r => {
          const isMatch = (restBrandId && r.brandId === restBrandId) || (user?.uid && r.ownerUid === user.uid);
          return isMatch && (r.id === restId || r.status === 'approved');
        });
      setAvailableOutlets(filtered.length > 0 ? filtered : (latestRest ? [latestRest] : []));
    }, (err) => {
      console.warn('Sidebar availableOutlets listener:', err);
      const latestRest = useAuthStore.getState().restaurant;
      setAvailableOutlets(latestRest ? [latestRest] : []);
    });

    return unsub;
  }, [restId, restBrandId, user?.uid, role, staffDoc?.isPinLogin]);

  // Back-Office vs Live Terminals scope: Back-Office is always default for Admins/Managers
  const isBackOfficeRoute = location.pathname.startsWith('/admin') || location.pathname === '/dashboard' || location.pathname === '/reports';
  const isAdminRole = ['admin', 'super_admin', 'manager'].includes(role);
  const [navScope, setNavScope] = useState(() => (isAdminRole || isBackOfficeRoute ? 'manage' : 'service'));

  useEffect(() => {
    if (isBackOfficeRoute) {
      setNavScope('manage');
    } else if (!isAdminRole) {
      setNavScope('service');
    }
  }, [isBackOfficeRoute, isAdminRole]);

  const sidebarRef = useRef(null);
  const sidebarNavRef = useRef(null);
  const navScopeTabsRef = useRef(null);

  // Close on Escape key or clicking outside when mobile sidebar is open
  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileOpen(false);
      }
    };
    const handleClickOutside = (e) => {
      if (sidebarRef.current && !sidebarRef.current.contains(e.target)) {
        const burgerBtn = document.getElementById('burger-menu-btn');
        const brandBtn = document.getElementById('pos-topbar-brand-btn');
        if ((burgerBtn && burgerBtn.contains(e.target)) || (brandBtn && brandBtn.contains(e.target))) return;
        setMobileOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside, { passive: true });

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, [mobileOpen, setMobileOpen]);

  // Prevent background scrolling when mobile drawer is open
  useEffect(() => {
    if (mobileOpen) {
      const original = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = original;
      };
    }
  }, [mobileOpen]);

  useEffect(() => {
    if (!restaurant?.id || !['admin', 'super_admin', 'manager'].includes(role)) {
      setAnyPlatformPaused(false);
      return;
    }
    const integrations = useAuthStore.getState().restaurant?.deliveryIntegrations || restaurant?.deliveryIntegrations || {};
    const hasActiveIntegrations = Object.values(integrations).some(c => c?.enabled === true);
    if (!hasActiveIntegrations) {
      setAnyPlatformPaused(false);
      return;
    }

    const q = collection(db, 'restaurants', restaurant.id, 'deliverySettings');
    const unsub = onSnapshot(q, (snap) => {
      let paused = false;
      const now = new Date();
      const integrations = useAuthStore.getState().restaurant?.deliveryIntegrations || restaurant?.deliveryIntegrations || {};
      snap.forEach(docSnap => {
        // Only count as paused if this channel is actually enabled/active
        const platformConfig = integrations[docSnap.id];
        if (!platformConfig || platformConfig.enabled !== true) {
          return;
        }

        const data = docSnap.data();
        if (data.paused) {
          if (data.pauseUntil) {
            const resumeTime = data.pauseUntil.toDate ? data.pauseUntil.toDate() : new Date(data.pauseUntil);
            if (resumeTime > now) {
              paused = true;
            }
          } else {
            paused = true;
          }
        }
      });
      setAnyPlatformPaused(paused);
    }, (err) => {
      console.warn('Sidebar deliverySettings listener:', err);
    });
    return unsub;
  }, [restaurant?.id, restaurant?.deliveryIntegrations, role]);

  const handleItemClick = () => {
    if (setMobileOpen) {
      setMobileOpen(false);
    }
  };

  const isAdmin = ['admin', 'super_admin', 'manager'].includes(role);
  const isSuperAdmin = role === 'super_admin';
  const pendingApprovalsCount = isSuperAdmin
    ? availableOutlets.filter(r => r.status === 'pending' || r.status === 'trial_pending').length
    : 0;

  const handleSignOut = async () => {
    await signOut();
    toast.success('Signed out');
  };

  const isCollapsed = collapsed && !mobileOpen;

  const displayName = staffDoc?.name === 'Super Admin'
    ? (staffDoc?.email ?? 'Super Admin')
    : (staffDoc?.name ?? 'User');

  const staffInitials = (displayName || 'U')
    .split(' ')
    .filter(Boolean)
    .map(w => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const filteredAdminNav = ADMIN_NAV.filter(n => {
    if (n.superAdmin && !isSuperAdmin) return false;
    if (n.roles && !n.roles.includes(role)) return false;
    if (isBillOnly && (n.key === 'reservations' || n.key === 'payroll')) return false;
    // Smart auto-hide for Outlets & Branches (Option A):
    // Only display if the user has more than 1 branch, or is a platform super_admin
    if (n.key === 'restaurants' && !isSuperAdmin && availableOutlets.length <= 1) {
      return false;
    }
    if (n.requiredMode && (!isSuperAdmin || restaurant)) {
      return hasMode(n.requiredMode);
    }
    return true;
  });

  return (
    <aside ref={sidebarRef} className={`sidebar ${isCollapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}>
      {/* Header */}
      <div
        className="sidebar-header"
        onClick={isCollapsed ? () => setCollapsed(false) : undefined}
        style={{
          display: 'flex',
          justifyContent: isCollapsed ? 'center' : 'space-between',
          alignItems: 'center',
          width: '100%',
          padding: isCollapsed ? 0 : '0 var(--space-4)',
          height: '58px',
          cursor: isCollapsed ? 'pointer' : 'default'
        }}
        title={isCollapsed ? "Expand menu" : undefined}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', justifyContent: isCollapsed ? 'center' : 'flex-start', width: isCollapsed ? '100%' : 'auto' }}>
          <img src="/ricon.svg" alt="DineOS" style={{ width: '32px', height: '32px', display: 'block', flexShrink: 0 }} />
          <span
            className="nav-item-label"
            style={{
              '--nav-idx': 0,
              fontSize: '16px',
              fontWeight: 800,
              letterSpacing: '-0.3px',
              color: 'var(--color-label)',
              flex: isCollapsed ? '0 0 0' : 'none',
            }}
          >
            DineOS
          </span>
        </div>
        {!isCollapsed && !mobileOpen && (
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => setCollapsed(true)}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-label-secondary)',
              padding: 0,
              touchAction: 'manipulation',
            }}
          >
            <ChevronLeft size={18} className="sidebar-collapse-chevron" />
          </button>
        )}
        {mobileOpen && (
          <button
            type="button"
            className="sidebar-close-btn"
            onClick={() => setMobileOpen(false)}
            title="Close menu"
            aria-label="Close navigation menu"
            style={{
              width: '44px',
              height: '44px',
              minWidth: '44px',
              minHeight: '44px',
              borderRadius: '12px',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              cursor: 'pointer',
              padding: 0,
              flexShrink: 0,
            }}
          >
            <X size={22} strokeWidth={2.3} />
          </button>
        )}
      </div>

      {/* Super Admin Platform Pill (Global Scope) */}
      {!isCollapsed && isSuperAdmin && !restaurant && (
        <div className="sidebar-outlet-card" style={{
          margin: '10px 12px 4px',
          padding: '10px 12px',
          background: 'rgba(59, 130, 246, 0.08)',
          border: '1px solid rgba(59, 130, 246, 0.25)',
          borderRadius: '12px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px'
        }}>
          <div style={{
            width: '28px',
            height: '28px',
            borderRadius: '8px',
            background: 'rgba(59, 130, 246, 0.16)',
            color: '#3b82f6',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <ShieldCheck size={16} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-label)' }}>
              Platform Super Admin
            </div>
            <div style={{ fontSize: '11px', color: 'var(--color-label-secondary)', marginTop: '1px' }}>
              Global SaaS Console • {availableOutlets.length} Tenants
            </div>
          </div>
        </div>
      )}

      {/* Super Admin Tenant Inspection Pill (When inspecting a single outlet) */}
      {!isCollapsed && isSuperAdmin && restaurant && (
        <div className="sidebar-outlet-card" style={{
          margin: '10px 12px 4px',
          padding: '10px 12px',
          background: 'rgba(245, 158, 11, 0.10)',
          border: '1px solid rgba(245, 158, 11, 0.35)',
          borderRadius: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div style={{
              width: '24px',
              height: '24px',
              borderRadius: '6px',
              background: 'rgba(245, 158, 11, 0.2)',
              color: '#f59e0b',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}>
              <Eye size={13} />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--color-label)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {restaurant.name}
              </div>
              <div style={{ fontSize: '10px', color: '#f59e0b', fontWeight: 600 }}>
                Tenant Inspection Mode
              </div>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              switchRestaurant(null);
              toast.success('Exited to Platform Console');
              navigate('/admin/restaurants');
            }}
            style={{ width: '100%', height: '26px', fontSize: '11px', padding: '0 6px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}
          >
            <X size={12} /> Exit to Platform Console
          </button>
        </div>
      )}

      {/* Normal Restaurant Info Pill & Multi-Branch Switcher */}
      {!isCollapsed && !isSuperAdmin && restaurant?.name && (
        <div
          ref={outletTriggerRef}
          className="sidebar-outlet-card"
          onClick={() => {
            if (availableOutlets.length > 1) {
              setOutletMenuOpen(v => !v);
            }
          }}
          title={availableOutlets.length > 1 ? 'Tap to switch branch location' : undefined}
          style={{
            margin: '8px 12px 4px',
            padding: '8px 10px',
            minHeight: '44px',
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-separator)',
            borderRadius: '12px',
            display: 'flex',
            alignItems: 'center',
            gap: '9px',
            position: 'relative',
            cursor: availableOutlets.length > 1 ? 'pointer' : 'default',
            userSelect: 'none',
            touchAction: 'manipulation',
          }}
        >
          <div style={{
            width: '28px',
            height: '28px',
            borderRadius: '8px',
            background: 'rgba(16, 185, 129, 0.14)',
            color: '#10b981',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0
          }}>
            <MapPin size={14} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '6px',
            }}>
              <div style={{
                fontSize: '13px',
                fontWeight: 700,
                color: 'var(--color-label)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap'
              }}>
                {restaurant.name}
              </div>
              {availableOutlets.length > 1 && (
                <div style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                  fontSize: '10px',
                  fontWeight: 800,
                  color: 'var(--color-accent, #38bdf8)',
                  background: 'rgba(56, 189, 248, 0.12)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  padding: '2px 6px',
                  borderRadius: '6px',
                  flexShrink: 0
                }}>
                  <span>{availableOutlets.length}</span>
                  <ChevronDown size={11} style={{ transform: outletMenuOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s ease' }} />
                </div>
              )}
            </div>
          </div>

          {/* Floating Outlet Switcher Dropdown */}
          {outletMenuOpen && availableOutlets.length > 1 && (
            <div
              ref={outletDropdownRef}
              onClick={e => e.stopPropagation()}
              style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                left: 0,
                right: 0,
                background: 'var(--color-bg-elevated, #181c28)',
                border: '1px solid var(--color-separator-opaque, rgba(255,255,255,0.16))',
                borderRadius: '14px',
                boxShadow: '0 18px 44px rgba(0, 0, 0, 0.6)',
                zIndex: 120,
                padding: '8px',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                maxHeight: '300px',
                overflowY: 'auto'
              }}
            >
              <div style={{
                fontSize: '10px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
                color: 'var(--color-label-tertiary)',
                padding: '4px 6px 6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 6,
                borderBottom: '1px solid var(--color-separator)',
                marginBottom: 2
              }}>
                <span>Switch Outlet</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const restIdToShow = restaurant.customId || restaurant.slug || restaurant.id;
                    if (!restIdToShow) return;
                    navigator.clipboard.writeText(restIdToShow);
                    setCopiedId(true);
                    toast.success(`Copied Restaurant ID: ${restIdToShow}`, { id: 'copy-rest-id' });
                    setTimeout(() => setCopiedId(false), 2000);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '10px',
                    fontWeight: 700,
                    textTransform: 'none',
                    color: 'var(--color-label-secondary)',
                    background: 'var(--color-bg-secondary)',
                    border: '1px solid var(--color-separator)',
                    borderRadius: '6px',
                    padding: '3px 7px',
                    cursor: 'pointer',
                  }}
                  title="Copy Restaurant ID"
                >
                  <span style={{ fontFamily: 'monospace' }}>{restaurant.customId || restaurant.slug || restaurant.id}</span>
                  {copiedId ? <Check size={10} color="#10b981" /> : <Copy size={10} style={{ opacity: 0.7 }} />}
                </button>
              </div>
              {availableOutlets.map(out => {
                const isActive = out.id === restaurant.id;
                return (
                  <button
                    key={out.id}
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const result = await switchRestaurant(out);
                      if (!result?.ok) { toast.error(result?.error || 'Unable to switch branch.'); return; }
                      setOutletMenuOpen(false);
                      toast.success(`Switched to ${out.name}`);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      minHeight: '44px',
                      padding: '8px 10px',
                      borderRadius: '10px',
                      background: isActive ? 'rgba(56, 189, 248, 0.12)' : 'transparent',
                      border: isActive ? '1px solid rgba(56, 189, 248, 0.35)' : '1px solid transparent',
                      cursor: 'pointer',
                      width: '100%',
                      textAlign: 'left',
                      touchAction: 'manipulation',
                      transition: 'background 0.12s ease'
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{
                        fontSize: '13px',
                        fontWeight: isActive ? 750 : 600,
                        color: isActive ? '#38bdf8' : 'var(--color-label)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px'
                      }}>
                        {(out.isMainBranch || (!out.parentRestaurantId && out.isMainBranch !== false)) ? (
                          <Star size={13} color="#8b5cf6" style={{ flexShrink: 0 }} />
                        ) : (
                          <MapPin size={13} color="#10b981" style={{ flexShrink: 0 }} />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{out.name}</span>
                        {(out.isMainBranch || (!out.parentRestaurantId && out.isMainBranch !== false)) && (
                          <span style={{ fontSize: '9px', padding: '1px 5px', borderRadius: '4px', background: 'rgba(139, 92, 246, 0.2)', color: '#a78bfa', fontWeight: 700, flexShrink: 0 }}>HQ</span>
                        )}
                      </span>
                      {out.address && (
                        <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingLeft: 19 }}>
                          {out.address}
                        </span>
                      )}
                    </div>
                    {isActive && <Check size={15} color="#10b981" style={{ flexShrink: 0, marginLeft: 8 }} />}
                  </button>
                );
              })}
              <div style={{ borderTop: '1px solid var(--color-separator)', marginTop: '4px', paddingTop: '4px' }}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOutletMenuOpen(false);
                    navigate('/admin/restaurants');
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    minHeight: '42px',
                    padding: '8px 10px',
                    borderRadius: '10px',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    width: '100%',
                    color: 'var(--color-accent, #38bdf8)',
                    fontSize: '12.5px',
                    fontWeight: 700,
                    touchAction: 'manipulation',
                  }}
                >
                  <Plus size={15} /> Add New Branch
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Navigation Links */}
      <nav ref={sidebarNavRef} className="sidebar-nav has-sliding-hl">
        <SidebarNavHighlight
          navRef={sidebarNavRef}
          activeSignature={`${location.pathname}-${navScope}-${isSuperAdmin}-${Boolean(restaurant)}`}
          isCollapsed={isCollapsed}
        />
        {isSuperAdmin && !restaurant ? (
          <div className="sidebar-nav-group">
            {!isCollapsed && (
              <div className="sidebar-section-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span>PLATFORM</span>
                <span style={{ fontSize: '9px', fontWeight: 600, opacity: 0.6 }}>SAAS ADMIN</span>
              </div>
            )}
            <NavLink
              to="/admin/restaurants"
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              title={isCollapsed ? 'Businesses & Branches' : undefined}
              onClick={handleItemClick}
              style={{ position: 'relative' }}
            >
              <span className="nav-item-icon"><ShieldCheck size={20} strokeWidth={1.9} /></span>
              <span className="nav-item-label" style={{ '--nav-idx': 1 }}>Businesses &amp; Branches</span>
              {pendingApprovalsCount > 0 && !isCollapsed && (
                <span
                  className="nav-badge"
                  style={{
                    background: '#f59e0b',
                    color: '#fff',
                    fontWeight: 700,
                    fontSize: '11px',
                    padding: '1px 6px',
                    borderRadius: '10px',
                    minWidth: '18px',
                    textAlign: 'center'
                  }}
                  title={`${pendingApprovalsCount} accounts awaiting approval`}
                >
                  {pendingApprovalsCount}
                </span>
              )}
              {pendingApprovalsCount > 0 && isCollapsed && (
                <span
                  style={{
                    position: 'absolute',
                    top: 4,
                    right: 6,
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: '#f59e0b'
                  }}
                  title={`${pendingApprovalsCount} accounts awaiting approval`}
                />
              )}
            </NavLink>
          </div>
        ) : (
          <>
            {/* Segmented [ Back-Office | Terminals ] Switcher for Admins/Managers */}
            {!isCollapsed && isAdmin && (!isSuperAdmin || restaurant) && filteredAdminNav.length > 0 && (
              <div
                ref={navScopeTabsRef}
                className="sidebar-scope-tabs"
                role="tablist"
                aria-label="Navigation mode"
              >
                <SlidingTabPill
                  containerRef={navScopeTabsRef}
                  activeKey={navScope}
                  className="sliding-tab-pill sliding-tab-pill--sidebar-scope"
                />
                <button
                  type="button"
                  role="tab"
                  data-tab-key="manage"
                  aria-selected={navScope === 'manage'}
                  className={`sidebar-scope-tab ${navScope === 'manage' ? 'is-active' : ''}`}
                  onClick={() => setNavScope('manage')}
                >
                  Back-Office
                </button>
                <button
                  type="button"
                  role="tab"
                  data-tab-key="service"
                  aria-selected={navScope === 'service'}
                  className={`sidebar-scope-tab ${navScope === 'service' ? 'is-active' : ''}`}
                  onClick={() => setNavScope('service')}
                >
                  Terminals
                </button>
              </div>
            )}

            {(navScope === 'service' || !isAdmin) && (
              <div className="sidebar-nav-group">

            {NAV.filter(n => {
              const hasRole = n.roles.includes('all') || n.roles.includes(role);
              if (!hasRole) return false;
              if (isAdmin && ['dashboard', 'reports', 'delivery_hub'].includes(n.key)) {
                return false;
              }
              if (n.key === 'dashboard' && role === 'cashier' && !restaurant?.allowCashierDashboard) {
                return false;
              }
              if (isSuperAdmin && !restaurant) return true;
              if (n.key === 'pos' && !hasMode('pos')) {
                return false;
              }
              if (isBillOnly && (n.key === 'tables' || n.key === 'kds' || n.key === 'delivery_hub')) {
                return false;
              }
              if (n.requiredMode) {
                if (n.key === 'kds') {
                  if (!hasMode('kds')) return false;
                  const km = restaurant?.kitchenConfig?.mode;
                  if (km === 'disabled' || km === 'printer_only') return false;
                  return true;
                }
                if (n.key === 'tables') {
                  return hasMode('table');
                }
                if (n.key === 'online_orders') {
                  return hasMode('online') || unreadOnlineCount > 0;
                }
                return hasMode(n.requiredMode);
              }
              return true;
            }).map((n, idx) => {
              const badgeCount = n.badgeType === 'onlineOrders'
                ? (unreadOnlineCount > 0 ? unreadOnlineCount : onlineOrders.filter(o => o.status === 'pending').length)
                : n.badgeType === 'activeOrders'
                  ? activeOrdersCount
                  : 0;

              return (
                <NavLink
                  key={n.key}
                  to={n.path}
                  className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                  title={isCollapsed ? t(n.label) : undefined}
                  onClick={handleItemClick}
                  style={{ position: 'relative' }}
                >
                  <span className="nav-item-icon"><n.icon size={20} strokeWidth={1.9} /></span>
                  <span className="nav-item-label" style={{ '--nav-idx': idx + 1 }}>{t(n.label)}</span>

                  {/* Badges for counts */}
                  {!isCollapsed && badgeCount > 0 && (
                    <span
                      className="nav-badge"
                      style={{
                        background: n.badgeType === 'activeOrders' ? '#3b82f6' : 'var(--color-red)',
                        color: '#fff',
                        fontWeight: 700,
                        fontSize: '11px',
                        padding: '2px 7px',
                        borderRadius: '6px',
                        minWidth: '20px'
                      }}
                    >
                      {badgeCount}
                    </span>
                  )}
                  {isCollapsed && badgeCount > 0 && (
                    <span style={{
                      position: 'absolute', top: 4, right: 6,
                      width: 8, height: 8, borderRadius: '50%',
                      background: n.badgeType === 'activeOrders' ? '#3b82f6' : 'var(--color-red)',
                    }} />
                  )}

                  {/* Delivery Hub pause indicator */}
                  {n.key === 'delivery_hub' && anyPlatformPaused && !isCollapsed && (
                    <span
                      className="nav-badge"
                      style={{
                        background: 'rgba(255, 149, 0, 0.18)',
                        color: '#ff9500',
                        border: '1px solid rgba(255, 149, 0, 0.35)',
                        fontSize: '9px',
                        fontWeight: 700,
                        letterSpacing: '0.04em',
                        padding: '1px 5px',
                        borderRadius: 'var(--radius-full)'
                      }}
                      title="Delivery channels paused"
                    >
                      PAUSED
                    </span>
                  )}
                  {n.key === 'delivery_hub' && anyPlatformPaused && isCollapsed && (
                    <span style={{
                      position: 'absolute', top: 4, right: 6,
                      width: 8, height: 8, borderRadius: '50%',
                      background: '#ff9500',
                    }} />
                  )}
                </NavLink>
              );
            })}
              </div>
            )}

        {/* Admin / Back-Office Section */}
        {isAdmin && (!isSuperAdmin || restaurant) && navScope === 'manage' && (
          <div className="sidebar-admin-section">
            <div className="sidebar-admin-items">
                {[
                  { key: 'dashboard', path: '/dashboard', icon: LayoutDashboard, label: 'dashboard' },
                  { key: 'reports', path: '/reports', icon: BarChart3, label: 'reports' },
                  ...(!isBillOnly && hasMode('delivery_hub') ? [{ key: 'delivery_hub', path: '/admin/delivery-hub', icon: Bike, label: 'deliveryHub' }] : []),
                ].map((item, idx) => (
                  <NavLink
                    key={item.key}
                    to={item.path}
                    className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                    title={isCollapsed ? t(item.label) : undefined}
                    onClick={handleItemClick}
                    style={{ position: 'relative' }}
                  >
                    <span className="nav-item-icon"><item.icon size={20} strokeWidth={1.9} /></span>
                    <span className="nav-item-label" style={{ '--nav-idx': idx + 1 }}>{t(item.label)}</span>
                    {item.key === 'delivery_hub' && anyPlatformPaused && !isCollapsed && (
                      <span style={{
                        fontSize: 9.5, fontWeight: 700, padding: '2px 5px', borderRadius: 4,
                        background: 'rgba(255, 149, 0, 0.16)', color: '#ff9500',
                      }}>
                        PAUSED
                      </span>
                    )}
                  </NavLink>
                ))}
                {filteredAdminNav.map((n, idx) => {
                  const isAccountNav = n.key === 'restaurants';
                  const NavIcon = (isAccountNav && isSuperAdmin) ? ShieldCheck : n.icon;
                  const navLabel = isAccountNav
                    ? (isSuperAdmin ? 'Businesses & Branches' : 'Outlets & Branches')
                    : (n.key === 'menu' && terms?.catalog ? terms.catalog : (n.key === 'staff' && isBillOnly ? 'Cashiers' : t(n.label)));

                  return (
                    <NavLink
                      key={n.key}
                      to={n.path}
                      className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                      title={isCollapsed ? navLabel : undefined}
                      onClick={handleItemClick}
                      style={{ position: 'relative' }}
                    >
                      <span className="nav-item-icon"><NavIcon size={20} strokeWidth={1.9} /></span>
                      <span className="nav-item-label" style={{ '--nav-idx': idx + 4 }}>{navLabel}</span>
                      {isAccountNav && isSuperAdmin && pendingApprovalsCount > 0 && !isCollapsed && (
                        <span
                          className="nav-badge"
                          style={{
                            background: '#f59e0b',
                            color: '#fff',
                            fontWeight: 700,
                            fontSize: '11px',
                            padding: '1px 6px',
                            borderRadius: '10px',
                            minWidth: '18px',
                            textAlign: 'center'
                          }}
                          title={`${pendingApprovalsCount} accounts awaiting approval`}
                        >
                          {pendingApprovalsCount}
                        </span>
                      )}
                      {isAccountNav && isSuperAdmin && pendingApprovalsCount > 0 && isCollapsed && (
                        <span
                          style={{
                            position: 'absolute',
                            top: 4,
                            right: 6,
                            width: 8,
                            height: 8,
                            borderRadius: '50%',
                            background: '#f59e0b'
                          }}
                          title={`${pendingApprovalsCount} accounts awaiting approval`}
                        />
                      )}
                    </NavLink>
                  );
                })}
            </div>
          </div>
        )}
          </>
        )}
      </nav>

      {/* Footer / Profile & Action Strip */}
      <div className="sidebar-footer">
        {hasUpdate && (
          <button
            type="button"
            className="btn btn-sm sidebar-update-btn"
            onClick={applyUpdate}
            title="A new version of DineOS is ready to install"
          >
            <RefreshCw size={13} className={isUpdating ? 'animate-spin' : ''} />
            {!isCollapsed && (isUpdating ? 'Updating...' : 'Update App')}
          </button>
        )}

        {/* Compact Single-Row User & Utility Strip when expanded */}
        {!isCollapsed ? (
          <div className="sidebar-user-card" style={{ padding: '7px 8px', gap: 8, marginBottom: 0, width: '100%' }}>
            <div className="sidebar-user-avatar" style={{ width: 28, height: 28, fontSize: 11 }}>
              {staffInitials}
            </div>
            <div className="sidebar-user-details" style={{ minWidth: 0, flex: 1 }}>
              <div className="sidebar-user-name" title={displayName} style={{ fontSize: 12.5 }}>
                {displayName}
              </div>
              <div className="sidebar-user-role" style={{ fontSize: 10.5 }}>
                <span className="sidebar-user-role-dot" />
                <span>{staffDoc?.role === 'super_admin' ? 'Super Admin' : (staffDoc?.role ?? 'Staff')}</span>
              </div>
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => setShowGuide(true)}
                title="Help & Guide"
                aria-label="Help & Guide"
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 8,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--color-bg-elevated)',
                  border: '1px solid var(--color-separator)',
                  color: 'var(--color-label-secondary)',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <BookOpen size={13} />
              </button>
              <ThemeToggle className="sidebar-theme-toggle" />
              <button
                type="button"
                className="sidebar-user-logout-btn"
                onClick={handleSignOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut size={13} />
              </button>
            </div>
          </div>
        ) : (
          <div className="sidebar-actions-wrap">
            <div className="sidebar-actions-collapsed">
              {isAdmin && (!isSuperAdmin || restaurant) && filteredAdminNav.length > 0 && (
                <button
                  type="button"
                  className="sidebar-collapsed-action-btn"
                  onClick={() => setNavScope(s => (s === 'service' ? 'manage' : 'service'))}
                  title={navScope === 'service' ? 'Switch to Manage' : 'Switch to Service'}
                  aria-label="Toggle Service or Manage menu"
                >
                  <Layers size={16} />
                </button>
              )}
              {!mobileOpen && (
                <button
                  type="button"
                  className="sidebar-collapsed-action-btn sidebar-collapse-btn"
                  onClick={() => setCollapsed(!collapsed)}
                  title="Expand sidebar"
                  aria-label="Expand sidebar"
                >
                  <ChevronRight size={17} />
                </button>
              )}
              <button
                type="button"
                className="sidebar-collapsed-action-btn sidebar-collapsed-logout-btn"
                onClick={handleSignOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {showGuide && <HelpGuide onClose={() => setShowGuide(false)} />}
    </aside>
  );
}
