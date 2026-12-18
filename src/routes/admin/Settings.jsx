import { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { useMenuStore } from '../../stores/menuStore';
import { doc, updateDoc, setDoc, getDoc, deleteField, collection, query, where, getDocs, limit, onSnapshot, writeBatch, serverTimestamp } from 'firebase/firestore';
import { db, functions } from '../../firebase';
import { httpsCallable } from 'firebase/functions';
import { CURRENCY_OPTIONS } from '../../utils/formatCurrency';
import { 
  Save, Copy, Check, Plus, Trash2, Edit2, Printer, X, Volume2, Bell, Bluetooth, Upload, 
  Sparkles, RefreshCw, Search, ArrowRight, Tv, ExternalLink,
  Download, ShieldCheck, Bot, Zap, Lock, Mail, MessageSquare, Send,
  Store, SlidersHorizontal, ChefHat, CreditCard, Receipt, Smartphone, HardDrive, LayoutDashboard, Activity, ChevronDown, Monitor, HelpCircle,
  Tag
} from 'lucide-react';
import { generateDiagnosticReport, runSystemDiagnostics, getRecentLogs } from '../../utils/logger';
import { playNotificationTone, TONE_PRESETS } from '../../utils/soundNotifications';
import { pairBluetoothPrinter, pairSerialPrinter, printReceiptSingle, printSingleKitchenTicket, detectPrinterPaperSize, getTerminalReceiptPrinterId, setTerminalReceiptPrinterId } from '../../utils/print';
import { getKitchenStations } from '../../utils/stations';
import { convertLogoForThermal } from '../../utils/thermalLogo';
import { downloadTallyXML } from '../../utils/tallyExport';
import { getStorageProtectionStatus, exportLocalStoreBackup, restoreLocalStoreBackup } from '../../utils/localPersistence';
import toast from 'react-hot-toast';
import ReceiptDesigner from '../../components/settings/ReceiptDesigner';
import KitchenSettings from '../../components/settings/KitchenSettings';
import TaxCalculatorHelper from '../../components/settings/TaxCalculatorHelper';
import AdminSecuritySettings from '../../components/settings/AdminSecuritySettings';
import OffersManagerSettings from '../../components/settings/OffersManagerSettings';
import { useUpdateStore } from '../../stores/updateStore';
import { useOfflineQueueStore } from '../../stores/offlineQueueStore';
import { useSandboxStore } from '../../stores/sandboxStore';
import { useOrderStore } from '../../stores/orderStore';
import { useTableStore } from '../../stores/tableStore';
import { useShiftStore } from '../../stores/shiftStore';
import { useExpenseStore } from '../../stores/expenseStore';
import { getTodayKey, formatCutoffHourLabel } from '../../utils/timezoneUtils';
import { saveLocalGroqApiKey } from '../../services/groqService';
import { TERMINAL_PROVIDERS, getTerminalAdapter } from '../../services/terminal';
import { sendWhatsAppTestMessage } from '../../services/whatsappService';
import ToggleSwitch from '../../components/shared/ToggleSwitch';
import { getEffectivePosTemplate, POS_TEMPLATES } from '../../utils/posTemplate';

const ADVANCED_FEATURE_KEYS = ['table', 'kds', 'reservations', 'posters', 'kiosk', 'delivery_hub', 'payroll', 'online'];

const MODES = [
  // 1. Core POS & Service Formats
  { key: 'pos',              label: 'Quick Counter Billing',   desc: 'Fast 1-tap cashier sales & receipts', tab: 'workflows', tabName: 'Workflows' },
  { key: 'table',            label: 'Table Management',       desc: 'Floor plan, visual tables & dining timers', tab: 'workflows', tabName: 'Workflows' },
  { key: 'token',            label: 'QSR Token Queue',        desc: 'Token issuance & live TV queue screen', tab: 'displays', tabName: 'Displays' },
  { key: 'barcode',          label: 'Barcode Scanner',        desc: 'USB & Bluetooth barcode gun scan-to-cart', tab: 'workflows', tabName: 'Workflows' },
  { key: 'offers',           label: 'Offers, BOGO & Deals',    desc: 'Auto Buy-1-Get-1, happy hours & coupons', tab: 'promotions', tabName: 'Offers & Deals' },

  // 2. Kitchen & Fulfillment
  { key: 'kds',              label: 'Kitchen Display & KOT',   desc: 'Paperless KDS & thermal kitchen tickets', tab: 'kitchen', tabName: 'Kitchen' },

  // 3. Sales Channels & Ordering
  { key: 'online',           label: 'Online Storefront',       desc: 'Direct commission-free web ordering', tab: 'online-del', tabName: 'Online Store' },
  { key: 'delivery_hub',     label: 'Delivery Hub',            desc: 'Driver dispatch & aggregator sync', tab: 'online-del', tabName: 'Online Store' },
  { key: 'reservations',     label: 'Table Reservations',      desc: 'Guest table bookings & waitlist queue', tab: 'workflows', tabName: 'Workflows' },

  // 4. Digital Displays & Front of House
  { key: 'posters',          label: 'TV Signage & Posters',   desc: 'Promo menu boards & video slideshows', tab: 'displays', tabName: 'Displays' },
  { key: 'kiosk',            label: 'Self-Service Touch Kiosk', desc: 'Customer touch ordering, UPI QR & token tickets', tab: 'displays', tabName: 'Displays' },

  // 5. Trust, Privacy & Tax Shield
  { key: 'customer_privacy', label: 'Phone Privacy Shield',   desc: 'Mask guest phone numbers from staff', tab: 'security', tabName: 'Security' },
  { key: 'audit_shield',     label: 'Void Audit Reasons',     desc: 'Mandatory reason logs for cancellations', tab: 'workflows', tabName: 'Workflows' },
  { key: 'data_vault',       label: '1-Click Data Dump',      desc: 'Export full database to JSON/CSV', isAction: 'vault' },
  { key: 'tax_reconcile',    label: 'Tally & Tax Export',      desc: 'TallyPrime XML sync & tax reports', tab: 'tax-pay', tabName: 'Taxes & Cash', isAction: 'tally' },

  // 6. Back Office, People & Retention
  { key: 'inventory',        label: 'Stock & Ingredients',    desc: 'Recipe margins, low-stock alerts & POs', tab: 'workflows', tabName: 'Features & POS' },
  { key: 'payroll',          label: 'Staff Payroll & Tips',   desc: 'Hourly wages, shifts & tip distributions', tab: 'workflows', tabName: 'Workflows' },
  { key: 'till_shift',       label: 'Cash Drawer & Till',     desc: 'Opening float, cash drops & Z-Reports', tab: 'tax-pay', tabName: 'Taxes & Cash' },
  { key: 'customers',        label: 'Customer Directory',     desc: 'Guest CRM, visit history & VIP tags', tab: 'notifications', tabName: 'Alerts & Reports' },
  { key: 'retention_crm',    label: 'WhatsApp Receipts',      desc: 'Paperless WhatsApp e-bills & reviews', tab: 'notifications', tabName: 'Alerts & Reports' },
];

const MODULE_PILLARS = [
  { id: 'core',       title: 'Core Operations & Formats', badge: 'Core POS', keys: ['pos', 'table', 'token', 'barcode', 'offers'] },
  { id: 'kitchen',    title: 'Kitchen & Fulfillment',    badge: 'Kitchen',  keys: ['kds'] },
  { id: 'channels',   title: 'Sales Channels',            badge: 'Ordering', keys: ['online', 'delivery_hub', 'reservations'] },
  { id: 'displays',   title: 'Digital Displays & TV',     badge: 'Displays', keys: ['posters'] },
  { id: 'privacy',    title: 'Privacy & Tax Shield',      badge: 'Security', keys: ['customer_privacy', 'audit_shield', 'data_vault', 'tax_reconcile'] },
  { id: 'backoffice', title: 'Back Office & Operations',  badge: 'Admin',    keys: ['inventory', 'payroll', 'till_shift', 'customers', 'retention_crm'] }
];

const MODULE_PRESETS = [
  {
    id: 'bill_only',
    name: 'Express Counter',
    desc: 'Quick cashier billing & receipt printing',
    modes: ['pos', 'till_shift']
  },
  {
    id: 'qsr',
    name: 'Fast Food (QSR)',
    desc: 'Tokens, kitchen KDS, quick pay & online store',
    modes: ['pos', 'token', 'kds', 'online', 'posters', 'till_shift', 'retention_crm']
  },
  {
    id: 'dine_in',
    name: 'Dine-In Restaurant',
    desc: 'Tables, floor maps, waiter ordering & KDS',
    modes: ['pos', 'table', 'kds', 'reservations', 'inventory', 'customers', 'payroll', 'till_shift', 'customer_privacy', 'audit_shield', 'tax_reconcile']
  },
  {
    id: 'cafe',
    name: 'Cafe & Bakery',
    desc: 'Counter sales, barcode scanner & customer loyalty',
    modes: ['pos', 'token', 'barcode', 'posters', 'inventory', 'customers', 'till_shift', 'retention_crm']
  },
  {
    id: 'retail',
    name: 'Retail & Mart',
    desc: 'Barcode checkout, inventory & cash drawer',
    modes: ['pos', 'barcode', 'inventory', 'customers', 'till_shift', 'customer_privacy']
  },
  {
    id: 'service',
    name: 'Salon & Spa',
    desc: 'Staff commission, customer records & appointments',
    modes: ['pos', 'customers', 'payroll', 'till_shift']
  },
  {
    id: 'cloud',
    name: 'Cloud Kitchen',
    desc: 'Aggregator delivery hub & kitchen display stations',
    modes: ['online', 'delivery_hub', 'kds', 'inventory', 'data_vault', 'tax_reconcile']
  }
];

const TAX_TYPES = [
  { key: 'none',  label: 'No Tax' },
  { key: 'gst',   label: 'GST (India — CGST + SGST)' },
  { key: 'vat',   label: 'VAT (UK, EU, Middle East)' },
  { key: 'flat',  label: 'Flat Rate %' },
];

const TABS = [
  { id: 'general',       label: 'General',           shortLabel: 'General',          icon: Store, keywords: ['name', 'logo', 'id', 'address', 'phone', 'currency', 'tax id', 'gstin', 'fssai', 'version', 'update', 'vault', 'backup'] },
  { id: 'security',      label: 'Security',          shortLabel: 'Security',         icon: ShieldCheck, keywords: ['password', 'security', 'admin', 'pin', 'reset', 'credentials', 'email', 'login', 'account', 'privacy', 'masking'] },
  { id: 'workflows',     label: 'Features & POS',    shortLabel: 'Features & POS',   icon: SlidersHorizontal, keywords: ['flow', 'preset', 'bill only', 'express', 'qsr', 'dine in', 'tab', 'auto lock', 'pin', 'phone', 'prefix', 'order number', 'token', 'voice', 'rounding', 'split', 'tip', 'quick pay', 'speed dial', 'barcode', 'audit', 'void', 'modes', 'features', 'kds', 'online', 'delivery', 'reservations', 'inventory', 'payroll', 'customers', 'shift'] },
  { id: 'kitchen',       label: 'Kitchen & Printers', shortLabel: 'Kitchen',         icon: ChefHat, keywords: ['kitchen', 'kds', 'kot', 'station', 'stations', 'grill', 'fryer', 'bar', 'bakery', 'paper', 'buzzer', 'chime', 'printer', 'hardware', 'bluetooth', 'network', 'ip', 'serial', 'cash drawer', 'scanner', 'escpos'] },
  { id: 'tax-pay',       label: 'Payments & Tax',    shortLabel: 'Payments & Tax',   icon: CreditCard, keywords: ['payment machine', 'card machine', 'edc', 'terminal', 'pos machine', 'swipe machine', 'paytm', 'pinelabs', 'razorpay', 'stripe', 'tax', 'gst', 'vat', 'service charge', 'gratuity', 'calculator', 'cash', 'till', 'shift', 'drawer', 'upi', 'tally'] },
  { id: 'receipts',      label: 'Receipt Layout',    shortLabel: 'Receipts',         icon: Receipt, keywords: ['receipt', 'thermal', 'print', 'logo', 'footer', 'header', 'designer', 'preview', 'paper'] },
  { id: 'promotions',    label: 'Offers & Deals',    shortLabel: 'Offers & Deals',   icon: Tag, keywords: ['offer', 'promo', 'bogo', 'coupon', 'happy hour', 'deal', 'discount', 'voucher'] },
  { id: 'displays',      label: 'TV & Kiosk',        shortLabel: 'Displays',         icon: Tv, keywords: ['display', 'tv', 'token queue', 'posters', 'slideshow', 'signage', 'screen', 'url', 'kiosk', 'self service', 'touch screen'] },
  { id: 'online-del',    label: 'Online & Delivery', shortLabel: 'Online Store',     icon: Smartphone, keywords: ['online', 'delivery', 'pickup', 'slug', 'uber', 'swiggy', 'zomato', 'deliveroo', 'aggregators'] },
  { id: 'notifications', label: 'Alerts & Reports',  shortLabel: 'Alerts',           icon: Bell, keywords: ['notification', 'alert', 'sound', 'tone', 'email', 'closing report', 'z report', 'whatsapp'] },
];

export default function Settings() {
  const { restaurant, staffDoc } = useAuthStore();
  const sandboxEnabled = useSandboxStore(s => s.enabled);
  const sandboxOrdersByRest = useSandboxStore(s => s.ordersByRestaurant);
  const sandboxCount = (sandboxOrdersByRest[restaurant?.id] || []).length;
  const isSuperAdmin = staffDoc?.role === 'super_admin';
  const isOwnerOrAdmin = ['admin', 'owner', 'super_admin'].includes(staffDoc?.role || '');
  const [showFreshStartModal, setShowFreshStartModal] = useState(false);
  const [freshStartConfirmText, setFreshStartConfirmText] = useState('');
  const [freshStartClearExpenses, setFreshStartClearExpenses] = useState(true);
  const [freshStartBusy, setFreshStartBusy] = useState(false);
  const effectiveType = restaurant?.businessType || restaurant?.accountType || 'restaurant';
  const isBillOnlyPlan = effectiveType === 'bill_only';
  const isLockedPlan = isBillOnlyPlan && !isSuperAdmin;
  const [hasRestoredDraft, setHasRestoredDraft] = useState(false);

  // Initialize settings synchronously from draft, authStore restaurant, or cached settings
  const [settings, setSettings] = useState(() => {
    if (typeof localStorage !== 'undefined' && restaurant?.id) {
      try {
        const draftStr = localStorage.getItem(`dineos_settings_draft_${restaurant.id}`);
        if (draftStr) {
          const draft = JSON.parse(draftStr);
          // If the plan tier changed remotely (e.g. upgraded from bill_only to restaurant or vice-versa),
          // discard the stale draft so old modes don't overwrite the new plan!
          const draftType = draft?.businessType || draft?.accountType;
          if (draftType === effectiveType) {
            return draft;
          }
          localStorage.removeItem(`dineos_settings_draft_${restaurant.id}`);
        }
      } catch {}
    }
    if (restaurant && Object.keys(restaurant).length > 2) {
      return { ...restaurant };
    }
    if (typeof localStorage !== 'undefined' && restaurant?.id) {
      try {
        const cached = localStorage.getItem(`dineos_cached_settings_${restaurant.id}`);
        if (cached) return JSON.parse(cached);
      } catch {}
    }
    return null;
  });

  const initialSettingsRef = useRef(
    restaurant && Object.keys(restaurant).length > 2 ? JSON.stringify(restaurant) : null
  );

  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedSlideshowId, setCopiedSlideshowId] = useState(null);
  const [slideshowList, setSlideshowList] = useState([]);

  // Remember active settings tab across sessions, prioritizing query param
  const normalizeTab = (t) => (t === 'features' ? 'workflows' : t === 'hardware' ? 'kitchen' : t);
  const [activeTab, setActiveTabState] = useState(() => {
    if (typeof window !== 'undefined') {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const queryTab = urlParams.get('tab');
        if (queryTab) return normalizeTab(queryTab);
      } catch {}
    }
    if (typeof localStorage === 'undefined') return 'general';
    try {
      const saved = localStorage.getItem('dineos_settings_tab') || 'general';
      return normalizeTab(saved);
    } catch {
      return 'general';
    }
  });

  // Watch for direct URL changes with ?tab=
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const queryTab = urlParams.get('tab');
      if (queryTab && normalizeTab(queryTab) !== activeTab) {
        setActiveTabState(normalizeTab(queryTab));
      }
    } catch {}
  }, [activeTab]);

  const setActiveTab = (tabId) => {
    const normalized = normalizeTab(tabId);
    setActiveTabState(normalized);
    try {
      localStorage.setItem('dineos_settings_tab', normalized);
    } catch {}
  };

  const [searchQuery, setSearchQuery] = useState('');
  // Collapsible accordion state for Setup & Features tab (mobile starts collapsed; desktop opens layout + core)
  const [openWorkflowSections, setOpenWorkflowSections] = useState(() => {
    const isDesktop = typeof window !== 'undefined' && window.innerWidth > 768;
    return isDesktop ? { layout: true, core: true } : {};
  });

  const isWorkflowSectionOpen = (id, matchTerms = []) => {
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      if (matchTerms.some(t => String(t).toLowerCase().includes(q))) return true;
    }
    return Boolean(openWorkflowSections[id]);
  };

  const toggleWorkflowSection = (id) => {
    setOpenWorkflowSections(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const allWorkflowSectionIds = ['layout', 'core', 'kitchen', 'channels', 'displays', 'privacy', 'backoffice', 'pos-behavior', 'offline-vault'];
  const anyWorkflowSectionOpen = allWorkflowSectionIds.some(id => Boolean(openWorkflowSections[id]));
  const toggleAllWorkflowSections = () => {
    if (anyWorkflowSectionOpen) {
      setOpenWorkflowSections({});
    } else {
      const next = {};
      allWorkflowSectionIds.forEach(id => { next[id] = true; });
      setOpenWorkflowSections(next);
    }
  };
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [storageStatus, setStorageStatus] = useState(null);
  const { hasUpdate, isUpdating, applyUpdate, checkForUpdates } = useUpdateStore();

  // Diagnostics & System Health state (collapsed under Advanced Support)
  const [showDiagnosticsDrawer, setShowDiagnosticsDrawer] = useState(false);
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagResults, setDiagResults] = useState(null);
  const [showDiagLogs, setShowDiagLogs] = useState(false);
  const [recentLogs, setRecentLogs] = useState([]);

  const handleRunDiagnostics = async () => {
    setDiagRunning(true);
    try {
      const results = await runSystemDiagnostics();
      setDiagResults(results);
      const logs = getRecentLogs();
      setRecentLogs(logs);
      toast.success('System diagnostics complete!');
    } catch {
      toast.error('Diagnostics failed');
    } finally {
      setDiagRunning(false);
    }
  };

  const handleCopyDiagnosticReport = () => {
    try {
      const report = generateDiagnosticReport();
      navigator.clipboard.writeText(report);
      toast.success('Diagnostic report copied to clipboard!');
    } catch (err) {
      toast.error('Failed to copy report: ' + err.message);
    }
  };

  const handleDownloadDiagnosticReport = () => {
    try {
      const report = generateDiagnosticReport();
      const blob = new Blob([report], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dineos_diagnostics_${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Diagnostic report downloaded');
    } catch {
      toast.error('Download failed');
    }
  };

  // Query device storage protection and usage footprint
  useEffect(() => {
    getStorageProtectionStatus().then(status => setStorageStatus(status)).catch(() => {});
  }, []);

  // Detect if an unsaved draft was restored on mount
  useEffect(() => {
    if (typeof localStorage !== 'undefined' && restaurant?.id) {
      const draft = localStorage.getItem(`dineos_settings_draft_${restaurant.id}`);
      if (draft && initialSettingsRef.current && draft !== initialSettingsRef.current) {
        setHasRestoredDraft(true);
      }
    }
  }, [restaurant?.id]);

  // Auto-persist draft changes so staff/admin edits are never lost
  useEffect(() => {
    if (!settings || !restaurant?.id) return;
    if (initialSettingsRef.current && JSON.stringify(settings) !== initialSettingsRef.current) {
      try {
        localStorage.setItem(`dineos_settings_draft_${restaurant.id}`, JSON.stringify(settings));
      } catch {}
    }
  }, [settings, restaurant?.id]);

  const hasUnsavedChanges = useMemo(() => {
    if (!settings || !initialSettingsRef.current) return false;
    return JSON.stringify(settings) !== initialSettingsRef.current;
  }, [settings]);

  const handleDiscard = () => {
    if (initialSettingsRef.current) {
      setSettings(JSON.parse(initialSettingsRef.current));
      setHasRestoredDraft(false);
      try {
        localStorage.removeItem(`dineos_settings_draft_${restaurant?.id}`);
      } catch {}
      toast('Unsaved changes discarded');
    }
  };

  const filteredTabs = useMemo(() => {
    let list = TABS;
    const activeModes = settings.modes ?? [];
    const isDisplaysDisabled = !activeModes.includes('posters') && !activeModes.includes('token') && !activeModes.includes('kiosk');
    const isOnlineDisabled = !activeModes.includes('online') && !activeModes.includes('delivery_hub');

    if (!searchQuery.trim()) {
      if (isDisplaysDisabled) {
        list = list.filter(t => t.id !== 'displays');
      }
      if (isOnlineDisabled) {
        list = list.filter(t => t.id !== 'online-del');
      }
    }

    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return TABS.filter(t => 
      t.label.toLowerCase().includes(q) ||
      t.keywords?.some(k => k.includes(q))
    );
  }, [searchQuery, settings.businessType, settings.modes, settings.kitchenConfig?.mode]);

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingLogo(true);
    const toastId = toast.loading('Converting logo for thermal POS billing...');
    try {
      const res = await convertLogoForThermal(file, {
        maxWidth: 384,
        maxHeight: 130,
        algorithm: 'dither'
      });
      setSettings(s => ({
        ...s,
        logo: res.originalUrl || res.thermalDataUrl,
        onlineLogo: res.originalUrl || res.thermalDataUrl,
        receiptConfig: {
          ...(s.receiptConfig || {}),
          logoUrl: res.originalUrl || res.thermalDataUrl,
          thermalLogo: res.thermalDataUrl,
          escPosLogo: res.escPosBase64,
          thermalSettings: { algorithm: 'dither', threshold: 128, invert: false }
        }
      }));
      toast.success('Logo uploaded & converted for thermal billing!', { id: toastId });
    } catch (err) {
      console.error('[Logo Upload Error]', err);
      toast.error('Failed to process logo: ' + err.message, { id: toastId });
    } finally {
      setUploadingLogo(false);
      e.target.value = '';
    }
  };

  const { categories, subscribeMenu } = useMenuStore();

  useEffect(() => {
    if (!restaurant?.id) return;
    const unsub = subscribeMenu(restaurant.id);
    return () => unsub();
  }, [restaurant?.id, subscribeMenu]);

  const handleExportDataVault = async () => {
    if (!restaurant?.id) return;
    const toastId = toast.loading('Compiling complete Restaurant Data Vault (JSON)...');
    try {
      // 1. Menu Items
      const menuSnap = await getDocs(collection(db, 'restaurants', restaurant.id, 'menu'));
      const menu = menuSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      // 2. Categories
      const catSnap = await getDocs(collection(db, 'restaurants', restaurant.id, 'categories'));
      const cats = catSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      // 3. Customers
      const custSnap = await getDocs(collection(db, 'restaurants', restaurant.id, 'customers'));
      const custs = custSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      // 4. Orders (limit 500)
      const ordersSnap = await getDocs(query(collection(db, 'restaurants', restaurant.id, 'orders'), limit(500)));
      const orders = ordersSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      const vault = {
        exportedAt: new Date().toISOString(),
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        gstin: restaurant.gstin || '',
        currency: restaurant.currency || 'INR',
        settings: settings,
        menuCategories: cats,
        menuItems: menu,
        customers: custs,
        recentOrders: orders,
        system: 'DineOS Sovereign Data Vault v1.0',
        privacyNote: 'Exported directly from your browser. Zero third-party telemetry, resale, or aggregator sharing.'
      };

      const blob = new Blob([JSON.stringify(vault, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dineos_vault_${(restaurant.name || 'restaurant').toLowerCase().replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success('Complete Data Vault downloaded! Zero lock-in.', { id: toastId });
    } catch (err) {
      console.error('Data vault export error:', err);
      toast.error('Failed to export vault: ' + err.message, { id: toastId });
    }
  };

  const handleExportTally = async () => {
    if (!restaurant?.id) return;
    const toastId = toast.loading('Generating Tally XML from billed sales...');
    try {
      const q = query(
        collection(db, 'restaurants', restaurant.id, 'orders'),
        where('status', 'in', ['billed', 'completed']),
        limit(500)
      );
      const snap = await getDocs(q);
      const orders = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      if (!orders.length) {
        toast('No billed orders found to export', { id: toastId });
        return;
      }
      const fname = `tally_sales_${(restaurant.name || 'restaurant').toLowerCase().replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.xml`;
      downloadTallyXML(orders, restaurant, fname);
      toast.success(`Exported ${orders.length} settled orders to TallyPrime XML!`, { id: toastId });
    } catch (err) {
      console.error('Tally export error:', err);
      toast.error('Failed to export Tally XML: ' + err.message, { id: toastId });
    }
  };

  const [showPrinterForm, setShowPrinterForm] = useState(false);
  const [activePrinterIndex, setActivePrinterIndex] = useState(-1);
  const [terminalReceiptPrinterId, setTerminalReceiptPrinterState] = useState(() => getTerminalReceiptPrinterId());
  const [printerForm, setPrinterForm] = useState({
    id: '',
    name: '',
    type: 'receipt', // receipt, kitchen
    mode: 'browser', // browser, bluetooth, serial, network
    paperSize: '80mm', // 80mm (3-inch) or 58mm (2-inch)
    ipAddress: '',
    baudRate: 9600,
    drawerKick: false,
    soundAlerts: false,
    categories: [],
    stations: []
  });

  const handleAddPrinter = () => {
    setPrinterForm({
      id: crypto.randomUUID(),
      name: '',
      type: 'receipt',
      mode: 'browser',
      paperSize: '80mm',
      ipAddress: '',
      baudRate: 9600,
      drawerKick: false,
      soundAlerts: false,
      categories: [],
      stations: []
    });
    setActivePrinterIndex(-1);
    setShowPrinterForm(true);
  };

  const handleEditPrinter = (idx, printer) => {
    setPrinterForm({
      id: printer.id || crypto.randomUUID(),
      name: printer.name || '',
      type: printer.type || 'receipt',
      mode: printer.mode || 'browser',
      paperSize: printer.paperSize || '80mm',
      ipAddress: printer.ipAddress || '',
      baudRate: Number(printer.baudRate) || 9600,
      drawerKick: printer.drawerKick || false,
      soundAlerts: printer.soundAlerts || false,
      categories: printer.categories || [],
      stations: printer.stations || []
    });
    setActivePrinterIndex(idx);
    setShowPrinterForm(true);
  };

  const handleDeletePrinter = (idx) => {
    if (!confirm('Are you sure you want to remove this printer?')) return;
    const printers = [...(settings.peripheralConfig?.printers ?? [])];
    printers.splice(idx, 1);
    updateField('peripheralConfig.printers', printers);
    toast.success('Printer removed');
  };

  const handleSavePrinter = () => {
    if (!printerForm.name.trim()) {
      toast.error('Printer name is required');
      return;
    }
    if (printerForm.mode === 'network' && !printerForm.ipAddress.trim()) {
      toast.error('Printer IP address is required for network mode');
      return;
    }
    const printers = [...(settings.peripheralConfig?.printers ?? [])];
    if (activePrinterIndex >= 0) {
      printers[activePrinterIndex] = printerForm;
    } else {
      printers.push(printerForm);
    }
    updateField('peripheralConfig.printers', printers);
    setShowPrinterForm(false);
    toast.success(activePrinterIndex >= 0 ? 'Printer updated' : 'Printer added');
  };

  const handleToggleCategory = (catId) => {
    const updatedCats = printerForm.categories.includes(catId)
      ? printerForm.categories.filter(id => id !== catId)
      : [...printerForm.categories, catId];
    setPrinterForm({ ...printerForm, categories: updatedCats });
  };

  const handleToggleStation = (stationName) => {
    const current = printerForm.stations || [];
    const updatedStations = current.includes(stationName)
      ? current.filter(s => s !== stationName)
      : [...current, stationName];
    setPrinterForm({ ...printerForm, stations: updatedStations });
  };


  useEffect(() => {
    if (copiedToken) {
      const timer = setTimeout(() => setCopiedToken(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [copiedToken]);

  const copyTokenDisplayLink = () => {
    navigator.clipboard.writeText(`${window.location.origin}/display/tokens/${restaurant?.id}`);
    setCopiedToken(true);
    toast.success('TV display URL copied!');
  };

  const [copiedKiosk, setCopiedKiosk] = useState(false);
  const copyKioskLink = () => {
    navigator.clipboard.writeText(`${window.location.origin}/kiosk/${restaurant?.id}`);
    setCopiedKiosk(true);
    toast.success('Self-Service Kiosk URL copied!');
  };

  useEffect(() => {
    if (copiedKiosk) {
      const timer = setTimeout(() => setCopiedKiosk(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [copiedKiosk]);

  const copySlideshowLink = (slideshowId) => {
    navigator.clipboard.writeText(`${window.location.origin}/display/slides/${restaurant?.id}/${slideshowId}`);
    setCopiedSlideshowId(slideshowId);
    toast.success('TV Slideshow URL copied!');
  };

  useEffect(() => {
    if (copiedSlideshowId) {
      const timer = setTimeout(() => setCopiedSlideshowId(null), 2000);
      return () => clearTimeout(timer);
    }
  }, [copiedSlideshowId]);

  useEffect(() => {
    if (!restaurant?.id) return;
    const q = collection(db, 'restaurants', restaurant.id, 'slideshows');
    getDocs(q).then(snap => {
      setSlideshowList(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }).catch(err => {
      console.error("Error fetching slideshows in Settings:", err);
    });
  }, [restaurant?.id]);

  useEffect(() => {
    if (!restaurant?.id) return;
    const unsub = onSnapshot(doc(db, 'restaurants', restaurant.id), (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        initialSettingsRef.current = JSON.stringify(data);
        const updatedRestaurant = { id: snap.id, ...data };
        useAuthStore.setState({ restaurant: updatedRestaurant });
        try {
          localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(data));
        } catch {}

        const draftStr = typeof localStorage !== 'undefined' && localStorage.getItem(`dineos_settings_draft_${restaurant.id}`);
        let hasValidDraft = false;
        if (draftStr) {
          try {
            const draft = JSON.parse(draftStr);
            const remoteType = data?.businessType || data?.accountType || 'restaurant';
            const draftType = draft?.businessType || draft?.accountType || 'restaurant';
            if (remoteType === draftType) {
              hasValidDraft = true;
            } else {
              localStorage.removeItem(`dineos_settings_draft_${restaurant.id}`);
            }
          } catch {}
        }

        if (!hasValidDraft) {
          setSettings(prev => {
            if (!prev) return { ...data };
            return { ...data };
          });
          // Merge secure delivery settings from protected subcollection
          getDocs(collection(db, 'restaurants', restaurant.id, 'deliverySettings'))
            .then(snap => {
              if (!snap.empty) {
                const secureIntegrations = {};
                snap.forEach(d => { secureIntegrations[d.id] = d.data(); });
                setSettings(prev => prev ? ({
                  ...prev,
                  deliveryIntegrations: {
                    ...(prev.deliveryIntegrations || {}),
                    ...secureIntegrations
                  }
                }) : prev);
              }
            })
            .catch(() => {});

          // Merge private credentials from admin-only secrets subcollection
          getDoc(doc(db, 'restaurants', restaurant.id, 'secrets', 'credentials'))
            .then(snap => {
              if (snap.exists()) {
                const sec = snap.data();
                setSettings(prev => {
                  if (!prev) return prev;
                  const next = { ...prev };
                  if (sec.reportGmailAppPassword) {
                    next.reportGmailAppPassword = sec.reportGmailAppPassword;
                  }
                  if (sec.terminalApiKey) {
                    next.terminalConfig = {
                      ...(next.terminalConfig || {}),
                      apiKey: sec.terminalApiKey
                    };
                  }
                  return next;
                });
              }
            })
            .catch(() => {});
        }
      }
    });
    return () => unsub();
  }, [restaurant?.id]);

  const save = async () => {
    setSaving(true);
    try {
      const settingsToSave = { ...settings };

      // Isolate sensitive delivery credentials into the protected deliverySettings subcollection
      if (settingsToSave.deliveryIntegrations) {
        const publicIntegrations = {};
        for (const [pId, pConfig] of Object.entries(settingsToSave.deliveryIntegrations)) {
          if (pConfig && typeof pConfig === 'object') {
            const { enabled, ...secretFields } = pConfig;
            publicIntegrations[pId] = { enabled: Boolean(enabled) };
            if (Object.keys(secretFields).length > 0) {
              await setDoc(doc(db, 'restaurants', restaurant.id, 'deliverySettings', pId), {
                ...secretFields,
                platformId: pId,
                enabled: Boolean(enabled),
                updatedAt: new Date().toISOString()
              }, { merge: true }).catch(err => console.warn('Could not save secure deliverySettings:', err));
            }
          }
        }
        settingsToSave.deliveryIntegrations = publicIntegrations;
      }

      // Isolate sensitive credentials (Gmail app password, Terminal API key) into protected secrets subcollection
      const preservedGmailPass = settingsToSave.reportGmailAppPassword || '';
      const preservedTerminalApiKey = settingsToSave.terminalConfig?.apiKey || '';
      const secretCredentials = {};
      if (preservedGmailPass) {
        secretCredentials.reportGmailAppPassword = preservedGmailPass;
      }
      if (preservedTerminalApiKey) {
        secretCredentials.terminalApiKey = preservedTerminalApiKey;
      }

      if (Object.keys(secretCredentials).length > 0) {
        await setDoc(doc(db, 'restaurants', restaurant.id, 'secrets', 'credentials'), {
          ...secretCredentials,
          updatedAt: new Date().toISOString()
        }, { merge: true }).catch(err => console.warn('Could not save secure credentials:', err));
      }

      // Scrub credentials from public restaurant document (deleteField removes any previously stored secrets)
      settingsToSave.reportGmailAppPassword = deleteField();
      if (settingsToSave.terminalConfig) {
        const cleanTerminalConfig = { ...settingsToSave.terminalConfig };
        delete cleanTerminalConfig.apiKey;
        settingsToSave.terminalConfig = cleanTerminalConfig;
      }
      
      // Validate and check slug conflict
      if (settings.slug && settings.slug.trim()) {
        const cleanSlug = settings.slug.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (cleanSlug !== settings.slug) {
          toast.error('Slug can only contain letters, numbers, hyphens, and underscores.');
          setSaving(false);
          return;
        }

        const q = query(collection(db, 'restaurants'), where('slug', '==', cleanSlug));
        const snap = await getDocs(q);
        const conflict = snap.docs.some(docSnap => docSnap.id !== restaurant.id);
        if (conflict) {
          toast.error('This custom URL slug is already taken by another restaurant.');
          setSaving(false);
          return;
        }
        settingsToSave.slug = cleanSlug;
      }

      // Validate and check customId conflict
      if (settings.customId && settings.customId.trim()) {
        const cleanCustomId = settings.customId.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (cleanCustomId !== settings.customId) {
          toast.error('Custom Restaurant ID can only contain letters, numbers, hyphens, and underscores.');
          setSaving(false);
          return;
        }

        const q = query(collection(db, 'restaurants'), where('customId', '==', cleanCustomId));
        const snap = await getDocs(q);
        const conflict = snap.docs.some(docSnap => docSnap.id !== restaurant.id);
        if (conflict) {
          toast.error('This Custom Restaurant ID is already taken by another restaurant.');
          setSaving(false);
          return;
        }
        settingsToSave.customId = cleanCustomId;
      } else {
        settingsToSave.customId = '';
      }

      // Enforce tier limits: The account plan is governed by the Super-Admin-assigned tier
      let assignedPlan = restaurant?.accountType || restaurant?.businessType || 'restaurant';
      try {
        const freshSnap = await getDoc(doc(db, 'restaurants', restaurant.id));
        if (freshSnap.exists()) {
          const remoteData = freshSnap.data();
          assignedPlan = remoteData?.accountType || remoteData?.businessType || assignedPlan;
        }
      } catch (tierFetchErr) {
        console.warn('[Settings save] Live tier check warning:', tierFetchErr);
      }
      if (!isSuperAdmin) {
        if (assignedPlan === 'bill_only') {
          // Strictly lock to Just Billing
          settingsToSave.businessType = 'bill_only';
          settingsToSave.accountType = 'bill_only';
          const rawModes = Array.isArray(settingsToSave.modes) ? settingsToSave.modes : [];
          settingsToSave.modes = rawModes.filter(k => !ADVANCED_FEATURE_KEYS.includes(k));
          if (!settingsToSave.modes.includes('pos')) {
            settingsToSave.modes.unshift('pos');
          }
          if (!settingsToSave.kitchenConfig) {
            settingsToSave.kitchenConfig = {};
          }
          settingsToSave.kitchenConfig.mode = 'disabled';
        } else {
          // Store is on an Advanced Plan (configured by Super Admin):
          // Guarantee it remains on Advanced mode and NEVER drops to bill_only!
          settingsToSave.businessType = 'restaurant';
          settingsToSave.accountType = 'restaurant';

          // Preserve whatever modes the user explicitly configured
          const rawModes = Array.isArray(settingsToSave.modes) ? settingsToSave.modes : [];
          settingsToSave.modes = rawModes;

          // Sync kitchenConfig.mode if KDS was toggled off
          if (!settingsToSave.modes.includes('kds')) {
            settingsToSave.kitchenConfig = { ...(settingsToSave.kitchenConfig || {}), mode: 'disabled' };
          } else if (settingsToSave.kitchenConfig?.mode === 'disabled') {
            settingsToSave.kitchenConfig = { ...(settingsToSave.kitchenConfig || {}), mode: 'both' };
          }

          // Sync legacy features flags with modes state so legacy checks stay consistent
          settingsToSave.features = {
            ...(settingsToSave.features || {}),
            table: settingsToSave.modes.includes('table'),
            enableTableMap: settingsToSave.modes.includes('table'),
            enableKds: settingsToSave.modes.includes('kds')
          };
        }
      } else {
        // Super Admin saving settings can freely set or toggle formats
        const targetType = settingsToSave.businessType || 'restaurant';
        settingsToSave.businessType = targetType;
        settingsToSave.accountType = targetType;

        if (settingsToSave.modes) {
          if (!settingsToSave.modes.includes('kds')) {
            settingsToSave.kitchenConfig = { ...(settingsToSave.kitchenConfig || {}), mode: 'disabled' };
          } else if (settingsToSave.kitchenConfig?.mode === 'disabled') {
            settingsToSave.kitchenConfig = { ...(settingsToSave.kitchenConfig || {}), mode: 'both' };
          }
          settingsToSave.features = {
            ...(settingsToSave.features || {}),
            table: settingsToSave.modes.includes('table'),
            enableTableMap: settingsToSave.modes.includes('table'),
            enableKds: settingsToSave.modes.includes('kds')
          };
        }
      }

      if (settingsToSave.whatsapp) {
        if (settingsToSave.whatsapp.phoneNumberId && settingsToSave.whatsapp.accessToken && settingsToSave.whatsapp.enabled === undefined) {
          settingsToSave.whatsapp.enabled = true;
        }
        settingsToSave.settings = {
          ...(settingsToSave.settings || {}),
          whatsapp: settingsToSave.whatsapp
        };
      }

      // Never resend immutable/server-governed fields (which triggers diff/Timestamp permission errors for store admins)
      const firestorePayload = { ...settingsToSave };
      delete firestorePayload.id;
      delete firestorePayload.ownerUid;
      delete firestorePayload.businessGroupId;
      delete firestorePayload.brandId;
      delete firestorePayload.status;
      delete firestorePayload.createdBy;
      delete firestorePayload.createdAt;

      await updateDoc(doc(db, 'restaurants', restaurant.id), firestorePayload);

      const cleanLocalSettings = { ...restaurant, ...settingsToSave, id: restaurant.id };
      delete cleanLocalSettings.reportGmailAppPassword;
      if (cleanLocalSettings.terminalConfig) {
        const cleanTC = { ...cleanLocalSettings.terminalConfig };
        delete cleanTC.apiKey;
        cleanLocalSettings.terminalConfig = cleanTC;
      }
      const nextUiSettings = {
        ...cleanLocalSettings,
        ...(preservedGmailPass ? { reportGmailAppPassword: preservedGmailPass } : {}),
        ...(preservedTerminalApiKey
          ? { terminalConfig: { ...(cleanLocalSettings.terminalConfig || {}), apiKey: preservedTerminalApiKey } }
          : {}),
      };
      setSettings(nextUiSettings);
      initialSettingsRef.current = JSON.stringify(nextUiSettings);
      setHasRestoredDraft(false);
      try {
        localStorage.removeItem(`dineos_settings_draft_${restaurant.id}`);
        localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(cleanLocalSettings));
      } catch {}
      useAuthStore.setState({ restaurant: cleanLocalSettings });
      toast.success('Settings saved!');
    } catch (e) {
      const msg = e?.code === 'permission-denied'
        ? 'Permission denied. Sign in with your Admin email/password (not PIN fallback) or verify store ownership.'
        : e.message;
      toast.error('Failed to save settings: ' + msg);
    } finally {
      setSaving(false);
    }
  };

  const updateField = (path, value) => {
    setSettings(s => {
      const parts = path.split('.');
      const newSettings = { ...s };
      let current = newSettings;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        current[part] = { ...(current[part] ?? {}) };
        current = current[part];
      }
      current[parts[parts.length - 1]] = value;
      return newSettings;
    });
  };

  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [copied]);

  const copyOrderLink = () => {
    const orderPath = settings.slug ? settings.slug : restaurant?.id;
    navigator.clipboard.writeText(`${window.location.origin}/order/${orderPath}`);
    setCopied(true);
    toast.success('Order link copied!');
  };

  const [sendingTestReport, setSendingTestReport] = useState(false);
  const [testingWhatsApp, setTestingWhatsApp] = useState(false);
  const [testWhatsAppPhone, setTestWhatsAppPhone] = useState('');
  const [showPermanentTokenGuide, setShowPermanentTokenGuide] = useState(false);

  const handleSendTestWhatsApp = async () => {
    const waConfig = settings.whatsapp || restaurant?.settings?.whatsapp || {};
    if (!waConfig.phoneNumberId || !waConfig.accessToken) {
      toast.error('Please enter your WhatsApp Phone Number ID and Access Token first.');
      return;
    }
    if (!testWhatsAppPhone.trim()) {
      toast.error('Enter a mobile number to receive the test receipt.');
      return;
    }
    setTestingWhatsApp(true);
    try {
      const res = await sendWhatsAppTestMessage({
        phoneNumberId: waConfig.phoneNumberId.trim(),
        accessToken: waConfig.accessToken.trim(),
        testPhone: testWhatsAppPhone.trim(),
        defaultCountryCode: waConfig.defaultCountryCode || '91',
        restaurantName: restaurant?.name || 'Kiwi POS',
        mode: waConfig.mode || 'text',
        templateName: waConfig.templateName || 'digital_receipt',
        templateLanguage: waConfig.templateLanguage || 'en_US'
      });
      if (res.ok) {
        toast.success('Test WhatsApp message delivered successfully!', { icon: '💬', duration: 5000 });
      } else {
        toast.error(`WhatsApp delivery error: ${res.error || 'Failed to send'}`);
      }
    } catch (err) {
      toast.error('Test failed: ' + err.message);
    } finally {
      setTestingWhatsApp(false);
    }
  };

  const handleSendTestReport = async () => {
    const targetEmail = settings.adminNotificationEmail || restaurant?.adminNotificationEmail;
    if (!targetEmail) {
      toast.error('Please configure your recipient email first and save settings.');
      return;
    }
    setSendingTestReport(true);
    try {
      if (functions) {
        const sendReportFn = httpsCallable(functions, 'sendDailySalesReportEmail');
        const res = await sendReportFn({ restaurantId: restaurant.id });
        if (res.data?.success) {
          toast.success(`Daily report sent! (${res.data.ordersCount} orders included)`);
        } else {
          toast.success('Daily report email dispatched successfully!');
        }
      } else {
        toast.success('Report trigger sent!');
      }
    } catch (err) {
      console.warn('Report dispatch error:', err);
      toast.error(err.message || 'Failed to dispatch report email. Check Gmail App Password settings.');
    } finally {
      setSendingTestReport(false);
    }
  };

  if (!settings) return <div style={{padding:'var(--space-8)', textAlign:'center', color:'var(--color-label-tertiary)'}}>Loading settings...</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', width: '100%', minWidth: 0, paddingBottom: 80, boxSizing: 'border-box' }}>
      {/* Compact Draft Restored Notice */}
      {hasRestoredDraft && (
        <div style={{
          background: 'rgba(245, 158, 11, 0.1)',
          border: '1px solid rgba(245, 158, 11, 0.3)',
          borderRadius: '10px',
          padding: '8px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10
        }}>
          <span style={{ fontSize: '12.5px', color: '#d97706', fontWeight: 600 }}>
            Restored unsaved draft from your last session
          </span>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleDiscard}
              style={{ height: 28, fontSize: '11.5px', padding: '0 10px' }}
            >
              Discard Draft
            </button>
            <button
              type="button"
              onClick={() => setHasRestoredDraft(false)}
              className="btn btn-ghost btn-sm"
              style={{ height: 28, width: 28, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-label-tertiary)' }}
              title="Dismiss notice"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Header Banner */}
      <div className="settings-header-banner" style={{ display:'flex', alignItems:'center', justifyContent:'space-between', borderBottom: '1px solid var(--color-separator)', paddingBottom: 'var(--space-3)', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 className="text-title2 settings-header-title" style={{ margin: 0 }}>Restaurant Settings</h2>
          {(() => {
            const currentTab = TABS.find(t => t.id === activeTab);
            if (!currentTab) return null;
            const ActiveIcon = currentTab.icon;
            return (
              <span className="settings-header-badge" style={{ fontSize: '11.5px', fontWeight: 700, padding: '3px 10px', borderRadius: 8, background: 'var(--color-bg-secondary)', color: 'var(--color-accent)', border: '1px solid var(--color-separator)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <ActiveIcon size={14} strokeWidth={2.2} />
                <span>{currentTab.label}</span>
              </span>
            );
          })()}
        </div>
        {!hasUnsavedChanges && (
          <span style={{ fontSize: '12px', color: 'var(--color-label-tertiary)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Check size={14} color="#10b981" /> All changes saved
          </span>
        )}
      </div>

      <div className="settings-container">
        {/* Navigation Sidebar */}
        <div className="settings-nav">
          {/* Quick Mobile Category Selector */}
          <div className="settings-mobile-picker-wrap">
            <select
              className="form-select settings-mobile-select"
              value={activeTab}
              onChange={e => {
                setActiveTab(e.target.value);
                const el = document.getElementById(`tab-${e.target.value}`);
                if (el) el.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
              }}
            >
              {filteredTabs.map(tab => (
                <option key={tab.id} value={tab.id}>
                  {tab.label}
                </option>
              ))}
            </select>
          </div>

          {/* Quick Search */}
          <div className="settings-search-wrap">
            <Search size={15} style={{ position: 'absolute', left: 12, top: 11, color: 'var(--color-label-tertiary)', pointerEvents: 'none' }} />
            <input
              type="text"
              className="settings-search-input"
              placeholder="Search settings..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{ paddingLeft: 34 }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: 10,
                  top: 9,
                  background: 'none',
                  border: 'none',
                  color: 'var(--color-label-tertiary)',
                  cursor: 'pointer',
                  padding: 2,
                  fontSize: 13
                }}
              >
                ✕
              </button>
            )}
          </div>

          <div className="settings-tabs-strip no-scrollbar touch-scroll-x">
            {filteredTabs.map(tab => {
              const isActive = activeTab === tab.id;
              const isMatch = searchQuery && tab.keywords.some(k => k.includes(searchQuery.toLowerCase()));
              const TabIcon = tab.icon;
              return (
                <button
                  key={tab.id}
                  id={`tab-${tab.id}`}
                  onClick={(e) => {
                    setActiveTab(tab.id);
                    e.currentTarget?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
                  }}
                  className={`settings-nav-item ${isActive ? 'active' : ''}`}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
                    <span className="settings-nav-icon">
                      <TabIcon size={16} strokeWidth={2.2} />
                    </span>
                    <span className="settings-nav-label-desktop" style={{ fontSize: 13, fontWeight: isActive ? 700 : 500 }}>{tab.label}</span>
                    <span className="settings-nav-label-mobile" style={{ fontSize: 12, fontWeight: isActive ? 700 : 500 }}>{tab.shortLabel || tab.label}</span>
                  </div>
                  {isMatch && (
                    <span className="settings-nav-badge">Match</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Content Area with smooth transition */}
        <div key={activeTab} className="settings-tab-pane" style={{ display:'flex', flexDirection:'column', gap:'var(--space-6)', minWidth: 0 }}>
          
          {/* General Tab */}
          {activeTab === 'general' && (
            <>
              {/* Basic Info */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{marginBottom:'var(--space-4)'}}>Restaurant Details</h3>
                <div style={{ display:'flex', flexDirection:'column', gap:'var(--space-4)' }}>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap:'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Restaurant Name</label>
                      <input id="settings-name" className="form-input" value={settings.name??''} onChange={e=>updateField('name',e.target.value)} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Staff Login ID</label>
                      <input 
                        id="settings-custom-id" 
                        className="form-input" 
                        placeholder="e.g. my-restaurant" 
                        value={settings.customId??''} 
                        onChange={e=>updateField('customId',e.target.value.toLowerCase().replace(/[^a-z0-9-_]/g, ''))} 
                      />
                      <span className="text-secondary text-caption2">Short store code staff enter with their PIN (a–z, 0–9, -).</span>
                    </div>
                  </div>
                  <div className="form-group">
                    <label className="form-label">Logo</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', flexWrap: 'wrap' }}>
                      {(settings.receiptConfig?.thermalLogo || settings.receiptConfig?.logoUrl || settings.logo) ? (
                        <div style={{
                          width: 80,
                          height: 56,
                          borderRadius: 'var(--radius-md)',
                          border: '1.5px solid var(--color-separator)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--color-bg-elevated)',
                          padding: '4px',
                          flexShrink: 0
                        }}>
                          <img
                            src={settings.receiptConfig?.thermalLogo || settings.receiptConfig?.logoUrl || settings.logo}
                            alt="Logo"
                            style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
                          />
                        </div>
                      ) : (
                        <div style={{
                          width: 80,
                          height: 56,
                          borderRadius: 'var(--radius-md)',
                          border: '1.5px dashed var(--color-separator)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: 'var(--color-bg)',
                          flexShrink: 0
                        }}>
                          <Store size={22} color="var(--color-label-tertiary)" />
                        </div>
                      )}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 180px', minWidth: 0 }}>
                        <input
                          type="file"
                          id="settings-brand-logo-file"
                          accept="image/png, image/jpeg, image/webp, image/svg+xml"
                          style={{ display: 'none' }}
                          onChange={handleLogoUpload}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => document.getElementById('settings-brand-logo-file').click()}
                          disabled={uploadingLogo}
                          style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                        >
                          <Upload size={13} />
                          {uploadingLogo ? 'Converting...' : ((settings.receiptConfig?.logoUrl || settings.logo) ? 'Change Logo' : 'Upload Logo')}
                        </button>
                        <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>
                          Shown on printed receipts and your online menu.
                        </span>
                      </div>
                    </div>
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap:'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Address</label>
                      <input id="settings-address" className="form-input" placeholder="Street, City" value={settings.address??''} onChange={e=>updateField('address',e.target.value)} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Phone</label>
                      <input id="settings-phone" className="form-input" placeholder="+91 98000 00000" value={settings.phone??''} onChange={e=>updateField('phone',e.target.value)} />
                    </div>
                  </div>
                  <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-3)', display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap:'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Currency</label>
                      <select id="settings-currency" className="form-select" value={settings.currency??'INR'} onChange={e=>updateField('currency',e.target.value)}>
                        {CURRENCY_OPTIONS.map(c => <option key={c.code} value={c.code}>{c.label}</option>)}
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">GSTIN / Tax ID</label>
                      <input id="settings-gstin" className="form-input" placeholder="e.g. 27AAAAA0000A1Z5" value={settings.gstin??''} onChange={e=>updateField('gstin', e.target.value.toUpperCase())} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">FSSAI License</label>
                      <input id="settings-fssai" className="form-input" placeholder="e.g. 10012011000123" value={settings.fssai??''} onChange={e=>updateField('fssai', e.target.value)} />
                    </div>
                  </div>
                  <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-3)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 'var(--space-4)' }}>
                    <div className="form-group">
                      <label className="form-label">Default POS Menu Layout</label>
                      <select
                        id="settings-default-menu-layout"
                        className="form-select"
                        value={settings.defaultMenuLayout ?? 'auto'}
                        onChange={e => updateField('defaultMenuLayout', e.target.value)}
                      >
                        <option value="auto">Auto (Visual Cards if photos exist)</option>
                        <option value="visual">Visual Cards</option>
                        <option value="dense">Fast Keys (Compact Grid)</option>
                      </select>
                      <span className="text-caption2 text-secondary" style={{ marginTop: 4, display: 'block' }}>
                        Used as the starting view on terminals that have not picked a personal layout.
                      </span>
                    </div>
                    <div className="form-group">
                      <label className="form-label">After Send to Kitchen</label>
                      <select
                        id="settings-after-send-behavior"
                        className="form-select"
                        value={settings.afterSendBehavior ?? 'stay'}
                        onChange={e => updateField('afterSendBehavior', e.target.value)}
                      >
                        <option value="stay">Stay on POS</option>
                        <option value="tables">Return to Tables (Dine-In)</option>
                        <option value="new_order">Clear &amp; New Order (Counter / QSR)</option>
                      </select>
                      <span className="text-caption2 text-secondary" style={{ marginTop: 4, display: 'block' }}>
                        Controls where the terminal navigates after sending an order to the kitchen.
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* System Version & App Updates */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{marginBottom:'var(--space-2)'}}>App Updates</h3>
                <p className="text-secondary text-footnote" style={{marginBottom:'var(--space-4)'}}>
                  Keep all POS terminals, tablets, and mobile devices on the latest version.
                </p>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-3)', background: 'var(--color-bg-secondary)', padding: 'var(--space-4)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator-opaque)' }}>
                  <div>
                    <div style={{ fontWeight: 'var(--weight-bold)', fontSize: 'var(--text-subhead)', display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>DineOS Cloud POS</span>
                      <span className="badge badge-gray" style={{ fontSize: 11 }}>v1.0.0</span>
                      {hasUpdate ? (
                        <span className="badge badge-orange" style={{ fontSize: 11, background: 'rgba(249,115,22,0.2)', color: '#fb923c', border: '1px solid rgba(249,115,22,0.4)' }}>
                          New Update Ready
                        </span>
                      ) : (
                        <span className="badge badge-green" style={{ fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Check size={12} /> Up to Date
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', marginTop: 4 }}>
                      {hasUpdate 
                        ? 'A new version with performance improvements and new features is ready to install.'
                        : 'Your POS device is currently running the latest certified build.'}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                    {hasUpdate ? (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={applyUpdate}
                        disabled={isUpdating}
                        style={{
                          background: 'linear-gradient(135deg, #f97316, #ef4444)',
                          color: '#fff',
                          border: 'none',
                          fontWeight: 700,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6
                        }}
                      >
                        <RefreshCw size={14} className={isUpdating ? 'animate-spin' : ''} />
                        {isUpdating ? 'Updating...' : 'Update App Now'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          toast.loading('Checking for updates...', { id: 'check-upd' });
                          await checkForUpdates();
                          setTimeout(() => {
                            if (useUpdateStore.getState().hasUpdate) {
                              toast.success('New update found and ready to install!', { id: 'check-upd' });
                            } else {
                              toast.success('You are running the latest version!', { id: 'check-upd' });
                            }
                          }, 1000);
                        }}
                        style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                      >
                        <RefreshCw size={14} /> Check for Updates
                      </button>
                    )}
                  </div>
                </div>
              </div>



              {/* Security & Password Quick Link Card */}
              <div 
                className="card card-padded"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '12px',
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-separator)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{
                    width: '36px',
                    height: '36px',
                    borderRadius: '10px',
                    background: 'rgba(16, 185, 129, 0.12)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}>
                    <Lock size={18} color="var(--color-green)" />
                  </div>
                  <div>
                    <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--color-label)' }}>
                      Admin Password &amp; Security
                    </h4>
                    <p style={{ margin: 0, fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                      Update your login password or dispatch a one-click reset link to your email.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setActiveTab('security')}
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}
                >
                  <span>Manage Password</span>
                  <ArrowRight size={13} />
                </button>
              </div>

              {/* Local Sandbox Space */}
              <div
                className="card card-padded"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '12px',
                  background: sandboxEnabled ? 'rgba(245, 158, 11, 0.08)' : 'var(--color-bg-secondary)',
                  border: sandboxEnabled ? '1px solid rgba(245, 158, 11, 0.4)' : '1px solid var(--color-separator)'
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--color-label)' }}>
                      Sandbox
                    </h4>
                    <span className={`badge ${sandboxEnabled ? 'badge-orange' : 'badge-gray'}`} style={{ fontSize: 10.5 }}>
                      {sandboxEnabled ? 'Active' : 'Off'}
                    </span>
                    {sandboxCount > 0 && (
                      <span style={{ fontSize: 11, color: 'var(--color-label-secondary)', fontWeight: 600 }}>
                        {sandboxCount} local {sandboxCount === 1 ? 'order' : 'orders'}
                      </span>
                    )}
                  </div>
                  <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                    Test orders, tables, and KOTs locally without saving to live sales. Kept until cleared.
                  </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {sandboxCount > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        useSandboxStore.getState().clearSandbox(restaurant?.id);
                        useOrderStore.getState().refreshSandboxOrdersView?.(restaurant?.id);
                        useTableStore.getState().refreshSandboxView?.(restaurant?.id);
                        toast.success('Sandbox orders cleared');
                      }}
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn btn-sm ${sandboxEnabled ? 'btn-secondary' : 'btn-primary'}`}
                    onClick={() => {
                      const next = !sandboxEnabled;
                      useSandboxStore.getState().setEnabled(next);
                      useOrderStore.getState().refreshSandboxOrdersView?.(restaurant?.id);
                      useTableStore.getState().refreshSandboxView?.(restaurant?.id);
                      toast(next ? 'Sandbox active — orders saved locally only' : 'Exited Sandbox (orders kept locally)');
                    }}
                  >
                    {sandboxEnabled ? 'Exit Sandbox' : 'Open Sandbox'}
                  </button>
                </div>
              </div>

              {/* Owner-Only Fresh Start (Clear Test Transactions) */}
              {isOwnerOrAdmin && (
                <div
                  className="card card-padded"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px',
                    background: 'rgba(239, 68, 68, 0.04)',
                    border: '1px solid rgba(239, 68, 68, 0.25)'
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--color-red, #ef4444)' }}>
                        Fresh Start (Clear Transactions)
                      </h4>
                      <span className="badge badge-red" style={{ fontSize: 10 }}>Admin Only</span>
                    </div>
                    <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                      Clear test orders, shifts, void logs &amp; reset tokens to #1. Keeps Menu, Tables, Staff, Printers &amp; Inventory.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      setFreshStartConfirmText('');
                      setFreshStartClearExpenses(true);
                      setShowFreshStartModal(true);
                    }}
                  >
                    <Trash2 size={14} /> Reset Transactions...
                  </button>
                </div>
              )}

              {/* Advanced Troubleshooting & Support Drawer (Collapsed by default) */}
              <div
                className="card card-padded"
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1px solid var(--color-separator)',
                  borderRadius: 'var(--radius-lg)',
                  transition: 'all 0.2s ease',
                  overflow: 'hidden'
                }}
              >
                <div
                  onClick={() => setShowDiagnosticsDrawer(!showDiagnosticsDrawer)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    userSelect: 'none',
                    flexWrap: 'wrap',
                    gap: '12px'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{
                      width: '36px',
                      height: '36px',
                      borderRadius: '10px',
                      background: 'rgba(59, 130, 246, 0.12)',
                      color: 'var(--color-accent)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}>
                      <Activity size={18} />
                    </div>
                    <div>
                      <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 700, color: 'var(--color-label)' }}>
                        Advanced Support &amp; Device Diagnostics
                      </h4>
                      <p style={{ margin: 0, fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                        Technical device checks, storage engine health, and debug telemetry for support.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ height: '32px', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '4px', fontWeight: 600 }}
                  >
                    <span>{showDiagnosticsDrawer ? 'Hide Diagnostics' : 'Show Diagnostics'}</span>
                    <ChevronDown size={14} style={{ transform: showDiagnosticsDrawer ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
                  </button>
                </div>

                {showDiagnosticsDrawer && (
                  <div style={{ marginTop: 'var(--space-4)', paddingTop: 'var(--space-4)', borderTop: '1px solid var(--color-separator)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 'var(--space-3)' }}>
                      <span style={{ fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                        Run quick self-checks or export technical logs when contacting developer support.
                      </span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={handleRunDiagnostics}
                          disabled={diagRunning}
                          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                          <RefreshCw size={13} className={diagRunning ? 'animate-spin' : ''} />
                          {diagRunning ? 'Running Tests...' : 'Run Diagnostics'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={handleCopyDiagnosticReport}
                          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                          <Copy size={13} /> Copy Report
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={handleDownloadDiagnosticReport}
                          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                        >
                          <Download size={13} /> Export JSON
                        </button>
                      </div>
                    </div>

                    {/* Diagnostics Results Grid */}
                    {diagResults && (
                      <div style={{
                        marginTop: 12,
                        padding: 12,
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--color-bg)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        fontSize: 13
                      }}>
                        <div style={{ fontWeight: 700, fontSize: 11, textTransform: 'uppercase', color: 'var(--color-label-secondary)' }}>
                          Self-Test Results
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
                          {diagResults.map((res, i) => (
                            <div key={i} style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '6px 10px',
                              borderRadius: 8,
                              background: 'var(--color-bg-secondary)',
                              border: '1px solid var(--color-separator)'
                            }}>
                              <span style={{ fontWeight: 500 }}>{res.name}</span>
                              <span style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: 6,
                                background: res.status === 'ok' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                                color: res.status === 'ok' ? '#10b981' : '#f59e0b'
                              }}>
                                {res.status === 'ok' ? 'PASS' : 'NOTICE'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Toggle Error Log Inspection */}
                    <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                      <button
                        type="button"
                        onClick={() => {
                          setRecentLogs(getRecentLogs());
                          setShowDiagLogs(!showDiagLogs);
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--color-accent)',
                          cursor: 'pointer',
                          padding: 0,
                          fontWeight: 600,
                          textDecoration: 'underline'
                        }}
                      >
                        {showDiagLogs ? 'Hide Recent System Logs' : 'View Recent Error & Telemetry Logs'}
                      </button>
                      <span style={{ color: 'var(--color-label-tertiary)' }}>
                        Safe for support: contains no customer card numbers
                      </span>
                    </div>

                    {showDiagLogs && (
                      <div style={{
                        marginTop: 8,
                        maxHeight: 180,
                        overflowY: 'auto',
                        padding: 10,
                        background: '#090d16',
                        borderRadius: 8,
                        fontFamily: 'monospace',
                        fontSize: 11,
                        color: '#94a3b8',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6
                      }}>
                        {recentLogs.length === 0 ? (
                          <div style={{ color: '#10b981' }}>No errors logged. All systems operating cleanly.</div>
                        ) : (
                          recentLogs.map((log, idx) => (
                            <div key={idx} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: 4 }}>
                              <span style={{ color: log.level === 'error' ? '#ef4444' : '#38bdf8' }}>[{log.timestamp.slice(11, 19)}] {log.level.toUpperCase()}: </span>
                              <span>{log.message}</span>
                              {log.route && <span style={{ color: '#64748b' }}> ({log.route})</span>}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {/* Security & Password Tab */}
          {activeTab === 'security' && (
            <>
              {/* Cashier Dashboard Access Card */}
              <div 
                className="card card-padded"
                style={{ 
                  borderLeft: settings.allowCashierDashboard ? '4px solid #10b981' : '4px solid var(--color-separator)',
                  background: 'var(--color-bg-elevated)',
                  marginBottom: 'var(--space-4)',
                  transition: 'all 0.2s ease'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                  <div style={{ flex: '1 1 280px', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                      <LayoutDashboard size={18} color={settings.allowCashierDashboard ? '#10b981' : 'var(--color-accent)'} />
                      <h3 className="text-title3" style={{ margin: 0 }}>
                        Cashier Dashboard &amp; Sales Access
                      </h3>
                      <span style={{ 
                        fontSize: '11px', 
                        fontWeight: 700, 
                        padding: '2px 8px', 
                        borderRadius: 6, 
                        background: settings.allowCashierDashboard ? 'rgba(16, 185, 129, 0.15)' : 'rgba(100, 116, 139, 0.15)', 
                        color: settings.allowCashierDashboard ? '#10b981' : '#94a3b8', 
                        border: settings.allowCashierDashboard ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(100, 116, 139, 0.3)' 
                      }}>
                        {settings.allowCashierDashboard ? 'Cashiers Can View Sales' : 'POS Only (Recommended)'}
                      </span>
                    </div>
                    <p className="text-secondary text-footnote" style={{ margin: 0, lineHeight: 1.5 }}>
                      When off, cashiers open straight to the POS register and can&apos;t view sales reports or revenue.
                    </p>
                  </div>
                  <ToggleSwitch
                    id="toggle-cashier-dashboard"
                    checked={Boolean(settings.allowCashierDashboard)}
                    onChange={async (e) => {
                      const enable = e.target.checked;
                      updateField('allowCashierDashboard', enable);
                      const updatedRest = { ...(restaurant || {}), allowCashierDashboard: enable };
                      useAuthStore.setState({ restaurant: updatedRest });
                      try {
                        if (typeof localStorage !== 'undefined' && restaurant?.id) {
                          localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(updatedRest));
                        }
                        if (!settings.localStorageOnly && typeof navigator !== 'undefined' && navigator.onLine) {
                          await updateDoc(doc(db, 'restaurants', restaurant.id), { allowCashierDashboard: enable });
                        }
                      } catch (err) {
                        console.warn('[Settings] Failed to save allowCashierDashboard directly:', err);
                      }
                      if (enable) {
                        toast.success('Cashiers can now view the Dashboard overview.');
                      } else {
                        toast.success('Dashboard hidden from cashiers. Cashiers will land on the POS register.');
                      }
                    }}
                  />
                </div>
              </div>

              <AdminSecuritySettings />
            </>
          )}

          {/* Workflows & Operations Tab */}
          {activeTab === 'workflows' && (
            <>

              {/* Active Modules & POS Capabilities Card */}
              <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              {/* Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <h3 className="text-title3" style={{ margin: 0 }}>POS Features</h3>
                    <span style={{
                      fontSize: '11px',
                      fontWeight: 'var(--weight-bold)',
                      background: 'var(--color-accent-light)',
                      color: 'var(--color-accent)',
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-full)'
                    }}>
                      {(settings.modes ?? []).length} / {MODES.length} Active
                    </span>
                  </div>
                  <p className="text-secondary text-footnote" style={{ marginTop: '3px', marginBottom: 0 }}>
                    Turn restaurant features on or off to match how your team works.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={toggleAllWorkflowSections}
                  style={{
                    padding: '5px 11px',
                    borderRadius: 'var(--radius-full)',
                    border: '1px solid var(--color-separator)',
                    background: 'var(--color-bg-secondary)',
                    color: 'var(--color-label-secondary)',
                    fontSize: '11px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {anyWorkflowSectionOpen ? 'Collapse All' : 'Expand All'}
                </button>
              </div>

              {/* Plan Tier Enforcement Notice if on Just Billing */}
              {isLockedPlan && (
                <div style={{
                  background: 'linear-gradient(135deg, rgba(20, 184, 166, 0.1) 0%, rgba(99, 102, 241, 0.08) 100%)',
                  border: '1px solid rgba(20, 184, 166, 0.25)',
                  borderRadius: 'var(--radius-lg, 12px)',
                  padding: '14px 18px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 12
                }}>
                  <div style={{
                    width: 32,
                    height: 32,
                    borderRadius: '50%',
                    background: 'rgba(20, 184, 166, 0.18)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <Zap size={18} color="#0d9488" />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-label-primary)' }}>
                        Current Plan: Just Billing (Express Counter)
                      </span>
                      <span style={{
                        fontSize: 10,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        padding: '2px 7px',
                        borderRadius: 999,
                        background: '#0d9488',
                        color: '#ffffff'
                      }}>
                        Active Tier
                      </span>
                    </div>
                    <p style={{ margin: '4px 0 0 0', fontSize: 12, color: 'var(--color-label-secondary)', lineHeight: 1.45 }}>
                      Your branch is configured on the Express Counter tier, optimized for fast counter checkout and receipts. Advanced dine-in features (Table Maps, Kitchen Display KDS, Reservations, TV Posters &amp; Delivery Hub) are locked on this tier. To enable dine-in operations, ask your Super Admin to upgrade this branch.
                    </p>
                  </div>
                </div>
              )}

              {/* Quick Format Presets Bar */}
              <div style={{
                background: 'var(--color-bg-secondary)',
                border: '1px solid var(--color-separator)',
                borderRadius: 'var(--radius-md)',
                padding: '10px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: 'var(--color-label)', display: 'flex', alignItems: 'center', gap: 5 }}>
                    <Sparkles size={13} color="var(--color-accent)" /> 1-Tap Presets
                  </span>
                  <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>
                    Applies optimal modules in 1 tap
                  </span>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {MODULE_PRESETS.map(preset => {
                    const isBillOnlyPreset = preset.id === 'bill_only';
                    const isPresetLocked = !isSuperAdmin && (
                      (isBillOnlyPlan && !isBillOnlyPreset) ||
                      (!isBillOnlyPlan && isBillOnlyPreset)
                    );
                    if (isPresetLocked) return null;
                    const activeCount = preset.modes.filter(k => (settings.modes ?? []).includes(k)).length;
                    const isFullyActive = activeCount === preset.modes.length && (settings.modes ?? []).length === preset.modes.length;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        className={`btn btn-sm ${isFullyActive ? 'btn-primary' : 'btn-secondary'}`}
                        disabled={isPresetLocked}
                        style={{
                          fontSize: '12px',
                          padding: '4px 10px',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          opacity: isPresetLocked ? 0.55 : 1,
                          cursor: isPresetLocked ? 'not-allowed' : 'pointer'
                        }}
                        title={isPresetLocked ? (isBillOnlyPlan ? 'Advanced Plan required for this format' : 'Account mode is managed by Super Admin') : preset.desc}
                        onClick={() => {
                          if (isPresetLocked) {
                            toast.error(isBillOnlyPlan ? 'Format unavailable on the Just Billing plan. Contact Super Admin to upgrade.' : 'Your branch is on the Advanced Plan. Account mode is managed by Super Admin.');
                            return;
                          }
                          const newModes = Array.from(new Set([...preset.modes]));
                          const mappedBusinessType = preset.id === 'dine_in' ? 'restaurant' : preset.id;
                          updateField('modes', newModes);
                          updateField('businessType', mappedBusinessType);
                          updateField('accountType', mappedBusinessType);
                          
                          const isKds = newModes.includes('kds');
                          updateField('kitchenConfig.mode', isKds ? (settings.kitchenConfig?.mode === 'disabled' ? 'both' : (settings.kitchenConfig?.mode || 'both')) : 'disabled');
                          
                          const isBillOnly = preset.id === 'bill_only';
                          const isRetail = preset.id === 'retail';
                          const isService = preset.id === 'service';
                          const isQSR = preset.id === 'qsr';
                          const isCafe = preset.id === 'cafe';

                          updateField('quickPayEnabled', isBillOnly || isQSR || isCafe || isRetail || isService);
                          updateField('barcodeEnabled', isRetail || isCafe);
                          updateField('speedDialEnabled', isBillOnly || isQSR || isCafe);

                          if (isBillOnly && activeTab === 'kitchen') {
                            setActiveTab('workflows');
                          }
                          toast.success(`Configured for ${preset.name}!`);
                        }}
                      >
                        <span>{preset.emoji}</span>
                        <span>{preset.name}</span>
                        {isPresetLocked && (
                          <span style={{ fontSize: 10, background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444', padding: '1px 5px', borderRadius: 4, fontWeight: 700 }}>
                            🔒 Advanced Plan
                          </span>
                        )}
                        {isFullyActive && !isPresetLocked && <Check size={13} style={{ marginLeft: 2 }} />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* POS Terminal Layout Template Card */}
              {(() => {
                const activePosTemplate = settings?.posTemplate || getEffectivePosTemplate(restaurant);
                const layoutOpen = isWorkflowSectionOpen('layout', ['layout', 'template', 'modern grid', 'left category sidebar', 'hybrid category']);
                return (
                  <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: layoutOpen ? 'var(--space-3)' : 0, padding: '14px 16px' }}>
                    <button
                      type="button"
                      onClick={() => toggleWorkflowSection('layout')}
                      aria-expanded={layoutOpen}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        width: '100%',
                        background: 'none',
                        border: 'none',
                        padding: 0,
                        cursor: 'pointer',
                        textAlign: 'left',
                        gap: 'var(--space-2)'
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <h3 className="text-title3" style={{ margin: 0, fontSize: '15px' }}>POS Layout Template</h3>
                          <span style={{
                            fontSize: '11px',
                            fontWeight: 'var(--weight-bold)',
                            background: 'var(--color-accent-light)',
                            color: 'var(--color-accent)',
                            padding: '2px 8px',
                            borderRadius: 'var(--radius-full)'
                          }}>
                            {activePosTemplate === POS_TEMPLATES.CATEGORY_FIRST ? 'Hybrid Category Cards' : activePosTemplate === POS_TEMPLATES.BISTRO_SIDEBAR ? 'Left Category Sidebar' : 'Modern Grid'}
                          </span>
                        </div>
                        {layoutOpen && (
                          <p className="text-secondary text-footnote" style={{ marginTop: '3px', marginBottom: 0 }}>
                            Select the cashier ordering layout for your POS terminals.
                          </p>
                        )}
                      </div>
                      <ChevronDown
                        size={18}
                        style={{
                          flexShrink: 0,
                          color: 'var(--color-label-secondary)',
                          transform: layoutOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                          transition: 'transform 140ms ease'
                        }}
                      />
                    </button>

                    {layoutOpen && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: 'var(--space-3)', marginTop: 4 }}>
                      {/* Option 1: Modern Grid */}
                      <div
                        id="template-option-modern-grid"
                        onClick={async () => {
                          updateField('posTemplate', POS_TEMPLATES.MODERN_GRID);
                          const updatedRest = { ...(restaurant || {}), posTemplate: POS_TEMPLATES.MODERN_GRID };
                          useAuthStore.setState({ restaurant: updatedRest });
                          if (typeof localStorage !== 'undefined') localStorage.setItem('dineos_pos_template', POS_TEMPLATES.MODERN_GRID);
                          window.dispatchEvent(new CustomEvent('dineos:pos-template-changed', { detail: { template: POS_TEMPLATES.MODERN_GRID } }));
                          try {
                            if (restaurant?.id) {
                              await updateDoc(doc(db, 'restaurants', restaurant.id), { posTemplate: POS_TEMPLATES.MODERN_GRID });
                            }
                          } catch (e) {
                            console.warn('[Settings] Failed to save posTemplate:', e);
                          }
                          toast.success('Active POS layout set to Modern Grid');
                        }}
                        style={{
                          border: `1.5px solid ${activePosTemplate === POS_TEMPLATES.MODERN_GRID ? 'var(--color-accent)' : 'var(--color-separator)'}`,
                          borderRadius: 'var(--radius-lg, 12px)',
                          padding: '12px 14px',
                          background: activePosTemplate === POS_TEMPLATES.MODERN_GRID ? 'var(--color-accent-light)' : 'var(--color-bg-secondary)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--color-label)' }}>
                            Modern Grid
                          </span>
                          {activePosTemplate === POS_TEMPLATES.MODERN_GRID ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '11px', fontWeight: 700, color: 'var(--color-accent)' }}>
                              <Check size={13} strokeWidth={3} /> Active
                            </span>
                          ) : (
                            <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>Default</span>
                          )}
                        </div>

                        {/* Miniature Layout Preview */}
                        <div className="layout-preview-frame" aria-hidden="true">
                          <div className="layout-preview-top-rail">
                            <span className="layout-preview-pill active" />
                            <span className="layout-preview-pill" />
                            <span className="layout-preview-pill" />
                            <span className="layout-preview-pill" />
                          </div>
                          <div className="layout-preview-body">
                            <div className="layout-preview-items-grid">
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                            </div>
                            <div className="layout-preview-cart" />
                          </div>
                        </div>

                        <p style={{ fontSize: '11.5px', color: 'var(--color-label-secondary)', margin: 0, lineHeight: 1.35 }}>
                          Top category rail · Ideal for QSR & fast-casual counters
                        </p>
                      </div>

                      {/* Option 2: Left Category Sidebar */}
                      <div
                        id="template-option-bistro-sidebar"
                        onClick={async () => {
                          updateField('posTemplate', POS_TEMPLATES.BISTRO_SIDEBAR);
                          const updatedRest = { ...(restaurant || {}), posTemplate: POS_TEMPLATES.BISTRO_SIDEBAR };
                          useAuthStore.setState({ restaurant: updatedRest });
                          if (typeof localStorage !== 'undefined') localStorage.setItem('dineos_pos_template', POS_TEMPLATES.BISTRO_SIDEBAR);
                          window.dispatchEvent(new CustomEvent('dineos:pos-template-changed', { detail: { template: POS_TEMPLATES.BISTRO_SIDEBAR } }));
                          try {
                            if (restaurant?.id) {
                              await updateDoc(doc(db, 'restaurants', restaurant.id), { posTemplate: POS_TEMPLATES.BISTRO_SIDEBAR });
                            }
                          } catch (e) {
                            console.warn('[Settings] Failed to save posTemplate:', e);
                          }
                          toast.success('Active POS layout set to Left Category Sidebar');
                        }}
                        style={{
                          border: `1.5px solid ${activePosTemplate === POS_TEMPLATES.BISTRO_SIDEBAR ? 'var(--color-accent)' : 'var(--color-separator)'}`,
                          borderRadius: 'var(--radius-lg, 12px)',
                          padding: '12px 14px',
                          background: activePosTemplate === POS_TEMPLATES.BISTRO_SIDEBAR ? 'var(--color-accent-light)' : 'var(--color-bg-secondary)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--color-label)' }}>
                            Left Category Sidebar
                          </span>
                          {activePosTemplate === POS_TEMPLATES.BISTRO_SIDEBAR && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '11px', fontWeight: 700, color: 'var(--color-accent)' }}>
                              <Check size={13} strokeWidth={3} /> Active
                            </span>
                          )}
                        </div>

                        {/* Miniature Layout Preview */}
                        <div className="layout-preview-frame" aria-hidden="true">
                          <div className="layout-preview-body" style={{ height: '100%' }}>
                            <div className="layout-preview-left-rail">
                              <span className="layout-preview-rail-item active" />
                              <span className="layout-preview-rail-item" />
                              <span className="layout-preview-rail-item" />
                              <span className="layout-preview-rail-item" />
                            </div>
                            <div className="layout-preview-items-grid" style={{ flex: 1 }}>
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                              <div className="layout-preview-item" />
                            </div>
                            <div className="layout-preview-cart" />
                          </div>
                        </div>

                        <p style={{ fontSize: '11.5px', color: 'var(--color-label-secondary)', margin: 0, lineHeight: 1.35 }}>
                          Vertical category rail · Fastest for high-volume cashier speed
                        </p>
                      </div>

                      {/* Option 3: Hybrid Category Cards */}
                      <div
                        id="template-option-category-first"
                        onClick={async () => {
                          updateField('posTemplate', POS_TEMPLATES.CATEGORY_FIRST);
                          const updatedRest = { ...(restaurant || {}), posTemplate: POS_TEMPLATES.CATEGORY_FIRST };
                          useAuthStore.setState({ restaurant: updatedRest });
                          if (typeof localStorage !== 'undefined') localStorage.setItem('dineos_pos_template', POS_TEMPLATES.CATEGORY_FIRST);
                          window.dispatchEvent(new CustomEvent('dineos:pos-template-changed', { detail: { template: POS_TEMPLATES.CATEGORY_FIRST } }));
                          try {
                            if (restaurant?.id) {
                              await updateDoc(doc(db, 'restaurants', restaurant.id), { posTemplate: POS_TEMPLATES.CATEGORY_FIRST });
                            }
                          } catch (e) {
                            console.warn('[Settings] Failed to save posTemplate:', e);
                          }
                          toast.success('Active POS layout set to Hybrid Category Cards');
                        }}
                        style={{
                          border: `1.5px solid ${activePosTemplate === POS_TEMPLATES.CATEGORY_FIRST ? 'var(--color-accent)' : 'var(--color-separator)'}`,
                          borderRadius: 'var(--radius-lg, 12px)',
                          padding: '12px 14px',
                          background: activePosTemplate === POS_TEMPLATES.CATEGORY_FIRST ? 'var(--color-accent-light)' : 'var(--color-bg-secondary)',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '8px',
                          transition: 'all 0.15s ease'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--color-label)' }}>
                            Hybrid Category Cards
                          </span>
                          {activePosTemplate === POS_TEMPLATES.CATEGORY_FIRST && (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: '11px', fontWeight: 700, color: 'var(--color-accent)' }}>
                              <Check size={13} strokeWidth={3} /> Active
                            </span>
                          )}
                        </div>

                        {/* Miniature Layout Preview */}
                        <div className="layout-preview-frame" aria-hidden="true">
                          <div className="layout-preview-body" style={{ height: '100%' }}>
                            <div className="layout-preview-cat-cards" style={{ flex: 1 }}>
                              <div className="layout-preview-cat-tile active" />
                              <div className="layout-preview-cat-tile" />
                              <div className="layout-preview-cat-tile" />
                              <div className="layout-preview-cat-tile" />
                            </div>
                            <div className="layout-preview-cart" />
                          </div>
                        </div>

                        <p style={{ fontSize: '11.5px', color: 'var(--color-label-secondary)', margin: 0, lineHeight: 1.35 }}>
                          Visual card tiles · Great for cafes & visual touch discovery
                        </p>
                      </div>
                    </div>
                    )}
                  </div>
                );
              })()}

              {/* The 6 Modular Pillars (Collapsible Accordions + Compact Rows) */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {MODULE_PILLARS.map(pillar => {
                  const pillarTerms = [
                    pillar.title,
                    pillar.badge,
                    ...pillar.keys.flatMap(k => {
                      const mod = MODES.find(x => x.key === k);
                      return mod ? [mod.label, mod.desc, mod.key] : [k];
                    })
                  ];
                  const pillarOpen = isWorkflowSectionOpen(pillar.id, pillarTerms);
                  const activeCount = pillar.keys.filter(k => (settings.modes ?? []).includes(k)).length;
                  return (
                  <div
                    key={pillar.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      border: '1px solid var(--color-separator)',
                      borderRadius: 'var(--radius-lg)',
                      background: 'var(--color-bg)',
                      overflow: 'hidden'
                    }}
                  >
                    {/* Collapsible Pillar Header */}
                    <button
                      type="button"
                      onClick={() => toggleWorkflowSection(pillar.id)}
                      aria-expanded={pillarOpen}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        width: '100%',
                        background: pillarOpen ? 'var(--color-bg-secondary)' : 'transparent',
                        border: 'none',
                        borderBottom: pillarOpen ? '1px solid var(--color-separator)' : 'none',
                        padding: '11px 14px',
                        cursor: 'pointer',
                        textAlign: 'left',
                        gap: 8
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                        <h4 style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--color-label-primary)', margin: 0 }}>
                          {pillar.title}
                        </h4>
                        <span style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          letterSpacing: '0.03em',
                          textTransform: 'uppercase',
                          padding: '1px 6px',
                          borderRadius: '4px',
                          background: 'var(--color-bg-secondary)',
                          border: '1px solid var(--color-separator)',
                          color: 'var(--color-label-secondary)'
                        }}>
                          {pillar.badge}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                        <span style={{
                          fontSize: '11px',
                          fontWeight: 700,
                          color: activeCount > 0 ? 'var(--color-accent)' : 'var(--color-label-tertiary)'
                        }}>
                          {activeCount} / {pillar.keys.length} active
                        </span>
                        <ChevronDown
                          size={16}
                          style={{
                            color: 'var(--color-label-secondary)',
                            transform: pillarOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                            transition: 'transform 140ms ease'
                          }}
                        />
                      </div>
                    </button>

                    {/* Compact Module Rows Grid */}
                    {pillarOpen && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '8px', padding: '10px 12px' }}>
                      {pillar.keys.map(key => {
                        const m = MODES.find(x => x.key === key);
                        if (!m) return null;
                        const isFeatureLocked = isLockedPlan && ADVANCED_FEATURE_KEYS.includes(m.key);
                        const active = !isFeatureLocked && (settings.modes ?? []).includes(m.key);

                        const handleToggle = (nextChecked) => {
                          if (isFeatureLocked) {
                            toast.error(`"${m.label}" requires the Advanced Dine-In plan.`);
                            return;
                          }
                          const modes = settings.modes ?? [];
                          const nextModes = nextChecked ? Array.from(new Set([...modes, m.key])) : modes.filter(x => x !== m.key);
                          updateField('modes', nextModes);
                          if (m.key === 'kds') {
                            updateField('kitchenConfig.mode', nextChecked ? (settings.kitchenConfig?.mode === 'disabled' ? 'both' : (settings.kitchenConfig?.mode || 'both')) : 'disabled');
                            updateField('features.enableKds', nextChecked);
                          }
                          if (m.key === 'table') {
                            updateField('features.table', nextChecked);
                            updateField('features.enableTableMap', nextChecked);
                          }
                        };

                        return (
                          <div
                            key={m.key}
                            onClick={() => handleToggle(!active)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '10px 14px',
                              border: `1.5px solid ${active ? 'var(--color-accent)' : 'var(--color-separator)'}`,
                              borderRadius: 'var(--radius-md, 10px)',
                              background: active ? 'var(--color-accent-light)' : 'var(--color-bg)',
                              boxShadow: active ? '0 1px 4px rgba(0, 0, 0, 0.06)' : 'none',
                              transition: 'all var(--duration-fast)',
                              gap: '12px',
                              minHeight: '54px',
                              boxSizing: 'border-box',
                              opacity: isFeatureLocked ? 0.75 : 1,
                              cursor: isFeatureLocked ? 'not-allowed' : 'pointer'
                            }}
                          >
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 700, fontSize: '13.5px', color: 'var(--color-label-primary)' }}>
                                  {m.label}
                                </span>
                                {isFeatureLocked && (
                                  <span style={{
                                    fontSize: '10px',
                                    background: 'rgba(239, 68, 68, 0.12)',
                                    color: '#ef4444',
                                    border: '1px solid rgba(239, 68, 68, 0.25)',
                                    padding: '1px 6px',
                                    borderRadius: '4px',
                                    fontWeight: 700
                                  }}>
                                    🔒 Advanced Plan
                                  </span>
                                )}
                                {active && (
                                  <>
                                    {m.isAction === 'vault' ? (
                                      <button
                                        type="button"
                                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleExportDataVault(); }}
                                        style={{
                                          background: 'none',
                                          border: 'none',
                                          padding: 0,
                                          fontSize: '11px',
                                          color: 'var(--color-accent)',
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 2
                                        }}
                                      >
                                        • Dump JSON →
                                      </button>
                                    ) : m.isAction === 'tally' ? (
                                      <button
                                        type="button"
                                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); handleExportTally(); }}
                                        style={{
                                          background: 'none',
                                          border: 'none',
                                          padding: 0,
                                          fontSize: '11px',
                                          color: 'var(--color-accent)',
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 2
                                        }}
                                      >
                                        • Export Tally →
                                      </button>
                                    ) : m.tab ? (
                                      <button
                                        type="button"
                                        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setActiveTab(m.tab); }}
                                        style={{
                                          background: 'none',
                                          border: 'none',
                                          padding: 0,
                                          fontSize: '11px',
                                          color: 'var(--color-accent)',
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 2
                                        }}
                                      >
                                        • Setup →
                                      </button>
                                    ) : null}
                                  </>
                                )}
                              </div>
                              <div style={{ fontSize: '12px', color: 'var(--color-label-secondary)', marginTop: 4, lineHeight: 1.4 }}>
                                {m.desc}
                              </div>
                            </div>
                            <ToggleSwitch
                              id={`mode-${m.key}`}
                              checked={isFeatureLocked ? false : active}
                              disabled={isFeatureLocked}
                              onChange={e => {
                                handleToggle(e.target.checked);
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                    )}
                  </div>
                  );
                })}
              </div>
            </div>

              {/* 2. Unified POS Terminal & Checkout Experience (Collapsible Accordion) */}
              {(() => {
                const behaviorOpen = isWorkflowSectionOpen('pos-behavior', ['checkout', 'quick pay', 'cashier', 'speed', 'token', 'receipt', 'phone', 'split', 'tender']);
                return (
              <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: behaviorOpen ? 'var(--space-4)' : 0, padding: '14px 16px' }}>
                <button
                  type="button"
                  onClick={() => toggleWorkflowSection('pos-behavior')}
                  aria-expanded={behaviorOpen}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    textAlign: 'left',
                    gap: 'var(--space-2)'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <Zap size={18} color="var(--color-accent)" />
                      <h3 className="text-title3" style={{ margin: 0, fontSize: '15px' }}>Checkout &amp; Cashier Flow</h3>
                      <span style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: 'var(--radius-full)',
                        background: 'var(--color-bg-secondary)',
                        border: '1px solid var(--color-separator)',
                        color: 'var(--color-label-secondary)'
                      }}>
                        Speed &amp; Cashier Flow
                      </span>
                    </div>
                    {behaviorOpen && (
                      <p className="text-secondary text-footnote" style={{ margin: '4px 0 0' }}>
                        Speed up billing, set quick payment shortcuts, and customize order numbering.
                      </p>
                    )}
                  </div>
                  <ChevronDown
                    size={18}
                    style={{
                      flexShrink: 0,
                      color: 'var(--color-label-secondary)',
                      transform: behaviorOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                      transition: 'transform 140ms ease'
                    }}
                  />
                </button>

                {behaviorOpen && (
                <>

                {/* Sub-section: Cashier Speed Controls */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--color-label-tertiary)', marginTop: 4 }}>
                    Cashier Speed &amp; Flow Controls
                  </div>

                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    gap: 12
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>1-Tap Quick-Pay Bar in POS</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Instant cash, card, and UPI tender buttons directly in cart drawer.
                      </div>
                    </div>
                    <ToggleSwitch
                      id="toggle-quick-pay"
                      checked={settings.quickPayEnabled ?? true}
                      onChange={e => updateField('quickPayEnabled', e.target.checked)}
                    />
                  </div>

                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    gap: 12
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>Favorites &amp; Speed-Dial Bar</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Pinned strip of top fast-selling items above menu grid.
                      </div>
                    </div>
                    <ToggleSwitch
                      id="toggle-speed-dial"
                      checked={settings.speedDialEnabled ?? true}
                      onChange={e => updateField('speedDialEnabled', e.target.checked)}
                    />
                  </div>

                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    gap: 12
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>Auto-Lock to PIN on Checkout</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Require staff PIN after each completed bill (ideal for shared terminals).
                      </div>
                    </div>
                    <ToggleSwitch
                      id="toggle-auto-lock"
                      checked={settings.workflowConfig?.autoLockOnComplete ?? false}
                      onChange={e => updateField('workflowConfig.autoLockOnComplete', e.target.checked)}
                    />
                  </div>

                  <div className="phone-req-card" style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)'
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>Guest Phone Number at Checkout</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Prompt cashiers to capture guest mobile number before payment.
                      </div>
                    </div>
                    <div className="phone-req-segmented">
                      {[
                        { id: 'optional', label: 'Optional', mobileLabel: 'Optional' },
                        { id: 'loyalty_only', label: 'Loyalty Prompt', mobileLabel: 'Loyalty' },
                        { id: 'mandatory', label: 'Mandatory', mobileLabel: 'Mandatory' }
                      ].map(opt => {
                        const isSelected = (settings.workflowConfig?.phoneRequirement ?? 'optional') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => updateField('workflowConfig.phoneRequirement', opt.id)}
                            className={`phone-req-btn ${isSelected ? 'active' : ''}`}
                          >
                            <span className="phone-req-desktop-label">{opt.label}</span>
                            <span className="phone-req-mobile-label">{opt.mobileLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Sub-section: Billing, Rounding & Gratuity */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-2)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--color-label-tertiary)' }}>
                    Billing, Rounding &amp; Identification
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--space-3)' }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontSize: '12px' }}>Cash Total Rounding</label>
                      <select
                        className="form-select"
                        value={settings.workflowConfig?.cashRounding ?? 'exact'}
                        onChange={e => updateField('workflowConfig.cashRounding', e.target.value)}
                      >
                        <option value="exact">Exact (No rounding — e.g. 14.65)</option>
                        <option value="nearest_integer">Round to Nearest Integer (e.g. 14.65 → 15.00)</option>
                        <option value="nearest_half">Round to Nearest 0.50 (e.g. 14.65 → 14.50)</option>
                      </select>
                    </div>

                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontSize: '12px' }}>Suggested Tip Percentages</label>
                      <input
                        className="form-input"
                        placeholder="e.g. 5, 10, 15"
                        value={settings.workflowConfig?.tipPresets ?? '5, 10, 15'}
                        onChange={e => updateField('workflowConfig.tipPresets', e.target.value)}
                      />
                      <span className="text-secondary text-caption2" style={{ marginTop: 3, display: 'block' }}>
                        Preset tip chips on payment screen.
                      </span>
                    </div>

                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontSize: '12px' }}>Order Number Prefix</label>
                      <input
                        className="form-input"
                        placeholder="e.g. ORD-, DINE-, #"
                        value={settings.workflowConfig?.orderPrefix ?? 'ORD-'}
                        onChange={e => updateField('workflowConfig.orderPrefix', e.target.value.toUpperCase())}
                      />
                      <span className="text-secondary text-caption2" style={{ marginTop: 3, display: 'block' }}>
                        Preview: <strong>{settings.workflowConfig?.orderPrefix || 'ORD-'}1042</strong>
                      </span>
                    </div>
                  </div>

                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    gap: 12
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>Bill Splitting in POS</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Split checks equally or item-by-item across multiple guests and payment methods.
                      </div>
                    </div>
                    <ToggleSwitch
                      id="toggle-split-bill"
                      checked={settings.workflowConfig?.splitBillEnabled ?? true}
                      onChange={e => updateField('workflowConfig.splitBillEnabled', e.target.checked)}
                    />
                  </div>

                  {/* Packaging / Parcel Charge (India Takeaway & Delivery) */}
                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>Takeaway & Delivery Packaging Charge</div>
                        <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                          Auto-adds parcel / container charges on non-dine-in orders (1-tap waive in cart).
                        </div>
                      </div>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={settings.workflowConfig?.packagingConfig?.taxable !== false}
                          onChange={e => updateField('workflowConfig.packagingConfig.taxable', e.target.checked)}
                        />
                        Apply GST/Tax
                      </label>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
                      <div className="form-group" style={{ margin: 0 }}>
                        <label className="form-label" style={{ fontSize: 11.5 }}>Charge Mode</label>
                        <select
                          id="packaging-mode-select"
                          className="form-select"
                          value={settings.workflowConfig?.packagingConfig?.mode ?? 'none'}
                          onChange={e => updateField('workflowConfig.packagingConfig.mode', e.target.value)}
                        >
                          <option value="none">Disabled (No Charge)</option>
                          <option value="flat">Flat per Order (e.g. ₹20)</option>
                          <option value="percent">% of Food Subtotal (e.g. 5%)</option>
                          <option value="per_item">Per-Item Container Fee</option>
                        </select>
                      </div>
                      {(settings.workflowConfig?.packagingConfig?.mode && settings.workflowConfig.packagingConfig.mode !== 'none') && (
                        <>
                          <div className="form-group" style={{ margin: 0 }}>
                            <label className="form-label" style={{ fontSize: 11.5 }}>
                              {settings.workflowConfig.packagingConfig.mode === 'percent' ? 'Percentage (%)' : settings.workflowConfig.packagingConfig.mode === 'per_item' ? 'Default Item Fee' : 'Flat Amount'}
                            </label>
                            <input
                              id="packaging-amount-input"
                              type="number"
                              min="0"
                              step="0.5"
                              className="form-input"
                              placeholder="e.g. 20"
                              value={settings.workflowConfig?.packagingConfig?.amount ?? ''}
                              onChange={e => updateField('workflowConfig.packagingConfig.amount', e.target.value === '' ? 0 : parseFloat(e.target.value))}
                            />
                          </div>
                          <div className="form-group" style={{ margin: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 6 }}>
                            <label className="form-label" style={{ fontSize: 11.5, margin: 0 }}>Apply To Modes</label>
                            <div style={{ display: 'flex', gap: 12 }}>
                              {['takeaway', 'delivery'].map(m => {
                                const currentList = Array.isArray(settings.workflowConfig?.packagingConfig?.applyTo)
                                  ? settings.workflowConfig.packagingConfig.applyTo
                                  : ['takeaway', 'delivery'];
                                const checked = currentList.includes(m);
                                return (
                                  <label key={m} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600, cursor: 'pointer', textTransform: 'capitalize' }}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={e => {
                                        const next = e.target.checked
                                          ? Array.from(new Set([...currentList, m]))
                                          : currentList.filter(x => x !== m);
                                        updateField('workflowConfig.packagingConfig.applyTo', next);
                                      }}
                                    />
                                    {m}
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Sub-section: Context-Aware Token & Live Queue (Visible ONLY if 'token' mode is active) */}
                {(settings.modes ?? []).includes('token') && (
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-3)',
                    marginTop: 'var(--space-2)',
                    padding: 'var(--space-3)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px dashed var(--color-separator)',
                    background: 'rgba(245, 158, 11, 0.03)'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                      <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--color-label-primary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        QSR Token &amp; Live Queue Configuration
                      </div>
                      <span style={{ fontSize: '11px', color: '#f59e0b', fontWeight: 600 }}>
                        Active via Token Module
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 'var(--space-3)' }}>
                      <div className="form-group" style={{ margin: 0 }}>
                        <label className="form-label" style={{ fontSize: '12px' }}>QSR Token Queue Cycle</label>
                        <select
                          className="form-select"
                          value={settings.workflowConfig?.tokenResetCycle ?? 'daily'}
                          onChange={e => updateField('workflowConfig.tokenResetCycle', e.target.value)}
                        >
                          <option value="daily">Daily Reset (Starts from #1 every morning)</option>
                          <option value="loop99">Continuous Loop 1 to 99</option>
                          <option value="loop999">Continuous Loop 1 to 999</option>
                        </select>
                      </div>
                    </div>

                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-secondary)',
                      gap: 12
                    }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>Voice Token Callout on Customer Display</div>
                        <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                          Synthetic audio announcement when order is marked ready or recalled.
                        </div>
                      </div>
                      <ToggleSwitch
                        id="toggle-token-voice"
                        checked={settings.workflowConfig?.tokenVoiceCallout ?? true}
                        onChange={e => updateField('workflowConfig.tokenVoiceCallout', e.target.checked)}
                      />
                    </div>

                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-secondary)',
                      gap: 12
                    }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>Auto-Print Token Slip on New Order</div>
                        <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                          Automatically print dedicated thermal token slip for customer waiting / collection queues.
                        </div>
                      </div>
                      <ToggleSwitch
                        id="toggle-print-token-slip"
                        checked={settings.workflowConfig?.printTokenSlip ?? true}
                        onChange={e => updateField('workflowConfig.printTokenSlip', e.target.checked)}
                      />
                    </div>
                  </div>
                )}
                </>
                )}
              </div>
                );
              })()}

              {/* Business Advisor (Groq Engine) Card */}
              <div style={{
                marginTop: 'var(--space-3)',
                padding: 'var(--space-4)',
                borderRadius: 'var(--radius-md)',
                background: 'var(--color-bg-elevated)',
                border: '1px solid var(--color-separator)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-3)'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{
                      width: 28,
                      height: 28,
                      borderRadius: 8,
                      backgroundColor: 'rgba(16, 185, 129, 0.12)',
                      color: '#10b981',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}>
                      <Bot size={16} />
                    </div>
                    <h4 style={{ margin: 0, fontSize: 'var(--text-body)', fontWeight: 700 }}>
                      Business Advisor (Groq Engine)
                    </h4>
                    <span style={{ fontSize: '11px', background: 'var(--color-fill)', color: 'var(--color-label-secondary)', padding: '2px 8px', borderRadius: '6px', fontWeight: 600 }}>
                      Fast Tier (Free)
                    </span>
                  </div>
                  <a
                    href="https://console.groq.com/keys"
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: '12px', color: '#818cf8', textDecoration: 'none', display: 'flex', alignItems: 'center', gap: 4 }}
                  >
                    Get Free Groq API Key <ExternalLink size={12} />
                  </a>
                </div>

                <p style={{ margin: 0, fontSize: 'var(--text-footnote)', color: 'var(--color-label-secondary)', lineHeight: 1.4 }}>
                  Natural language sales analysis and menu intelligence in Dashboard &amp; Reports with zero rate-limit stress.
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px', alignItems: 'flex-end' }}>
                  <div>
                    <label className="form-label" style={{ fontSize: '12px', marginBottom: '6px' }}>Groq API Key</label>
                    <input
                      type="password"
                      className="form-input"
                      placeholder="gsk_..."
                      value={settings.groqApiKey || ''}
                      onChange={e => {
                        const val = e.target.value;
                        setSettings(s => ({ ...s, groqApiKey: val }));
                        saveLocalGroqApiKey(val);
                      }}
                      style={{ fontSize: '13px', padding: '9px 12px', minHeight: '40px', boxSizing: 'border-box' }}
                    />
                  </div>

                  <div>
                    <label className="form-label" style={{ fontSize: '12px', marginBottom: '6px' }}>Advisor AI Model</label>
                    <select
                      className="form-select"
                      value={settings.groqModel || 'openai/gpt-oss-20b'}
                      onChange={e => setSettings(s => ({ ...s, groqModel: e.target.value }))}
                      style={{ fontSize: '13px', padding: '9px 36px 9px 12px', minHeight: '40px', boxSizing: 'border-box' }}
                    >
                      <option value="openai/gpt-oss-20b">GPT OSS 20B (Recommended • Ultra Fast &amp; Free)</option>
                      <option value="qwen/qwen3.8-27b">Qwen 3.8 27B (High Precision • 128k context)</option>
                      <option value="openai/gpt-oss-120b">GPT OSS 120B (Deep Reasoning • Complex Strategy)</option>
                      <option value="plan-b-local">Plan B: Local Intelligence Engine (100% Offline)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* 4. Local-Only Storage Mode & Data Vault (Zero-Cloud Air-Gapped, Collapsible Accordion) */}
              {(() => {
                const offlineOpen = isWorkflowSectionOpen('offline-vault', ['offline', 'air-gapped', 'local storage', 'private sales', 'financials', 'data sovereignty', 'vault']);
                const vaultBadge = settings.localStorageOnly ? 'Offline Only' : settings.privateSalesMode ? 'Private Sales' : 'Cloud Sync';
                return (
              <div 
                className="card card-padded"
                style={{ 
                  borderLeft: settings.localStorageOnly ? '4px solid #38bdf8' : (settings.privateSalesMode ? '4px solid #10b981' : '1px solid var(--color-separator)'),
                  background: settings.localStorageOnly ? 'rgba(56, 189, 248, 0.03)' : (settings.privateSalesMode ? 'rgba(16, 185, 129, 0.03)' : 'var(--color-bg-elevated)'),
                  transition: 'all 0.2s ease',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: offlineOpen ? 'var(--space-4)' : 0,
                  padding: '14px 16px'
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleWorkflowSection('offline-vault')}
                  aria-expanded={offlineOpen}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    textAlign: 'left',
                    gap: 'var(--space-2)'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                    <HardDrive size={18} color={settings.localStorageOnly ? '#38bdf8' : 'var(--color-accent)'} />
                    <h3 className="text-title3" style={{ margin: 0, fontSize: '15px' }}>Offline &amp; Privacy Storage</h3>
                    <span style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-full)',
                      background: settings.localStorageOnly ? 'rgba(56, 189, 248, 0.15)' : settings.privateSalesMode ? 'rgba(16, 185, 129, 0.15)' : 'var(--color-bg-secondary)',
                      border: '1px solid var(--color-separator)',
                      color: settings.localStorageOnly ? '#38bdf8' : settings.privateSalesMode ? '#10b981' : 'var(--color-label-secondary)'
                    }}>
                      {vaultBadge}
                    </span>
                  </div>
                  <ChevronDown
                    size={18}
                    style={{
                      flexShrink: 0,
                      color: 'var(--color-label-secondary)',
                      transform: offlineOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                      transition: 'transform 140ms ease'
                    }}
                  />
                </button>

                {offlineOpen && (
                <>
                {/* Mode 1: Complete Air-Gapped Offline Mode */}
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                  <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                      <HardDrive size={18} color={settings.localStorageOnly ? '#38bdf8' : 'var(--color-accent)'} />
                      <h3 className="text-title3" style={{ margin: 0 }}>
                        Offline-Only Mode
                      </h3>
                      {settings.localStorageOnly && (
                        <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                          Active On Device
                        </span>
                      )}
                    </div>
                    <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                      Run everything locally on this device and LAN with zero internet or cloud sync.
                    </p>
                  </div>
                  <ToggleSwitch
                    id="toggle-local-storage-only"
                    checked={Boolean(settings.localStorageOnly)}
                    onChange={async e => {
                      const enable = e.target.checked;
                      updateField('localStorageOnly', enable);
                      
                      const updatedRest = { ...(restaurant || {}), localStorageOnly: enable };
                      useAuthStore.setState({ restaurant: updatedRest });
                      try {
                        if (typeof localStorage !== 'undefined' && restaurant?.id) {
                          localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(updatedRest));
                        }
                        if (typeof navigator !== 'undefined' && navigator.onLine && restaurant?.id) {
                          await updateDoc(doc(db, 'restaurants', restaurant.id), { localStorageOnly: enable });
                        }
                      } catch (err) {
                        console.warn('[Settings] Failed to save localStorageOnly directly:', err);
                      }

                      if (enable) {
                        toast.success('Complete Offline Mode activated! All data stays strictly on this device.');
                      } else {
                        const currentQueue = useOfflineQueueStore.getState().queue || [];
                        if (currentQueue.length > 0) {
                          const shouldSync = window.confirm(
                            `${currentQueue.length} pending local orders found in outbox. Upload to cloud now?`
                          );
                          if (shouldSync) {
                            toast('Uploading offline orders to cloud…', { icon: '☁️' });
                            useOfflineQueueStore.getState().processQueue().then(res => {
                              if (res?.syncedCount > 0) {
                                toast.success(`Successfully uploaded ${res.syncedCount} offline order${res.syncedCount > 1 ? 's' : ''}!`);
                              }
                            });
                          } else {
                            toast('Cloud sync mode re-enabled. Outbox orders remain available to sync anytime.');
                          }
                        } else {
                          toast('Cloud sync mode re-enabled.');
                        }
                      }
                    }}
                  />
                </div>

                {/* Mode 2: Private Sales Mode (Do Not Sync Sales & Transactions) */}
                <div style={{ 
                  display: 'flex', 
                  alignItems: 'flex-start', 
                  justifyContent: 'space-between', 
                  flexWrap: 'wrap', 
                  gap: 12,
                  paddingTop: 'var(--space-3)',
                  borderTop: '1px solid var(--color-separator)'
                }}>
                  <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                      <ShieldCheck size={18} color={settings.privateSalesMode ? '#10b981' : 'var(--color-accent)'} />
                      <h3 className="text-title3" style={{ margin: 0 }}>
                        Keep Sales Local Only
                      </h3>
                      {settings.privateSalesMode && (
                        <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.15)', color: '#10b981', border: '1px solid rgba(16, 185, 129, 0.3)' }}>
                          Sales Stay Local
                        </span>
                      )}
                    </div>
                    <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                      Sync menu, tables, and kitchen orders across devices, while <strong>sales totals and cash drawer records stay strictly on this device</strong>.
                    </p>
                  </div>
                  <ToggleSwitch
                    id="toggle-private-sales-mode"
                    checked={Boolean(settings.privateSalesMode)}
                    onChange={async e => {
                      const enable = e.target.checked;
                      updateField('privateSalesMode', enable);
                      
                      const updatedRest = { ...(restaurant || {}), privateSalesMode: enable };
                      useAuthStore.setState({ restaurant: updatedRest });
                      try {
                        if (typeof localStorage !== 'undefined' && restaurant?.id) {
                          localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(updatedRest));
                        }
                        if (typeof navigator !== 'undefined' && navigator.onLine && restaurant?.id) {
                          await updateDoc(doc(db, 'restaurants', restaurant.id), { privateSalesMode: enable });
                        }
                      } catch (err) {
                        console.warn('[Settings] Failed to save privateSalesMode directly:', err);
                      }

                      if (enable) {
                        toast.success('Private Sales Mode activated! Sales and revenue will not be sent to cloud.', { icon: '🛡️' });
                      } else {
                        toast('Standard cloud financial sync re-enabled.');
                      }
                    }}
                  />
                </div>

                {/* Storage Protection & Local Backup Utilities */}
                <div style={{ marginTop: 'var(--space-2)', paddingTop: 'var(--space-3)', borderTop: '1px solid var(--color-separator)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '12px', flexWrap: 'wrap' }}>
                      <span style={{ color: storageStatus?.persisted ? '#10b981' : '#f59e0b' }}>
                        {storageStatus?.persisted ? 'Protected' : 'Standard'}
                      </span>
                      <strong style={{ color: 'var(--color-label)' }}>Storage Protection:</strong>
                      <span style={{ color: storageStatus?.persisted ? '#10b981' : 'var(--color-label-secondary)', fontWeight: 600 }}>
                        {storageStatus?.persisted ? 'Protected (Eviction-Proof)' : 'Standard'}
                      </span>
                      {storageStatus?.usageFormatted && (
                        <span style={{ color: 'var(--color-label-tertiary)', fontSize: '11px' }}>
                          • {storageStatus.usageFormatted} used
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          const res = exportLocalStoreBackup(restaurant);
                          if (res.ok) {
                            toast.success(`Exported offline backup (${res.filename})`);
                          }
                        }}
                      >
                        <Download size={13} /> Export Local Backup (.json)
                      </button>
                      <label className="btn btn-secondary btn-xs" style={{ cursor: 'pointer', margin: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Upload size={13} /> Restore from Backup
                        <input
                          type="file"
                          accept=".json"
                          style={{ display: 'none' }}
                          onChange={e => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            const reader = new FileReader();
                            reader.onload = (event) => {
                              const res = restoreLocalStoreBackup(event.target.result);
                              if (res.ok) {
                                toast.success(`Restored ${res.restoredCount} records! Reloading...`);
                                setTimeout(() => window.location.reload(), 1200);
                              } else {
                                toast.error('Failed to restore backup: ' + res.error);
                              }
                            };
                            reader.readAsText(file);
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Sovereign Data Trust Banner (PetPooja Antidote) */}
                <div style={{
                  marginTop: 'var(--space-2)',
                  padding: 'var(--space-3) var(--space-4)',
                  borderRadius: 'var(--radius-md)',
                  background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.08) 0%, rgba(59, 130, 246, 0.05) 100%)',
                  border: '1px solid rgba(16, 185, 129, 0.25)',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 'var(--space-3)'
                }}>
                  <ShieldCheck size={20} color="#10b981" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <div style={{ fontSize: 'var(--text-footnote)', fontWeight: 700, color: 'var(--color-label-primary)' }}>
                      Your Data Stays Yours
                    </div>
                    <div style={{ fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', marginTop: 2, lineHeight: 1.4 }}>
                      Your sales, guest contacts, and recipes belong strictly to your business — never shared or sold.
                    </div>
                  </div>
                </div>
                </>
                )}
              </div>
                );
              })()}
          </>
        )}

          {/* Displays & TV Hub Tab */}
          {activeTab === 'displays' && (
            <>
              {/* Self-Service Touch Kiosk */}
              <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <Monitor size={18} color="var(--color-accent)" />
                      <h3 className="text-title3" style={{ margin: 0 }}>Self-Service Touch Kiosk</h3>
                    </div>
                    <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                      Run on tablets or standing touch displays for guest self-ordering with dynamic UPI QR and token ticketing.
                    </p>
                  </div>
                  <a 
                    href={`/kiosk/${restaurant?.id}`} 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="btn btn-primary btn-sm"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                  >
                    <ExternalLink size={13} />
                    <span>Launch Kiosk Screen</span>
                  </a>
                </div>

                {/* Minimal Kiosk URL Strip */}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '9px 12px',
                  background: 'var(--surface-subtle)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-default)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                      background: 'var(--surface-card)',
                      border: '1px solid var(--border-default)',
                      color: 'var(--text-primary)',
                      padding: '2px 7px',
                      borderRadius: 4,
                      flexShrink: 0
                    }}>
                      Kiosk URL
                    </span>
                    <span style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: '12.5px',
                      fontWeight: 500,
                      color: 'var(--text-primary)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }}>
                      {`${window.location.origin}/kiosk/${restaurant?.id}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    id="copy-kiosk-link-btn"
                    onClick={copyKioskLink}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}
                  >
                    {copiedKiosk ? <Check size={12} color="var(--color-green)" /> : <Copy size={12} />}
                    <span>{copiedKiosk ? 'Copied' : 'Copy Link'}</span>
                  </button>
                </div>

                {/* Configuration Controls (Organized 2-Column Grid) */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                  gap: 'var(--space-3) var(--space-4)'
                }}>
                  {/* Station Name */}
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      Kiosk Station Name
                    </label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. Ground Floor Kiosk, Station 1"
                      value={settings.kioskConfig?.stationName ?? ''}
                      onChange={e => updateField('kioskConfig.stationName', e.target.value)}
                      style={{ fontSize: '12.5px' }}
                    />
                    <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: 4, display: 'block' }}>
                      Identifies this kiosk terminal on kitchen tickets &amp; orders.
                    </span>
                  </div>

                  {/* Inactivity Timeout */}
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      Inactivity Reset Timer
                    </label>
                    <select
                      className="form-select"
                      value={settings.kioskConfig?.inactivityTimeout ?? 60}
                      onChange={e => updateField('kioskConfig.inactivityTimeout', Number(e.target.value))}
                      style={{ fontSize: '12.5px' }}
                    >
                      <option value={30}>30 Seconds (Fast Reset)</option>
                      <option value={60}>60 Seconds (Recommended)</option>
                      <option value={90}>90 Seconds (Relaxed)</option>
                      <option value={120}>120 Seconds (Extended)</option>
                    </select>
                    <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: 4, display: 'block' }}>
                      Resets to attract screen when left unattended.
                    </span>
                  </div>

                  {/* Payment Options */}
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      Allowed Payment Methods
                    </label>
                    <select
                      className="form-select"
                      value={settings.kioskConfig?.allowedPayment ?? 'both'}
                      onChange={e => updateField('kioskConfig.allowedPayment', e.target.value)}
                      style={{ fontSize: '12.5px' }}
                    >
                      <option value="both">Dynamic UPI QR &amp; Pay at Counter</option>
                      <option value="upi_only">UPI QR Only (100% Pre-paid)</option>
                      <option value="counter_only">Pay at Counter Only (Cashier)</option>
                    </select>
                    <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: 4, display: 'block' }}>
                      Payment choices presented at checkout.
                    </span>
                  </div>

                  {/* Allowed Dining Modes */}
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      Dining Format Choices
                    </label>
                    <select
                      className="form-select"
                      value={settings.kioskConfig?.allowedDining ?? 'both'}
                      onChange={e => updateField('kioskConfig.allowedDining', e.target.value)}
                      style={{ fontSize: '12.5px' }}
                    >
                      <option value="both">Both Dine-In &amp; Takeaway Choices</option>
                      <option value="dine-in">Dine-In Only (Eat Here)</option>
                      <option value="takeaway">Takeaway Only (Pack to go)</option>
                    </select>
                    <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: 4, display: 'block' }}>
                      Service format choices offered to guests.
                    </span>
                  </div>

                  {/* Kiosk Color Theme Palette */}
                  <div className="form-group" style={{ margin: 0 }}>
                    <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      Kiosk Visual Color Theme
                    </label>
                    <select
                      className="form-select"
                      value={settings.kioskConfig?.colorTheme ?? 'monochrome'}
                      onChange={e => updateField('kioskConfig.colorTheme', e.target.value)}
                      style={{ fontSize: '12.5px' }}
                    >
                      <option value="monochrome">Minimalist Black &amp; White (Universal / Recommended)</option>
                      <option value="crimson">Crimson Red (Pizza &amp; Fast-Casual)</option>
                      <option value="emerald">Emerald Mint (Cafe &amp; Organic)</option>
                      <option value="amber">Warm Artisan Amber (Bakery &amp; Coffee)</option>
                      <option value="indigo">Midnight Indigo (Modern Lounge &amp; Bar)</option>
                    </select>
                    <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: 4, display: 'block' }}>
                      Accent palette used across welcome screen, buttons, and checkout pills.
                    </span>
                  </div>
                </div>

                {/* Auto-Print Token Slip - Clean Integrated Switch Row */}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 16,
                  padding: '12px 14px',
                  background: 'var(--surface-subtle)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--border-default)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{
                      width: 32,
                      height: 32,
                      borderRadius: 'var(--radius-sm)',
                      background: 'rgba(16, 185, 129, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0
                    }}>
                      <Printer size={16} color="var(--color-accent)" />
                    </div>
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)' }}>
                        Auto-Print Token Slip
                      </div>
                      <div style={{ fontSize: '11.5px', color: 'var(--text-secondary)', marginTop: 2 }}>
                        Automatically cuts a physical token ticket if a thermal printer is attached.
                      </div>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={settings.kioskConfig?.autoPrintToken !== false}
                    onChange={val => updateField('kioskConfig.autoPrintToken', val)}
                  />
                </div>

                {/* Kiosk Hero Typography & Branding Section */}
                <div style={{
                  borderTop: '1px solid var(--border-default)',
                  paddingTop: 'var(--space-3)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--space-3)'
                }}>
                  <div>
                    <h4 style={{ fontSize: '13px', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
                      Kiosk Branding &amp; Screen Appearance
                    </h4>
                    <p style={{ margin: '2px 0 0 0', fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                      Customize the hero headline, subtitle, and logo displayed on the kiosk screen.
                    </p>
                  </div>

                  {/* Logo Source & Upload Row */}
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 14,
                    padding: '12px 14px',
                    background: 'var(--surface-subtle)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)'
                  }}>
                    <div style={{
                      width: 44,
                      height: 44,
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--surface-card)',
                      border: '1px solid var(--border-default)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                      flexShrink: 0
                    }}>
                      {(settings.kioskConfig?.logoUrl || settings.receiptConfig?.logoUrl || settings.logo) ? (
                        <img
                          src={settings.kioskConfig?.logoUrl || settings.receiptConfig?.logoUrl || settings.logo}
                          alt="Kiosk Logo"
                          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                        />
                      ) : (
                        <Store size={20} color="var(--text-muted)" />
                      )}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, flex: 1, minWidth: 160 }}>
                      <span style={{ fontSize: '12.5px', fontWeight: 600, color: 'var(--text-primary)' }}>
                        {settings.kioskConfig?.logoUrl ? 'Custom Kiosk Logo' : (settings.receiptConfig?.logoUrl || settings.logo ? 'Using Main Brand / Receipt Logo' : 'No Logo Uploaded')}
                      </span>
                      <span style={{ fontSize: '11.5px', color: 'var(--text-secondary)' }}>
                        Featured on the kiosk top navigation and attract screen.
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
                      <input
                        type="file"
                        id="settings-kiosk-logo-file"
                        accept="image/png, image/jpeg, image/webp, image/svg+xml"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = (ev) => {
                            updateField('kioskConfig.logoUrl', ev.target.result);
                            toast.success('Custom Kiosk logo updated!');
                          };
                          reader.readAsDataURL(file);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => document.getElementById('settings-kiosk-logo-file')?.click()}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                      >
                        <Upload size={12} />
                        <span>{settings.kioskConfig?.logoUrl ? 'Change Logo' : 'Upload Custom Logo'}</span>
                      </button>
                      {settings.kioskConfig?.logoUrl && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => {
                            updateField('kioskConfig.logoUrl', '');
                            toast.success('Reset to Receipt / Brand logo');
                          }}
                          style={{ color: 'var(--color-red)' }}
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Headline & Subtitle Inputs */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                    gap: 'var(--space-3)'
                  }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                        Hero Headline
                      </label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="DO YOU HAVE ANY ORDER TODAY?"
                        value={settings.kioskConfig?.headline ?? ''}
                        onChange={e => updateField('kioskConfig.headline', e.target.value)}
                        style={{ fontSize: '12.5px' }}
                      />
                    </div>

                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label" style={{ fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                        Hero Subtitle / Tagline
                      </label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="FRESHLY PREPARED. MADE FOR YOU TODAY."
                        value={settings.kioskConfig?.subtitle ?? ''}
                        onChange={e => updateField('kioskConfig.subtitle', e.target.value)}
                        style={{ fontSize: '12.5px' }}
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* QSR TV Token Display (Only when token mode is active) */}
              {(settings.modes ?? []).includes('token') && (
                <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                        <Tv size={18} color="var(--color-accent)" />
                        <h3 className="text-title3" style={{ margin: 0 }}>QSR Live Token TV Display</h3>
                      </div>
                      <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                        Open this URL on a TV or monitor in your waiting lounge or collection counter to show live preparing and ready tokens.
                      </p>
                    </div>
                    <a 
                      href={`/display/tokens/${restaurant?.id}`} 
                      target="_blank" 
                      rel="noopener noreferrer"
                      className="btn btn-primary btn-sm"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <ExternalLink size={13} />
                      <span>Open Screen</span>
                    </a>
                  </div>

                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '9px 12px',
                    background: 'var(--surface-subtle)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-default)'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <span style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        background: 'var(--surface-card)',
                        border: '1px solid var(--border-default)',
                        color: 'var(--text-primary)',
                        padding: '2px 7px',
                        borderRadius: 4,
                        flexShrink: 0
                      }}>
                        Display URL
                      </span>
                      <span style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '12.5px',
                        fontWeight: 500,
                        color: 'var(--text-primary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis'
                      }}>
                        {`${window.location.origin}/display/tokens/${restaurant?.id}`}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      id="copy-token-link-btn"
                      onClick={copyTokenDisplayLink}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}
                    >
                      {copiedToken ? <Check size={12} color="var(--color-green)" /> : <Copy size={12} />}
                      <span>{copiedToken ? 'Copied' : 'Copy Link'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* TV Poster Boards (Only when posters mode is active) */}
              {(settings.modes ?? []).includes('posters') && (
                <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <h3 className="text-title3" style={{ margin: 0, marginBottom: 4 }}>TV Digital Poster &amp; Menu Boards</h3>
                      <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                        Broadcast marketing offers, animated combo deals, and live menu boards onto smart TVs.
                      </p>
                    </div>
                    <a href="/admin/posters" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>Manage in Poster Studio</span>
                      <ArrowRight size={13} />
                    </a>
                  </div>

                  {slideshowList.length === 0 ? (
                    <div style={{ padding: 'var(--space-4)', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-md)', textAlign: 'center' }}>
                      <p className="text-secondary text-caption1" style={{ margin: 0 }}>
                        No TV Screen channels created yet. Go to <a href="/admin/posters" style={{ color: 'var(--color-accent)', fontWeight: 600 }}>TV Poster Boards</a> to design your first screen.
                      </p>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {slideshowList.map(s => (
                        <div
                          key={s.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 12,
                            padding: '9px 12px',
                            background: 'var(--surface-subtle)',
                            borderRadius: 'var(--radius-md)',
                            border: '1px solid var(--border-default)'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                            <span style={{
                              fontSize: '11px',
                              fontWeight: 700,
                              textTransform: 'uppercase',
                              letterSpacing: '0.04em',
                              background: 'var(--surface-card)',
                              border: '1px solid var(--border-default)',
                              color: 'var(--text-primary)',
                              padding: '2px 7px',
                              borderRadius: 4,
                              flexShrink: 0
                            }}>
                              {s.name}
                            </span>
                            <span style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: '12.5px',
                              fontWeight: 500,
                              color: 'var(--text-primary)',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis'
                            }}>
                              {`${window.location.origin}/display/slides/${restaurant?.id}/${s.id}`}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={() => copySlideshowLink(s.id)}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                            >
                              {copiedSlideshowId === s.id ? <Check size={12} color="var(--color-green)" /> : <Copy size={12} />}
                              <span>{copiedSlideshowId === s.id ? 'Copied' : 'Copy'}</span>
                            </button>
                            <a
                              href={`/display/slides/${restaurant?.id}/${s.id}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn btn-secondary btn-xs btn-icon"
                              title="Open on screen"
                              style={{ width: 28, height: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                            >
                              <ExternalLink size={12} />
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
          </>
        )}

          {/* Unified Kitchen, KDS & Printers Tab */}
          {activeTab === 'kitchen' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', maxWidth: 820 }}>
              <KitchenSettings
                settings={settings}
                updateField={updateField}
                onOpenPrinters={(station) => {
                  if (typeof station === 'string' && station.trim()) {
                    setPrinterForm({
                      id: crypto.randomUUID(),
                      name: `${station} Printer`,
                      type: 'kitchen',
                      mode: 'network',
                      paperSize: settings?.kitchenConfig?.paperSize || '80mm',
                      ipAddress: '',
                      drawerKick: false,
                      soundAlerts: settings?.kitchenConfig?.soundBuzzer ?? true,
                      categories: [],
                      stations: [station]
                    });
                    setActivePrinterIndex(-1);
                    setShowPrinterForm(true);
                  } else {
                    document.getElementById('printers-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                }}
              />

              {/* Printers & Cash Drawers */}
              <div id="printers-section" className="card card-padded">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-4)', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <h3 className="text-title3" style={{ margin: 0 }}>Printers &amp; Cash Drawers</h3>
                    <p className="text-secondary text-footnote" style={{ margin: '2px 0 0' }}>
                      Cashier receipt printers, kitchen station printers, and cash drawers.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleAddPrinter}
                    style={{ height: '34px', display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Plus size={15} /> Add Printer
                  </button>
                </div>

                {/* Per-Terminal Cashier Receipt Printer Selector (shown when >= 1 receipt printer exists) */}
                {(() => {
                  const receiptPrinters = (settings.peripheralConfig?.printers ?? []).filter(p => p.type === 'receipt');
                  if (receiptPrinters.length === 0) return null;
                  return (
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '10px',
                      padding: '10px 12px',
                      marginBottom: 'var(--space-3)',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-secondary)',
                      border: '1px solid var(--color-separator)'
                    }}>
                      <div>
                        <div style={{ fontSize: '12.5px', fontWeight: 700, color: 'var(--color-label-primary)' }}>
                          This Device&apos;s Cashier Printer
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--color-label-secondary)' }}>
                          For multi-counter setups, bind this POS screen to its own receipt printer.
                        </div>
                      </div>
                      <select
                        className="form-select"
                        value={terminalReceiptPrinterId}
                        onChange={e => {
                          const val = e.target.value;
                          setTerminalReceiptPrinterId(val);
                          setTerminalReceiptPrinterState(val);
                          toast.success(val === 'none' ? 'Auto-receipt printing disabled on this device' : val ? 'Cashier printer bound to this device' : 'Using default receipt printer');
                        }}
                        style={{ height: '32px', fontSize: '12px', width: 'auto', minWidth: 190 }}
                      >
                        <option value="">Auto (Default)</option>
                        {receiptPrinters.map(p => (
                          <option key={p.id} value={p.id}>
                            {p.name}{p.ipAddress ? ` (${p.ipAddress})` : ''}
                          </option>
                        ))}
                        <option value="none">None (Waiter / No Auto-Print)</option>
                      </select>
                    </div>
                  );
                })()}

                {/* Printers list */}
                {(!settings.peripheralConfig?.printers || settings.peripheralConfig.printers.length === 0) ? (
                  <div style={{
                    textAlign: 'center',
                    padding: 'var(--space-6) var(--space-4)',
                    background: 'var(--color-bg-secondary)',
                    borderRadius: 'var(--radius-lg)',
                    border: '1px dashed var(--color-separator)',
                    color: 'var(--color-label-tertiary)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '10px'
                  }}>
                    <Printer size={30} color="var(--color-label-quaternary)" />
                    <div style={{ fontWeight: 'var(--weight-semibold)', fontSize: '13px', color: 'var(--color-label-secondary)' }}>
                      No Printers Configured
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleAddPrinter}
                    >
                      Configure First Printer
                    </button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                    {settings.peripheralConfig.printers.map((printer, idx) => {
                      const modeLabel = printer.mode === 'network' ? `LAN: ${printer.ipAddress}` :
                                        printer.mode === 'browser' ? 'Browser Print' :
                                        printer.mode === 'bluetooth' ? 'Bluetooth' : 'USB / Serial';
                      const assignedStations = printer.stations && printer.stations.length > 0
                        ? printer.stations.join(', ')
                        : null;
                      const assignedCats = printer.categories && printer.categories.length > 0
                        ? categories.filter(c => printer.categories.includes(c.id)).map(c => c.name).join(', ')
                        : null;
                      const routeSummary = [assignedStations, assignedCats].filter(Boolean).join(' · ') || 'All Stations & Categories';

                      return (
                        <div
                          key={printer.id || idx}
                          style={{
                            padding: '12px 14px',
                            background: 'var(--color-bg-secondary)',
                            borderRadius: 'var(--radius-md)',
                            border: '1px solid var(--color-separator)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: '10px'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                            <div style={{
                              width: '36px',
                              height: '36px',
                              borderRadius: 'var(--radius-md)',
                              background: 'var(--color-accent-light)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: 'var(--color-accent)',
                              flexShrink: 0
                            }}>
                              <Printer size={17} />
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 'var(--weight-bold)', fontSize: '13.5px', color: 'var(--color-label-primary)' }}>
                                  {printer.name}
                                </span>
                                <span style={{
                                  fontSize: '10px',
                                  fontWeight: 'var(--weight-bold)',
                                  textTransform: 'uppercase',
                                  padding: '2px 7px',
                                  borderRadius: 'var(--radius-full)',
                                  background: printer.type === 'receipt' ? 'rgba(52, 199, 89, 0.12)' : 'rgba(0, 122, 255, 0.12)',
                                  color: printer.type === 'receipt' ? 'var(--color-success)' : 'var(--color-accent)'
                                }}>
                                  {printer.type === 'receipt' ? 'Receipt' : 'Kitchen KOT'}
                                </span>
                                <span style={{
                                  fontSize: '10px',
                                  fontWeight: 600,
                                  padding: '2px 7px',
                                  borderRadius: 'var(--radius-full)',
                                  background: 'var(--color-bg-tertiary)',
                                  color: 'var(--color-label-secondary)'
                                }}>
                                  {printer.paperSize === '58mm' ? '58mm' : printer.paperSize === 'a4' ? 'A4' : '80mm'}
                                </span>
                              </div>
                              <div style={{ fontSize: '11.5px', color: 'var(--color-label-secondary)', marginTop: '2px' }}>
                                {modeLabel}{printer.drawerKick ? ' · Cash Drawer' : ''}{printer.soundAlerts ? ' · Buzzer' : ''}
                              </div>
                              {printer.type === 'kitchen' && (
                                <div style={{ fontSize: '11px', color: 'var(--color-label-tertiary)', marginTop: '2px' }}>
                                  Routes: <strong style={{ color: 'var(--color-label-secondary)' }}>{routeSummary}</strong>
                                </div>
                              )}
                            </div>
                          </div>

                          <div style={{ display: 'flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => {
                                toast.success(`Sending test print to ${printer.name}...`);
                                const testOrder = {
                                  id: 'TEST-' + Math.floor(1000 + Math.random() * 9000),
                                  type: printer.type === 'kitchen' ? 'dine-in' : 'takeaway',
                                  tableName: 'T1',
                                  token: '99',
                                  subtotal: 350,
                                  total: 350,
                                  paymentMethod: 'cash'
                                };
                                const testItems = [
                                  { name: 'Test Sample Burger', qty: 1, price: 250 },
                                  { name: 'Iced Lemonade', qty: 1, price: 100 }
                                ];
                                if (printer.type === 'kitchen') {
                                  printSingleKitchenTicket({
                                    restaurant: settings,
                                    order: testOrder,
                                    items: testItems,
                                    staffName: 'Admin',
                                    printerId: printer.id
                                  });
                                } else {
                                  printReceiptSingle({
                                    restaurant: settings,
                                    order: testOrder,
                                    items: testItems,
                                    staffName: 'Admin',
                                    printer
                                  });
                                }
                              }}
                              style={{ padding: '0 10px', height: '30px', fontSize: '11.5px' }}
                            >
                              Test Print
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-icon"
                              onClick={() => handleEditPrinter(idx, printer)}
                              style={{ width: '30px', height: '30px' }}
                              title="Edit printer"
                            >
                              <Edit2 size={13} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-icon"
                              onClick={() => handleDeletePrinter(idx)}
                              style={{ width: '30px', height: '30px', color: 'var(--color-red)' }}
                              title="Remove printer"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Receipt Designer Tab */}
          {activeTab === 'receipts' && (
            <ReceiptDesigner settings={settings} updateField={updateField} />
          )}

          {/* Offers, BOGO & Deals Tab */}
          {activeTab === 'promotions' && (
            <OffersManagerSettings
              restaurant={restaurant}
              currency={settings.currency || 'INR'}
            />
          )}

          {/* Taxes & Payments Tab */}
          {activeTab === 'tax-pay' && (
            <>
              {/* Tax Config */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{marginBottom:'var(--space-4)'}}>Tax (GST / VAT)</h3>
                <div style={{ display:'flex', flexDirection:'column', gap:'var(--space-4)' }}>
                  <div className="form-group">
                    <label className="form-label">Tax Type</label>
                    <select id="tax-type-select" className="form-select" value={settings.taxConfig?.type??'none'} onChange={e=>updateField('taxConfig.type',e.target.value)}>
                      {TAX_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
                    </select>
                  </div>
                  {settings.taxConfig?.type !== 'none' && (
                    <div className="form-group">
                      <label className="form-label">Tax Calculation Mode</label>
                      <select 
                        id="tax-mode-select" 
                        className="form-select" 
                        value={settings.taxConfig?.mode ?? 'exclusive'} 
                        onChange={e => updateField('taxConfig.mode', e.target.value)}
                      >
                        <option value="exclusive">Tax Exclusive (Added on top of menu prices)</option>
                        <option value="inclusive">Tax Inclusive (Included inside menu prices)</option>
                      </select>
                      <span className="text-secondary text-caption2" style={{ marginTop: '4px', display: 'block' }}>
                        In inclusive mode, items are sold at the displayed price and tax is separated automatically on bills.
                      </span>
                    </div>
                  )}
                  {settings.taxConfig?.type === 'gst' && (
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'var(--space-3)' }}>
                      <div className="form-group">
                        <label className="form-label">CGST %</label>
                        <input id="cgst-input" className="form-input" type="number" min={0} max={50} step={0.5} value={settings.taxConfig?.cgst??9} onChange={e=>updateField('taxConfig.cgst',parseFloat(e.target.value))} />
                      </div>
                      <div className="form-group">
                        <label className="form-label">SGST %</label>
                        <input id="sgst-input" className="form-input" type="number" min={0} max={50} step={0.5} value={settings.taxConfig?.sgst??9} onChange={e=>updateField('taxConfig.sgst',parseFloat(e.target.value))} />
                      </div>
                    </div>
                  )}
                  {['vat','flat'].includes(settings.taxConfig?.type) && (
                    <div className="form-group">
                      <label className="form-label">Rate %</label>
                      <input id="tax-rate-input" className="form-input" type="number" min={0} max={50} step={0.5} value={settings.taxConfig?.rate??5} onChange={e=>updateField('taxConfig.rate',parseFloat(e.target.value))} />
                    </div>
                  )}
                  {settings.taxConfig?.type !== 'none' && (
                    <div className="form-group">
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <label className="form-label" style={{ margin: 0 }}>Takeaway Reduced Rate % (Optional)</label>
                        <span className="text-secondary text-caption2">UK / Germany / EU</span>
                      </div>
                      <input 
                        id="takeaway-rate-input" 
                        className="form-input" 
                        type="number" 
                        min={0} 
                        max={50} 
                        step={0.5} 
                        placeholder="Leave blank to use standard rate" 
                        value={settings.taxConfig?.takeawayRate ?? ''} 
                        onChange={e => updateField('taxConfig.takeawayRate', e.target.value === '' ? '' : parseFloat(e.target.value))} 
                      />
                      <span className="text-secondary text-caption2" style={{ marginTop: '4px', display: 'block' }}>
                        Special reduced rate automatically applied whenever an order is marked as Takeaway.
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Interactive Tax Calculation Sandbox */}
              <TaxCalculatorHelper
                taxConfig={settings.taxConfig}
                currency={settings.currency || 'INR'}
                onSelectMode={(mode) => updateField('taxConfig.mode', mode)}
              />

              {/* Service Charge & Gratuity */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{marginBottom:'var(--space-2)'}}>Service Charge</h3>
                <p className="text-secondary text-footnote" style={{marginBottom:'var(--space-4)'}}>
                  Optional percentage added automatically to dine-in bills.
                </p>
                <div style={{ display:'flex', flexDirection:'column', gap:'var(--space-4)' }}>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Service Charge Rate %</label>
                      <input
                        id="service-charge-rate-input"
                        className="form-input"
                        type="number"
                        min={0}
                        max={30}
                        step={0.5}
                        value={settings.serviceChargeRate ?? 0}
                        onChange={e => updateField('serviceChargeRate', parseFloat(e.target.value) || 0)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Apply Tax on Service Charge</label>
                      <select
                        id="service-charge-taxable-select"
                        className="form-select"
                        value={settings.serviceChargeTaxable ?? 'no'}
                        onChange={e => updateField('serviceChargeTaxable', e.target.value)}
                      >
                        <option value="no">No (added post-tax)</option>
                        <option value="yes">Yes (added pre-tax)</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              {/* Cash Management Shift Mode & Business Day Reset */}
              <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                <div>
                  <h3 className="text-title3" style={{ marginBottom: 'var(--space-1)' }}>Cash Drawer &amp; Shifts</h3>
                  <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                    Choose who counts the cash drawer and when your sales day resets.
                  </p>
                </div>

                {/* 1. Who tracks the cash */}
                <div>
                  <label className="form-label" style={{ marginBottom: 8, display: 'block' }}>Who Tracks the Cash?</label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 10 }}>
                    {[
                      {
                        value: 'global',
                        title: 'One Shared Drawer',
                        desc: 'All staff share one main till for the whole shift (best for 1 counter).'
                      },
                      {
                        value: 'staff',
                        title: 'Separate Drawer per Cashier',
                        desc: 'Each cashier opens, counts, and settles their own cash float.'
                      }
                    ].map(opt => {
                      const active = (settings.shiftMode || 'global') === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => updateField('shiftMode', opt.value)}
                          style={{
                            textAlign: 'left',
                            padding: '12px 14px',
                            borderRadius: 10,
                            cursor: 'pointer',
                            border: `1.5px solid ${active ? 'var(--accent, #2563eb)' : 'var(--border, var(--color-separator))'}`,
                            background: active ? 'color-mix(in srgb, var(--accent, #2563eb) 10%, transparent)' : 'var(--color-bg-secondary)',
                            transition: 'all 0.15s ease'
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                            <span style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--color-label)' }}>{opt.title}</span>
                            {active && <Check size={15} color="var(--accent-text, #2563eb)" strokeWidth={2.5} />}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', lineHeight: 1.4 }}>{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Blind Closeout Security Toggle */}
                <div style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                  padding: '12px 14px', borderRadius: 10,
                  background: 'var(--color-bg-secondary)', border: '1px solid var(--border, var(--color-separator))'
                }}>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--color-label)' }}>
                      Blind Closeout (Hide Expected Cash)
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                      Cashiers count physical cash without seeing expected drawer total first. Managers still see full variance.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={Boolean(settings.blindCloseShift)}
                    onChange={val => updateField('blindCloseShift', val)}
                    ariaLabel="Blind Closeout (Hide Expected Cash)"
                  />
                </div>

                {/* 3. When Does Your Business Day Reset */}
                <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-4)' }}>
                  <label className="form-label" style={{ marginBottom: 4, display: 'block' }}>
                    When Does Your Business Day Reset?
                  </label>
                  <p className="text-secondary text-caption2" style={{ margin: '0 0 10px' }}>
                    Pick a time after closing so late-night orders after midnight stay in the same evening&apos;s sales.
                  </p>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                    {[
                      { hour: 0, label: 'Midnight (12 AM)' },
                      { hour: 3, label: '3:00 AM' },
                      { hour: 4, label: '4:00 AM (Default)' }
                    ].map(preset => {
                      const currentHour = settings.businessDayCutoffHour ?? 4;
                      const isSelected = currentHour === preset.hour;
                      return (
                        <button
                          key={preset.hour}
                          type="button"
                          onClick={() => updateField('businessDayCutoffHour', preset.hour)}
                          style={{
                            padding: '6px 12px',
                            borderRadius: 8,
                            fontSize: 12,
                            fontWeight: isSelected ? 700 : 600,
                            cursor: 'pointer',
                            border: `1px solid ${isSelected ? 'var(--accent, #2563eb)' : 'var(--border, var(--color-separator))'}`,
                            background: isSelected ? 'color-mix(in srgb, var(--accent, #2563eb) 12%, transparent)' : 'var(--color-bg-secondary)',
                            color: isSelected ? 'var(--accent-text, #2563eb)' : 'var(--color-label-secondary)'
                          }}
                        >
                          {preset.label}
                        </button>
                      );
                    })}

                    <select
                      id="settings-business-day-cutoff"
                      className="form-select"
                      style={{ width: 'auto', minWidth: 190, height: 34, fontSize: 12.5 }}
                      value={settings.businessDayCutoffHour ?? 4}
                      onChange={e => updateField('businessDayCutoffHour', Number(e.target.value))}
                    >
                      <option value={0}>12:00 AM (Standard calendar day)</option>
                      <option value={1}>1:00 AM</option>
                      <option value={2}>2:00 AM</option>
                      <option value={3}>3:00 AM</option>
                      <option value={4}>4:00 AM (Default)</option>
                      <option value={5}>5:00 AM (Late night)</option>
                      <option value={6}>6:00 AM (Late night)</option>
                      <option value={7}>7:00 AM</option>
                      <option value={8}>8:00 AM</option>
                    </select>
                  </div>

                  {/* Live Plain-English Preview */}
                  {(() => {
                    const cutoff = settings.businessDayCutoffHour ?? 4;
                    const cutoffLabel = formatCutoffHourLabel(cutoff);
                    const exampleHour = cutoff > 1 ? `${cutoff - 1}:30 AM` : '12:30 AM';
                    return (
                      <div style={{
                        padding: '9px 12px',
                        borderRadius: 8,
                        background: 'var(--color-bg-secondary)',
                        border: '1px solid var(--border, var(--color-separator))',
                        fontSize: 12,
                        color: 'var(--color-label-secondary)',
                        lineHeight: 1.45
                      }}>
                        {cutoff === 0 ? (
                          <>Orders split strictly at <strong style={{ color: 'var(--color-label)' }}>12:00 AM Midnight</strong> across Dashboard, Reports, and Transactions.</>
                        ) : (
                          <>Example: An order at <strong style={{ color: 'var(--color-label)' }}>{exampleHour}</strong> counts toward <strong style={{ color: 'var(--color-label)' }}>yesterday&apos;s evening sales</strong>. Your new day starts at <strong style={{ color: 'var(--color-label)' }}>{cutoffLabel}</strong>.</>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Multi-Provider Smart Payment Terminal & EDC Hardware */}
              <div className="card card-padded">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-2)' }}>
                  <h3 className="text-title3" style={{ margin: 0 }}>Card Machines (EDC)</h3>
                  <span className={`badge ${settings.terminalConfig?.enabled ? 'badge-success' : 'badge-neutral'}`}>
                    {settings.terminalConfig?.enabled ? 'Hardware Active' : 'Manual Mode'}
                  </span>
                </div>
                <p className="text-secondary text-footnote" style={{ marginBottom: 'var(--space-4)' }}>
                  Pair card swipe terminals and Android EDC devices to accept cards and dynamic UPI QR directly from POS.
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  {/* Enable Hardware Toggle */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: 'var(--space-3)', background: 'var(--color-bg-secondary, rgba(255,255,255,0.03))', borderRadius: 'var(--radius-md, 8px)' }}>
                    <div>
                      <div style={{ fontWeight: 600, fontSize: 14 }}>Enable Smart Terminal Integration</div>
                      <div className="text-secondary text-caption2">Auto-push bill amount to physical card reader and sync payment status</div>
                    </div>
                    <ToggleSwitch
                      id="settings-terminal-enabled"
                      checked={Boolean(settings.terminalConfig?.enabled)}
                      onChange={e => updateField('terminalConfig.enabled', e.target.checked)}
                    />
                  </div>

                  {/* Provider Selector */}
                  <div className="form-group">
                    <label className="form-label">Payment Terminal Provider</label>
                    <select
                      id="settings-terminal-provider"
                      className="form-select"
                      value={settings.terminalConfig?.provider || 'manual'}
                      onChange={e => {
                        const prov = e.target.value;
                        updateField('terminalConfig.provider', prov);
                        if (prov !== 'manual') {
                          updateField('terminalConfig.enabled', true);
                        }
                      }}
                    >
                      {TERMINAL_PROVIDERS.map(p => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <span className="text-secondary text-caption2" style={{ marginTop: '4px', display: 'block' }}>
                      {TERMINAL_PROVIDERS.find(p => p.id === (settings.terminalConfig?.provider || 'manual'))?.description}
                    </span>
                  </div>

                  {/* Provider Specific Configuration Fields */}
                  {settings.terminalConfig?.provider === 'paytm' && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)' }}>
                      <div className="form-group">
                        <label className="form-label">Paytm Merchant ID (MID)</label>
                        <input
                          id="settings-paytm-mid"
                          className="form-input"
                          placeholder="e.g. 2168200000000000"
                          value={settings.terminalConfig?.merchantId ?? ''}
                          onChange={e => updateField('terminalConfig.merchantId', e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Terminal ID (TID / POS ID)</label>
                        <input
                          id="settings-paytm-tid"
                          className="form-input"
                          placeholder="e.g. 82910401"
                          value={settings.terminalConfig?.terminalId ?? ''}
                          onChange={e => updateField('terminalConfig.terminalId', e.target.value)}
                        />
                      </div>
                      <div className="form-group" style={{ gridColumn: '1 / -1' }}>
                        <label className="form-label">Paytm Merchant Key / Auth Token (Optional)</label>
                        <input
                          id="settings-paytm-key"
                          type="password"
                          className="form-input"
                          placeholder="••••••••••••••••"
                          value={settings.terminalConfig?.apiKey ?? ''}
                          onChange={e => updateField('terminalConfig.apiKey', e.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'pinelabs' && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)' }}>
                      <div className="form-group">
                        <label className="form-label">Pine Labs Merchant ID</label>
                        <input
                          id="settings-pinelabs-mid"
                          className="form-input"
                          placeholder="e.g. 109283"
                          value={settings.terminalConfig?.merchantId ?? ''}
                          onChange={e => updateField('terminalConfig.merchantId', e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">POS Device ID</label>
                        <input
                          id="settings-pinelabs-posid"
                          className="form-input"
                          placeholder="e.g. POS-COUNTER-1"
                          value={settings.terminalConfig?.terminalId ?? ''}
                          onChange={e => updateField('terminalConfig.terminalId', e.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'razorpay_pos' && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)' }}>
                      <div className="form-group">
                        <label className="form-label">Razorpay Key ID</label>
                        <input
                          id="settings-rzp-key"
                          className="form-input"
                          placeholder="rzp_live_..."
                          value={settings.terminalConfig?.keyId ?? ''}
                          onChange={e => updateField('terminalConfig.keyId', e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Device Serial Number</label>
                        <input
                          id="settings-rzp-serial"
                          className="form-input"
                          placeholder="e.g. RZP-EDC-9012"
                          value={settings.terminalConfig?.terminalId ?? ''}
                          onChange={e => updateField('terminalConfig.terminalId', e.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'stripe' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                      <div className="form-group">
                        <label className="form-label">Stripe Publishable Key</label>
                        <input
                          id="settings-stripe-publishable-key"
                          className="form-input"
                          type="password"
                          placeholder="pk_test_..."
                          value={settings.terminalConfig?.publishableKey || settings.stripePublishableKey || ''}
                          onChange={e => {
                            updateField('terminalConfig.publishableKey', e.target.value);
                            updateField('stripePublishableKey', e.target.value);
                          }}
                        />
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                        <div className="form-group">
                          <label className="form-label">Stripe Location ID</label>
                          <input
                            id="settings-stripe-location-id"
                            className="form-input"
                            placeholder="tmpl_..."
                            value={settings.terminalConfig?.locationId || settings.stripeLocationId || ''}
                            onChange={e => {
                              updateField('terminalConfig.locationId', e.target.value);
                              updateField('stripeLocationId', e.target.value);
                            }}
                          />
                        </div>
                        <div className="form-group">
                          <label className="form-label">Stripe Reader ID</label>
                          <input
                            id="settings-stripe-reader-id"
                            className="form-input"
                            placeholder="e.g. reader_..."
                            value={settings.terminalConfig?.readerId || settings.terminalConfig?.terminalId || settings.stripeReaderId || ''}
                            onChange={e => {
                              updateField('terminalConfig.readerId', e.target.value);
                              updateField('terminalConfig.terminalId', e.target.value);
                              updateField('stripeReaderId', e.target.value);
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'pax' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                      <div style={{ padding: 'var(--space-3)', background: 'rgba(56, 189, 248, 0.08)', borderRadius: 'var(--radius-md, 8px)', border: '1px solid rgba(56, 189, 248, 0.2)' }}>
                        <div style={{ fontSize: 13, color: '#38bdf8', fontWeight: 600 }}>Pax A920 / A35 Smart POS (GCC & Global)</div>
                        <div className="text-secondary text-caption2" style={{ marginTop: 2 }}>
                          Standard across Qatar (QAR), UAE (AED), Saudi Arabia, and Europe. Automatically wakes up the Pax screen with the exact bill amount via POSLink protocol.
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 'var(--space-3)' }}>
                        <div>
                          <label className="text-caption font-semibold" style={{ display: 'block', marginBottom: 4 }}>Pax Terminal IP Address</label>
                          <input
                            type="text"
                            className="input input-sm"
                            style={{ width: '100%' }}
                            placeholder="e.g. 192.168.1.150"
                            value={settings.terminalConfig?.terminalIp ?? ''}
                            onChange={e => updateField('terminalConfig.terminalIp', e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="text-caption font-semibold" style={{ display: 'block', marginBottom: 4 }}>POSLink Port</label>
                          <input
                            type="number"
                            className="input input-sm"
                            style={{ width: '100%' }}
                            placeholder="10009"
                            value={settings.terminalConfig?.terminalPort ?? 10009}
                            onChange={e => updateField('terminalConfig.terminalPort', Number(e.target.value))}
                          />
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                        <div>
                          <label className="text-caption font-semibold" style={{ display: 'block', marginBottom: 4 }}>Terminal ID (TID)</label>
                          <input
                            type="text"
                            className="input input-sm"
                            style={{ width: '100%' }}
                            placeholder="e.g. PAX-A920-01"
                            value={settings.terminalConfig?.terminalId ?? ''}
                            onChange={e => updateField('terminalConfig.terminalId', e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="text-caption font-semibold" style={{ display: 'block', marginBottom: 4 }}>ECR Terminal Identifier</label>
                          <input
                            type="text"
                            className="input input-sm"
                            style={{ width: '100%' }}
                            placeholder="KIWI_POS_01"
                            value={settings.terminalConfig?.ecrId ?? 'KIWI_POS_01'}
                            onChange={e => updateField('terminalConfig.ecrId', e.target.value)}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'adyen' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                      <div style={{ padding: 'var(--space-3)', background: 'rgba(16, 185, 129, 0.08)', borderRadius: 'var(--radius-md, 8px)', border: '1px solid rgba(16, 185, 129, 0.2)' }}>
                        <div style={{ fontSize: 13, color: '#10b981', fontWeight: 600 }}>Adyen Cloud Smart Terminal</div>
                        <div className="text-secondary text-caption2" style={{ marginTop: 2 }}>
                          Cloud Terminal API triggers Adyen Smart Terminals (Castles Saturn, S1F2, e285) worldwide with zero local server setup.
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                        <div>
                          <label className="text-caption font-semibold" style={{ display: 'block', marginBottom: 4 }}>Adyen Merchant Account</label>
                          <input
                            type="text"
                            className="input input-sm"
                            style={{ width: '100%' }}
                            placeholder="e.g. MyRestaurantPOS"
                            value={settings.terminalConfig?.merchantAccount ?? ''}
                            onChange={e => updateField('terminalConfig.merchantAccount', e.target.value)}
                          />
                        </div>
                        <div>
                          <label className="text-caption font-semibold" style={{ display: 'block', marginBottom: 4 }}>Terminal POIID (Reader ID)</label>
                          <input
                            type="text"
                            className="input input-sm"
                            style={{ width: '100%' }}
                            placeholder="e.g. V400m-123456789"
                            value={settings.terminalConfig?.terminalId ?? ''}
                            onChange={e => updateField('terminalConfig.terminalId', e.target.value)}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'manual' && (
                    <div style={{ padding: 'var(--space-3)', background: 'rgba(59, 130, 246, 0.08)', borderRadius: 'var(--radius-md, 8px)', border: '1px solid rgba(59, 130, 246, 0.2)' }}>
                      <div style={{ fontSize: 13, color: '#93c5fd', fontWeight: 600 }}>Standalone Bank Machine Mode Active</div>
                      <div className="text-secondary text-caption2" style={{ marginTop: 2 }}>
                        No hardware API required. Cashier enters amount directly on their bank swipe machine. DineOS records card and UPI sales with manual authorization numbers.
                      </div>
                    </div>
                  )}

                  {settings.terminalConfig?.provider === 'simulator' && (
                    <div style={{ padding: 'var(--space-3)', background: 'rgba(16, 185, 129, 0.08)', borderRadius: 'var(--radius-md, 8px)', border: '1px solid rgba(16, 185, 129, 0.2)' }}>
                      <div style={{ fontSize: 13, color: '#6ee7b7', fontWeight: 600 }}>Terminal Simulator Active</div>
                      <div className="text-secondary text-caption2" style={{ marginTop: 2 }}>
                        Enables realistic interactive testing in POS checkout. Staff can simulate card tap, chip insert, UPI scan, and decline without any real payment charges.
                      </div>
                    </div>
                  )}

                  {/* Actions & Diagnostic Connection Test */}
                  <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-2)', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={async () => {
                        const config = settings.terminalConfig || { provider: 'manual' };
                        const adapter = getTerminalAdapter(config);
                        try {
                          const res = await adapter.testConnection();
                          if (res.success) {
                            toast.success(`[${adapter.provider.toUpperCase()}] ${res.message}`);
                          } else {
                            toast.error(`[${adapter.provider.toUpperCase()}] ${res.message}`);
                          }
                        } catch (err) {
                          toast.error(`Connection check failed: ${err.message}`);
                        }
                      }}
                    >
                      Test Terminal Connection / Diagnostics
                    </button>
                  </div>
                </div>
              </div>

              {/* UPI Payment Gateway */}
              <div className="card card-padded">
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-3)', marginBottom: 'var(--space-4)' }}>
                  <div>
                    <h3 className="text-title3" style={{ marginBottom: 'var(--space-1)' }}>UPI Payment Gateway</h3>
                    <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                      Configure Merchant details to collect instant zero-fee payments via dynamic UPI QR codes.
                    </p>
                  </div>
                  <ToggleSwitch
                    id="toggle-upi-enabled"
                    checked={settings.upiConfig?.enabled !== false}
                    onChange={async (e) => {
                      const enable = e.target.checked;
                      updateField('upiConfig.enabled', enable);
                      const nextUpiConfig = { ...(restaurant?.upiConfig || {}), enabled: enable };
                      const updatedRest = { ...(restaurant || {}), upiConfig: nextUpiConfig };
                      useAuthStore.setState({ restaurant: updatedRest });
                      try {
                        if (typeof localStorage !== 'undefined' && restaurant?.id) {
                          localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(updatedRest));
                        }
                        if (!settings.localStorageOnly && typeof navigator !== 'undefined' && navigator.onLine) {
                          await updateDoc(doc(db, 'restaurants', restaurant.id), { 'upiConfig.enabled': enable });
                        }
                      } catch (err) {
                        console.warn('[Settings] Failed to save upiConfig.enabled:', err);
                      }
                      toast.success(enable ? 'Dynamic UPI QR enabled' : 'Dynamic UPI QR disabled (using counter QR)');
                    }}
                  />
                </div>
                <div style={{ display:'flex', flexDirection:'column', gap:'var(--space-4)', opacity: settings.upiConfig?.enabled === false ? 0.55 : 1 }}>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Merchant UPI VPA ID</label>
                      <input
                        id="settings-upi-vpa"
                        className="form-input"
                        placeholder="e.g. merchant@upi"
                        value={settings.upiConfig?.vpa ?? ''}
                        onChange={e => updateField('upiConfig.vpa', e.target.value)}
                        onBlur={e => updateField('upiConfig.vpa', e.target.value.trim())}
                      />
                    </div>
                    
                    <div className="form-group">
                      <label className="form-label">Merchant Display Name</label>
                      <input
                        id="settings-upi-name"
                        className="form-input"
                        placeholder="e.g. DineOS India"
                        value={settings.upiConfig?.name ?? ''}
                        onChange={e => updateField('upiConfig.name', e.target.value)}
                        onBlur={e => updateField('upiConfig.name', e.target.value.trim())}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-2)', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        const vpa = (settings.upiConfig?.vpa || '').trim();
                        if (!vpa) {
                          toast.error('Please configure a Merchant UPI VPA ID first!');
                          return;
                        }
                        const upiRegex = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z0-9.-]{2,64}$/;
                        if (!upiRegex.test(vpa)) {
                          toast.error('Invalid UPI VPA ID format (must contain @ and valid handles like merchant@upi)');
                          return;
                        }
                        updateField('upiConfig.vpa', vpa);
                        toast.success('UPI configuration format is valid!');
                      }}
                    >
                      Validate UPI VPA ID Format
                    </button>
                    {Boolean(settings.upiConfig?.vpa?.trim()) && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ color: '#ef4444' }}
                        onClick={async () => {
                          updateField('upiConfig.vpa', '');
                          const nextUpiConfig = { ...(restaurant?.upiConfig || {}), vpa: '' };
                          const updatedRest = { ...(restaurant || {}), upiConfig: nextUpiConfig };
                          useAuthStore.setState({ restaurant: updatedRest });
                          try {
                            if (typeof localStorage !== 'undefined' && restaurant?.id) {
                              localStorage.setItem(`dineos_cached_settings_${restaurant.id}`, JSON.stringify(updatedRest));
                            }
                            if (!settings.localStorageOnly && typeof navigator !== 'undefined' && navigator.onLine) {
                              await updateDoc(doc(db, 'restaurants', restaurant.id), { 'upiConfig.vpa': '' });
                            }
                          } catch (err) {
                            console.warn('[Settings] Failed to clear upiConfig.vpa:', err);
                          }
                          toast.success('UPI VPA ID cleared');
                        }}
                      >
                        Clear VPA
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Online & Delivery Tab */}
          {activeTab === 'online-del' && (
            <>
              {/* Online Order Link */}
              {(settings.modes??[]).includes('online') ? (
                <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  <div>
                    <h3 className="text-title3" style={{marginBottom:'var(--space-2)'}}>Online Order Page</h3>
                    <p className="text-secondary text-footnote">
                      Share this link with customers to let them order online
                    </p>
                  </div>
                  <div style={{ display:'flex', gap:'var(--space-3)', alignItems:'center' }}>
                    <input
                      className="form-input"
                      readOnly
                      value={`${window.location.origin}/order/${settings.slug || restaurant?.id}`}
                      style={{ fontFamily:'var(--font-mono)', fontSize:'var(--text-footnote)', background:'var(--color-bg-secondary)' }}
                    />
                    <button className="btn btn-primary" id="copy-order-link-btn" onClick={copyOrderLink}>
                      {copied ? <Check size={16}/> : <Copy size={16}/>}
                      {copied ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                  <p className="text-secondary text-caption2" style={{marginTop:'calc(-1 * var(--space-2))'}}>
                    QR code — print this page or use a QR generator with the link above
                  </p>

                  <div style={{ display:'flex', flexDirection:'column', gap:'var(--space-4)', borderTop:'1px solid var(--color-separator)', paddingTop:'var(--space-4)' }}>
                    <h4 style={{ fontWeight:'var(--weight-semibold)', fontSize:'var(--text-subhead)', color:'var(--color-label)', marginBottom: -4 }}>Branding & Setup</h4>
                    
                    <div className="form-group">
                      <label className="form-label">Custom URL Slug</label>
                      <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                        <span style={{ fontSize:'var(--text-footnote)', color:'var(--color-label-secondary)', whiteSpace:'nowrap' }}>/order/</span>
                        <input
                          id="settings-slug"
                          className="form-input"
                          placeholder="e.g. my-cafe-name"
                          value={settings.slug ?? ''}
                          onChange={e => updateField('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-_]/g, ''))}
                        />
                      </div>
                      <span className="text-secondary text-caption2">Only lowercase letters, numbers, hyphens, and underscores are allowed.</span>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Restaurant Description</label>
                      <textarea
                        id="settings-online-desc"
                        className="form-input"
                        placeholder="Brief description of your restaurant, tagline, or opening hours..."
                        value={settings.onlineDescription ?? ''}
                        onChange={e => updateField('onlineDescription', e.target.value)}
                        style={{ minHeight: 80, fontFamily: 'inherit', resize: 'vertical' }}
                      />
                    </div>

                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'var(--space-3)' }}>
                      <div className="form-group">
                        <label className="form-label">Logo Image URL</label>
                        <input
                          id="settings-online-logo"
                          className="form-input"
                          placeholder="https://example.com/logo.png"
                          value={settings.onlineLogo ?? ''}
                          onChange={e => updateField('onlineLogo', e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Cover Banner URL</label>
                        <input
                          id="settings-online-cover"
                          className="form-input"
                          placeholder="https://example.com/cover.jpg"
                          value={settings.onlineCover ?? ''}
                          onChange={e => updateField('onlineCover', e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '16px', padding: '40px var(--space-6)' }}>
                  <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--color-accent)' }}>Online Ordering</div>
                  <h3 className="text-title3">Online Ordering is Disabled</h3>
                  <p className="text-secondary text-footnote" style={{ maxWidth: '400px', lineHeight: '1.5' }}>
                    To configure your online store link, custom URL slug, description, and storefront branding, please enable the <strong>Online Orders</strong> mode in Setup & Features first.
                  </p>
                  <button 
                    className="btn btn-secondary btn-sm" 
                    onClick={() => setActiveTab('workflows')}
                    style={{ marginTop: '8px' }}
                  >
                    Go to Setup & Features
                  </button>
                </div>
              )}

              {/* Delivery Aggregators Redirect Card (Managed in Delivery Hub) */}
              <div className="card card-padded">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
                  <div>
                    <h3 className="text-title3" style={{ marginBottom: 'var(--space-1)' }}>Delivery Aggregators (Zomato, Swiggy &amp; Partners)</h3>
                    <p className="text-secondary text-footnote" style={{ margin: 0 }}>
                      Enable zero-API POS Quick-Tag buttons, configure commissions, or connect BYO UrbanPiper inside Delivery Hub.
                    </p>
                  </div>
                  <Link
                    to="/admin/delivery"
                    className="btn btn-primary"
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none' }}
                  >
                    <span>Open Delivery Hub</span>
                    <ArrowRight size={15} />
                  </Link>
                </div>
              </div>
            </>
          )}

          {/* Notifications & Reports Tab */}
          {activeTab === 'notifications' && (
            <>
              {/* Live Kitchen & Service Notifications */}
              <div className="card card-padded" style={{ marginBottom: 'var(--space-4)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 'var(--space-2)' }}>
                  <div style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    background: 'rgba(245, 158, 11, 0.15)',
                    color: '#f59e0b',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}>
                    <Bell size={20} />
                  </div>
                  <div>
                    <h3 className="text-title3" style={{ margin: 0 }}>Kitchen &amp; Waiter Alerts</h3>
                    <p className="text-secondary text-footnote" style={{ margin: 0, marginTop: 2 }}>
                      Choose alert sounds and popups when kitchen marks dishes ready.
                    </p>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', marginTop: 'var(--space-4)' }}>
                  {/* Cashier Chime Toggle */}
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    cursor: 'pointer'
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>Cashier Food Ready Alert</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Play audible chime and top toast on cashier terminal (no slide popup so checkout is never interrupted)
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.notifications?.cashierFoodReadyChime ?? true}
                      onChange={e => updateField('notifications', { ...(settings.notifications || {}), cashierFoodReadyChime: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                  </label>

                  {/* Waiter Chime Toggle */}
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    cursor: 'pointer'
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>Waiter Food Ready Sound Alert</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Play audible chime on waiter device when food is ready to serve
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.notifications?.waiterFoodReadyChime ?? true}
                      onChange={e => updateField('notifications', { ...(settings.notifications || {}), waiterFoodReadyChime: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                  </label>

                  {/* Waiter Slide-to-Serve Popup Toggle */}
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    cursor: 'pointer'
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>Food Ready Pass Notification Banner</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Displays ambient floating banner with 1-tap serve action, chime sound, and table pulse
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.notifications?.waiterSlidePopupEnabled ?? true}
                      onChange={e => updateField('notifications', { ...(settings.notifications || {}), waiterSlidePopupEnabled: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                  </label>

                  {/* Pass Banner Audience Mode */}
                  {(settings.notifications?.waiterSlidePopupEnabled ?? true) && (
                    <div style={{
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-secondary)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}>
                      <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-label)' }}>
                        Food-Ready Alert Target Audience
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                        Choose who receives the floating pass notification when food is marked ready by the kitchen
                      </div>
                      <select
                        value={settings.notifications?.slidePopupAudienceMode ?? 'smart_hybrid'}
                        onChange={e => updateField('notifications', { ...(settings.notifications || {}), slidePopupAudienceMode: e.target.value })}
                        style={{
                          marginTop: 4,
                          padding: '8px 12px',
                          borderRadius: 'var(--radius-sm)',
                          border: '1px solid var(--color-separator)',
                          background: 'var(--color-bg-tertiary)',
                          color: 'var(--color-label)',
                          fontSize: 13,
                          fontWeight: 600,
                          cursor: 'pointer'
                        }}
                      >
                        <option value="smart_hybrid">Smart Hybrid (Dine-In to Waiter, Takeaway/Counter to Cashier) — Recommended</option>
                        <option value="waiter_only">Strict Waiters Only</option>
                        <option value="all_staff">All Staff, Cashiers &amp; Managers</option>
                      </select>

                      <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--color-separator)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-label)' }}>
                          When Kitchen Marks Food Ready
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                          Choose whether staff get 1 alert per complete ticket or an alert for each dish finished
                        </div>
                        <select
                          value={settings.notifications?.foodReadyTriggerMode ?? 'full_order'}
                          onChange={e => updateField('notifications', { ...(settings.notifications || {}), foodReadyTriggerMode: e.target.value })}
                          style={{
                            marginTop: 4,
                            padding: '8px 12px',
                            borderRadius: 'var(--radius-sm)',
                            border: '1px solid var(--color-separator)',
                            background: 'var(--color-bg-tertiary)',
                            color: 'var(--color-label)',
                            fontSize: 13,
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                        >
                          <option value="full_order">Full Order Ready (1 clean alert per ticket) — Recommended</option>
                          <option value="per_dish">Every Individual Dish Ready (for Bar / Starters)</option>
                        </select>
                      </div>

                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          marginTop: 10,
                          paddingTop: 10,
                          borderTop: '1px solid var(--color-separator)',
                          cursor: 'pointer'
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-label)' }}>
                            Show Ready Banner on Cashier POS (Takeaway / Counter)
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                            Off by default to prevent popups stacking on the billing screen — Cashiers see the Ready count on the Orders button instead
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={Boolean(settings.notifications?.cashierReadyBannerEnabled)}
                          onChange={e => updateField('notifications', { ...(settings.notifications || {}), cashierReadyBannerEnabled: e.target.checked })}
                          style={{ width: 18, height: 18, cursor: 'pointer', flexShrink: 0 }}
                        />
                      </label>
                    </div>
                  )}

                  {/* Device Vibration Toggle */}
                  <label style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-md)',
                    background: 'var(--color-bg-secondary)',
                    cursor: 'pointer'
                  }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>Vibrate Mobile & Tablet Devices</div>
                      <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                        Trigger haptic vibration pulse on mobile waiter devices when food is ready
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={settings.notifications?.vibrateOnReady ?? true}
                      onChange={e => updateField('notifications', { ...(settings.notifications || {}), vibrateOnReady: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer' }}
                    />
                  </label>

                  {/* Chime Tone Selector with Live Preview */}
                  <div style={{
                    padding: '14px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-separator-opaque)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    marginTop: 4
                  }}>
                    <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-label)' }}>
                      Ready Chime Tone Preset
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <select
                        className="form-input"
                        value={settings.notifications?.readySoundTone ?? 'loud-siren'}
                        onChange={e => updateField('notifications', { ...(settings.notifications || {}), readySoundTone: e.target.value })}
                        style={{ flex: 1, minWidth: 200 }}
                      >
                        {TONE_PRESETS.map(tone => (
                          <option key={tone.id} value={tone.id}>
                            {tone.name} — {tone.desc}
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          const vol = settings.notifications?.soundVolume === 'soft' ? 0.6 : settings.notifications?.soundVolume === 'normal' ? 0.8 : 1.0;
                          playNotificationTone(settings.notifications?.readySoundTone ?? 'loud-siren', vol);
                        }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 40 }}
                        title="Click to preview the selected chime sound"
                      >
                        <Volume2 size={16} /> Test Sound
                      </button>
                    </div>
                  </div>

                  {/* Volume Level & Busy Kitchen Boost */}
                  <div style={{
                    padding: '14px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-separator-opaque)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    marginTop: 4
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--color-label)' }}>
                          Alert Volume & Loudness Level
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                          Boosts speaker audio gain to cut through kitchen hood fans, fryers, dishwashing and dining noise
                        </div>
                      </div>
                      <span className="badge badge-purple" style={{ fontSize: 10, fontWeight: 700 }}>
                        {settings.notifications?.soundVolume === 'normal' ? 'Normal (80%)' : settings.notifications?.soundVolume === 'soft' ? 'Soft (60%)' : 'Max Loudness (100% Boost)'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <select
                        className="form-input"
                        value={settings.notifications?.soundVolume ?? 'boost'}
                        onChange={e => updateField('notifications', { ...(settings.notifications || {}), soundVolume: e.target.value })}
                        style={{ flex: 1, minWidth: 200 }}
                      >
                        <option value="boost">Maximum Loudness (100% Boost — Best for Busy Kitchens)</option>
                        <option value="normal">Normal / Standard (80%)</option>
                        <option value="soft">Soft / Quiet (60%)</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              <div className="card card-padded">
                <h3 className="text-title3" style={{ marginBottom: 'var(--space-2)' }}>Daily Sales Email & Admin Notifications</h3>
                <p className="text-secondary text-footnote" style={{ marginBottom: 'var(--space-4)' }}>
                  Configure your Gmail account and app password to automatically dispatch daily end-of-day sales summaries directly to the owner.
                </p>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  <div className="form-group">
                    <label className="form-label">Recipient Email Address (Owner / Admin)</label>
                    <input
                      id="settings-admin-email"
                      className="form-input"
                      type="email"
                      placeholder="owner@restaurant.com"
                      value={settings.adminNotificationEmail ?? ''}
                      onChange={e => updateField('adminNotificationEmail', e.target.value)}
                    />
                    <span className="text-secondary text-caption2" style={{ marginTop: '4px', display: 'block' }}>
                      Daily sales reports and system alerts will be sent to this email.
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Sender Gmail Address</label>
                      <input
                        id="settings-sender-gmail"
                        className="form-input"
                        type="email"
                        placeholder="restaurant.reports@gmail.com"
                        value={settings.reportSenderEmail ?? ''}
                        onChange={e => updateField('reportSenderEmail', e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Gmail App Password</label>
                      <input
                        id="settings-gmail-app-pass"
                        className="form-input"
                        type="password"
                        placeholder="16-character app password"
                        value={settings.reportGmailAppPassword ?? ''}
                        onChange={e => updateField('reportGmailAppPassword', e.target.value)}
                      />
                    </div>
                  </div>

                  <div style={{ background: 'var(--color-bg-secondary)', padding: '12px 16px', borderRadius: 'var(--radius-md)', fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                    <strong>How to get a Gmail App Password:</strong><br />
                    1. Enable 2-Step Verification on your Google Account.<br />
                    2. Go to <em>myaccount.google.com/apppasswords</em>.<br />
                    3. Create an app named "DineOS" and paste the generated 16-letter password above.
                  </div>

                  <div style={{ borderTop: '1px solid var(--color-separator-opaque)', paddingTop: 'var(--space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={settings.dailySalesReportEnabled ?? true}
                        onChange={e => updateField('dailySalesReportEnabled', e.target.checked)}
                      />
                      <span style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-subhead)' }}>Send Automated Daily Sales Summary Every Evening</span>
                    </label>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginTop: 'var(--space-2)' }}>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleSendTestReport}
                        disabled={sendingTestReport}
                        style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                      >
                        <Mail size={14} />
                        {sendingTestReport ? 'Sending...' : "Send Today's Report (Test Email)"}
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* WhatsApp Business & Meta Cloud API Receipts */}
              <div className="card card-padded" style={{ marginTop: 'var(--space-4)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 'var(--space-3)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      background: 'rgba(37, 211, 102, 0.15)',
                      color: '#25D366',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}>
                      <MessageSquare size={20} />
                    </div>
                    <div>
                      <h3 className="text-title3" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span>Meta WhatsApp Cloud Receipts</span>
                        <span className="badge badge-green" style={{ fontSize: 10, fontWeight: 700 }}>Official Meta API</span>
                      </h3>
                      <p className="text-secondary text-footnote" style={{ margin: 0, marginTop: 2 }}>
                        Automatically deliver digital e-bills and retention offers directly to customer WhatsApp upon checkout without QR scanning.
                      </p>
                    </div>
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: (settings.whatsapp?.enabled ?? (Boolean(settings.whatsapp?.phoneNumberId && settings.whatsapp?.accessToken))) ? 'var(--color-green, #16a34a)' : 'var(--color-label)' }}>
                      {(settings.whatsapp?.enabled ?? (Boolean(settings.whatsapp?.phoneNumberId && settings.whatsapp?.accessToken))) ? 'Active' : 'Disabled'}
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.whatsapp?.enabled ?? (Boolean(settings.whatsapp?.phoneNumberId && settings.whatsapp?.accessToken))}
                      onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), enabled: e.target.checked })}
                      style={{ width: 18, height: 18, cursor: 'pointer', accentColor: '#10b981' }}
                    />
                  </label>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  {/* Meta Credentials Grid */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>WhatsApp Phone Number ID</span>
                        <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>From Meta App Dashboard</span>
                      </label>
                      <input
                        className="form-input"
                        type="text"
                        placeholder="e.g. 104829572918472"
                        value={settings.whatsapp?.phoneNumberId ?? ''}
                        onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), phoneNumberId: e.target.value })}
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label">Default Country Dial Code</label>
                      <input
                        className="form-input"
                        type="text"
                        placeholder="91 (India), 1 (US), 971 (UAE)"
                        value={settings.whatsapp?.defaultCountryCode ?? '91'}
                        onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), defaultCountryCode: e.target.value.replace(/\D/g, '') })}
                      />
                    </div>
                  </div>

                  <div className="form-group">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                      <label className="form-label" style={{ margin: 0 }}>
                        Permanent Access Token (System User Token)
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowPermanentTokenGuide(prev => !prev)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--color-primary, #3b82f6)',
                          cursor: 'pointer',
                          fontSize: 11,
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          padding: 0
                        }}
                      >
                        <HelpCircle size={13} />
                        {showPermanentTokenGuide ? 'Hide instructions' : 'How to get permanent token (never expires)?'}
                      </button>
                    </div>
                    <input
                      className="form-input"
                      type="password"
                      placeholder="EAAG..."
                      value={settings.whatsapp?.accessToken ?? ''}
                      onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), accessToken: e.target.value })}
                    />

                    {/* Step-by-Step Permanent Token Instruction Card */}
                    {showPermanentTokenGuide && (
                      <div style={{
                        marginTop: 10,
                        padding: '14px 16px',
                        borderRadius: 'var(--radius-md)',
                        background: 'rgba(59, 130, 246, 0.06)',
                        border: '1px solid rgba(59, 130, 246, 0.25)',
                        fontSize: 12.5,
                        color: 'var(--color-label-primary)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <span style={{ fontWeight: 700, color: 'var(--color-primary, #2563eb)', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <ShieldCheck size={16} /> How to generate a Permanent Meta Token (Never Expires)
                          </span>
                          <a
                            href="https://business.facebook.com/settings/system-users"
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 11.5,
                              color: 'var(--color-primary, #2563eb)',
                              fontWeight: 600,
                              textDecoration: 'underline'
                            }}
                          >
                            Open Meta Business Settings <ExternalLink size={11} />
                          </a>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, lineHeight: 1.5 }}>
                          <div>
                            <strong>Step 1: Create a System User</strong>
                            <div style={{ color: 'var(--color-label-secondary)', fontSize: 12, marginTop: 2 }}>
                              Open <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noopener noreferrer" style={{ color: '#2563eb' }}>Meta Business Settings</a> &rarr; <strong>Users</strong> &rarr; <strong>System Users</strong> &rarr; click <strong>Add</strong> &rarr; Name: <code>Kiwi POS</code>, Role: <strong>Admin</strong>.
                            </div>
                          </div>

                          <div>
                            <strong>Step 2: Assign Your WhatsApp App</strong>
                            <div style={{ color: 'var(--color-label-secondary)', fontSize: 12, marginTop: 2 }}>
                              Select the new system user &rarr; click <strong>Add Assets</strong> &rarr; choose <strong>Apps</strong> &rarr; pick your WhatsApp App &rarr; toggle on <strong>Full Control (Manage App)</strong> &rarr; Save.
                            </div>
                          </div>

                          <div>
                            <strong>Step 3: Generate Permanent Token</strong>
                            <div style={{ color: 'var(--color-label-secondary)', fontSize: 12, marginTop: 2 }}>
                              Click <strong>Generate New Token</strong> &rarr; select your App &rarr; set Token Expiration to <strong>Never</strong>.
                            </div>
                          </div>

                          <div>
                            <strong>Step 4: Check Permissions & Copy</strong>
                            <div style={{ color: 'var(--color-label-secondary)', fontSize: 12, marginTop: 2 }}>
                              Under permissions, select <strong>whatsapp_business_messaging</strong> and <strong>whatsapp_business_management</strong> &rarr; click <strong>Generate Token</strong> &rarr; copy and paste it into the box above.
                            </div>
                          </div>
                        </div>

                        <div style={{
                          fontSize: 11.5,
                          background: 'rgba(234, 179, 8, 0.1)',
                          border: '1px solid rgba(234, 179, 8, 0.3)',
                          borderRadius: 6,
                          padding: '6px 10px',
                          color: '#ca8a04'
                        }}>
                          💡 <em>Note:</em> The temporary 24-hour token shown on developers.facebook.com is only for quick testing. A System User token never expires, ensuring receipts send 24/7 without interruption.
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Mode & Promo Text */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 'var(--space-3)' }}>
                    <div className="form-group">
                      <label className="form-label">Sending Mode</label>
                      <select
                        className="form-input"
                        value={settings.whatsapp?.mode ?? 'text'}
                        onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), mode: e.target.value })}
                      >
                        <option value="text">Direct Text Receipt (Fastest / Universal)</option>
                        <option value="template">Official Meta Template (Production)</option>
                      </select>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Promotional / Retention Footer</label>
                      <input
                        className="form-input"
                        type="text"
                        placeholder="e.g. Show this receipt on your next visit for 10% off!"
                        value={settings.whatsapp?.promoText ?? ''}
                        onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), promoText: e.target.value })}
                      />
                    </div>
                  </div>

                  {settings.whatsapp?.mode === 'template' && (
                    <div style={{
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      background: 'rgba(56, 189, 248, 0.06)',
                      border: '1px solid rgba(56, 189, 248, 0.25)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      fontSize: 12
                    }}>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label" style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>Meta Approved Template Name</span>
                          <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>Category: Utility</span>
                        </label>
                        <input
                          className="form-input"
                          type="text"
                          placeholder="digital_receipt"
                          value={settings.whatsapp?.templateName ?? 'digital_receipt'}
                          onChange={e => updateField('whatsapp', { ...(settings.whatsapp || {}), templateName: e.target.value.toLowerCase().replace(/\s+/g, '_') })}
                        />
                      </div>
                      <div style={{ color: 'var(--color-label-secondary)', lineHeight: 1.4, fontSize: 11.5 }}>
                        💡 <strong>Required Template Variables in Meta WhatsApp Manager:</strong><br />
                        <code>Hello {'{{1}}'}, your receipt from {'{{2}}'} for order #{'{{3}}'} totaling {'{{4}}'} is ready. View invoice: {'{{5}}'}</code>
                      </div>
                    </div>
                  )}

                  {/* Setup Helper Guide Box */}
                  <div style={{
                    background: 'var(--color-bg-secondary)',
                    padding: '12px 16px',
                    borderRadius: 'var(--radius-md)',
                    fontSize: '12px',
                    color: 'var(--color-label-secondary)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4
                  }}>
                    <strong style={{ color: 'var(--color-label)' }}>Quick 3-Step Setup with Meta Cloud API:</strong>
                    <div>1. Go to <em>developers.facebook.com</em> &rarr; Create App &rarr; Select <strong>WhatsApp</strong>.</div>
                    <div>2. Under API Setup, copy your <strong>Phone Number ID</strong> and <strong>Permanent/System Token</strong>.</div>
                    <div>3. Paste both above, enter your phone number below, and click <strong>Test WhatsApp</strong>. Meta provides <strong>1,000 free conversations every month</strong>!</div>
                  </div>

                  {/* Test WhatsApp Connection */}
                  <div style={{
                    borderTop: '1px solid var(--color-separator-opaque)',
                    paddingTop: 'var(--space-3)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '1 1 260px', maxWidth: 440 }}>
                      <input
                        type="tel"
                        className="form-input"
                        placeholder="Enter mobile to test (e.g. 9876543210)"
                        value={testWhatsAppPhone}
                        onChange={e => setTestWhatsAppPhone(e.target.value)}
                        style={{ height: 38 }}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={handleSendTestWhatsApp}
                        disabled={testingWhatsApp}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 38, whiteSpace: 'nowrap' }}
                      >
                        <Send size={14} />
                        <span>{testingWhatsApp ? 'Sending...' : 'Test WhatsApp'}</span>
                      </button>
                    </div>

                    <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                      Zero friction for cashiers · Automatic background dispatch
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}

        </div>
      </div>

      {/* Printer Add / Edit Modal (available across unified Kitchen & Printers tab) */}
      {showPrinterForm && (
        <div
          className="modal-overlay"
          style={{ zIndex: 1300 }}
          onClick={e => e.target === e.currentTarget && setShowPrinterForm(false)}
        >
          <div className="modal animate-slide-up" style={{ maxWidth: 560, width: '100%' }}>
            <div className="modal-header">
              <h2 className="modal-title">
                {activePrinterIndex >= 0 ? 'Edit Printer' : 'Add Printer'}
              </h2>
              <button className="btn btn-secondary btn-icon" onClick={() => setShowPrinterForm(false)} type="button">
                <X size={16} />
              </button>
            </div>

            <div className="modal-body" style={{ maxHeight: '72vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <div className="form-group">
                <label className="form-label">Printer Name</label>
                <input
                  className="form-input"
                  placeholder="e.g. Bar Printer, Grill Printer, Cashier"
                  value={printerForm.name}
                  onChange={e => setPrinterForm({ ...printerForm, name: e.target.value })}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)' }}>
                <div className="form-group">
                  <label className="form-label">Role</label>
                  <select
                    className="form-select"
                    value={printerForm.type}
                    onChange={e => setPrinterForm({ ...printerForm, type: e.target.value, categories: e.target.value === 'receipt' ? [] : printerForm.categories })}
                  >
                    <option value="receipt">Receipt Printer</option>
                    <option value="kitchen">Kitchen (KOT) Printer</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="form-label">Paper Size</label>
                  <select
                    className="form-select"
                    value={printerForm.paperSize || '80mm'}
                    onChange={e => setPrinterForm({ ...printerForm, paperSize: e.target.value })}
                  >
                    <option value="80mm">80mm (3-Inch)</option>
                    <option value="58mm">58mm (2-Inch)</option>
                    <option value="a4">A4 Full Sheet</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: (printerForm.mode === 'network' || printerForm.mode === 'serial') ? '1fr 1fr' : '1fr', gap: 'var(--space-3)' }}>
                <div className="form-group">
                  <label className="form-label">Connection</label>
                  <select
                    className="form-select"
                    value={printerForm.mode}
                    onChange={e => setPrinterForm({ ...printerForm, mode: e.target.value, ipAddress: e.target.value !== 'network' ? '' : printerForm.ipAddress })}
                  >
                    <option value="network">LAN / Network IP</option>
                    <option value="serial">USB / Serial COM</option>
                    <option value="bluetooth">Bluetooth</option>
                    <option value="browser">Browser Print Dialog</option>
                  </select>
                </div>

                {printerForm.mode === 'network' && (
                  <div className="form-group">
                    <label className="form-label">Bridge / ePOS Host</label>
                    <input
                      className="form-input"
                      placeholder="192.168.1.100 or localhost:8080"
                      value={printerForm.ipAddress}
                      onChange={e => setPrinterForm({ ...printerForm, ipAddress: e.target.value })}
                    />
                    <span style={{ fontSize: 11, color: 'var(--color-label-secondary)', marginTop: 4, display: 'block' }}>
                      Requires Epson ePOS HTTP or a local print bridge (browsers cannot dial raw TCP port 9100 directly).
                    </span>
                  </div>
                )}

                {printerForm.mode === 'serial' && (
                  <div className="form-group">
                    <label className="form-label">Baud Rate</label>
                    <select
                      className="form-select"
                      value={printerForm.baudRate || 9600}
                      onChange={e => setPrinterForm({ ...printerForm, baudRate: Number(e.target.value) || 9600 })}
                    >
                      <option value={9600}>9600 (Default)</option>
                      <option value={19200}>19200</option>
                      <option value={38400}>38400</option>
                      <option value={115200}>115200 (High Speed)</option>
                    </select>
                  </div>
                )}
              </div>

              {printerForm.mode === 'serial' && (
                <div style={{
                  padding: '10px 12px',
                  background: 'rgba(16, 185, 129, 0.08)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid rgba(16, 185, 129, 0.25)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10
                }}>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>Authorize USB / Serial Printer</div>
                    <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                      Saved by USB hardware ID so updates &amp; reloads reconnect silently.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => pairSerialPrinter(printerForm)}
                    style={{ height: 30, fontSize: 11.5, padding: '0 10px', whiteSpace: 'nowrap' }}
                  >
                    Connect USB
                  </button>
                </div>
              )}

              {printerForm.mode === 'bluetooth' && (
                <div style={{
                  padding: '10px 12px',
                  background: 'rgba(0, 122, 255, 0.08)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid rgba(0, 122, 255, 0.25)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Bluetooth size={16} color="var(--color-accent)" />
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>Pair Bluetooth Thermal Printer</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={async () => {
                      const dev = await pairBluetoothPrinter(printerForm);
                      if (dev) {
                        const devName = dev.name || 'Bluetooth Thermal';
                        const detectedSize = detectPrinterPaperSize(devName);
                        setPrinterForm(f => ({
                          ...f,
                          name: f.name || devName,
                          paperSize: detectedSize
                        }));
                        toast.success(`Paired ${devName}`);
                      }
                    }}
                    style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                  >
                    Pair
                  </button>
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                {printerForm.type === 'receipt' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={printerForm.drawerKick}
                      onChange={e => setPrinterForm({ ...printerForm, drawerKick: e.target.checked })}
                    />
                    <span style={{ fontSize: '12.5px', fontWeight: 'var(--weight-semibold)' }}>Open Cash Drawer</span>
                  </label>
                )}

                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={printerForm.soundAlerts}
                    onChange={e => setPrinterForm({ ...printerForm, soundAlerts: e.target.checked })}
                  />
                  <span style={{ fontSize: '12.5px', fontWeight: 'var(--weight-semibold)' }}>Sound Buzzer</span>
                </label>
              </div>

              {printerForm.type === 'kitchen' && (
                <>
                  <div style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-3)' }}>
                    <label className="form-label" style={{ marginBottom: '6px', display: 'block' }}>
                      Stations (Empty = All)
                    </label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {getKitchenStations(restaurant).map(st => {
                        const selected = (printerForm.stations || []).includes(st);
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => handleToggleStation(st)}
                            style={{
                              padding: '5px 11px',
                              borderRadius: '999px',
                              fontSize: '12px',
                              fontWeight: 600,
                              cursor: 'pointer',
                              border: selected ? '1.5px solid var(--color-accent)' : '1px solid var(--color-separator)',
                              background: selected ? 'var(--color-accent-light)' : 'var(--color-bg-secondary)',
                              color: selected ? 'var(--color-accent)' : 'var(--color-label-secondary)'
                            }}
                          >
                            {selected ? `✓ ${st}` : st}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <details style={{ borderTop: '1px solid var(--color-separator)', paddingTop: 'var(--space-2)' }}>
                    <summary style={{ cursor: 'pointer', fontSize: '12px', fontWeight: 600, color: 'var(--color-label-secondary)', padding: '4px 0' }}>
                      Filter by Categories (Optional{printerForm.categories.length > 0 ? ` · ${printerForm.categories.length} selected` : ''})
                    </summary>
                    <div style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))',
                      gap: '6px',
                      maxHeight: '140px',
                      overflowY: 'auto',
                      padding: '8px',
                      marginTop: '6px',
                      background: 'var(--color-bg-secondary)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--color-separator)'
                    }}>
                      {categories.map(cat => (
                        <label key={cat.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={printerForm.categories.includes(cat.id)}
                            onChange={() => handleToggleCategory(cat.id)}
                          />
                          <span style={{ fontSize: '12px' }}>{cat.emoji} {cat.name}</span>
                        </label>
                      ))}
                    </div>
                  </details>
                </>
              )}
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowPrinterForm(false)} type="button">
                Cancel
              </button>
              <button className="btn btn-primary" onClick={handleSavePrinter} type="button">
                Save Printer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fresh Start (Clear Transactions) Modal */}
      {showFreshStartModal && (
        <div className="modal-overlay" style={{ zIndex: 1050 }} onClick={() => !freshStartBusy && setShowFreshStartModal(false)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title" style={{ color: 'var(--color-red, #ef4444)', display: 'flex', alignItems: 'center', gap: 8 }}>
                <Trash2 size={18} /> Fresh Start (Clear Transactions)
              </h2>
              <button type="button" className="btn btn-secondary btn-icon" disabled={freshStartBusy} onClick={() => setShowFreshStartModal(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ padding: '12px 14px', borderRadius: 12, background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.25)', fontSize: 13, lineHeight: 1.5 }}>
                <strong style={{ color: 'var(--color-red, #ef4444)' }}>What resets to zero:</strong>
                <div style={{ color: 'var(--color-label-secondary)', marginTop: 4 }}>
                  Sales dashboard, Reports, Paid/Open/Void orders, Till drawer shifts, and QSR Token counter (#1). All tables become <strong>Free</strong>.
                </div>
                <div style={{ color: 'var(--color-label-secondary)', marginTop: 6 }}>
                  <strong>Kept safe:</strong> Menu, Tables, Staff, Printers, Settings, Customers &amp; Inventory items.
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={freshStartClearExpenses}
                  onChange={e => setFreshStartClearExpenses(e.target.checked)}
                />
                <span>Also clear Expenses log</span>
              </label>

              <div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    try {
                      exportLocalStoreBackup(restaurant?.id);
                      toast.success('Local backup downloaded!');
                    } catch {
                      toast.error('Backup export failed');
                    }
                  }}
                >
                  <Download size={14} /> Download Backup JSON First
                </button>
              </div>

              <div>
                <label className="form-label" style={{ display: 'block', marginBottom: 6, fontSize: 12, fontWeight: 700 }}>
                  Type <strong>RESET</strong> to confirm
                </label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="RESET"
                  value={freshStartConfirmText}
                  onChange={e => setFreshStartConfirmText(e.target.value)}
                  autoFocus
                />
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-secondary" disabled={freshStartBusy} onClick={() => setShowFreshStartModal(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={freshStartBusy || freshStartConfirmText.trim().toUpperCase() !== 'RESET'}
                onClick={async () => {
                  if (!restaurant?.id || freshStartConfirmText.trim().toUpperCase() !== 'RESET') return;
                  setFreshStartBusy(true);
                  try {
                    const resetIso = new Date().toISOString();
                    const restPatch = {
                      transactionsResetAt: resetIso,
                      ...(freshStartClearExpenses ? { expensesResetAt: resetIso } : {})
                    };

                    if (!restaurant?.localStorageOnly) {
                      await useAuthStore.getState().ensureAnonymousAuth();
                      const batch = writeBatch(db);
                      batch.update(doc(db, 'restaurants', restaurant.id), restPatch);

                      // Close open shifts so next shift starts fresh
                      const openShiftsSnap = await getDocs(
                        query(collection(db, 'restaurants', restaurant.id, 'shifts'), where('status', '==', 'open'), limit(50))
                      );
                      openShiftsSnap.forEach(s => {
                        batch.update(s.ref, { status: 'closed', resetArchived: true, closedAt: serverTimestamp(), closedBy: staffDoc?.name || 'Admin (Fresh Start)' });
                      });

                      // Archive active orders so KDS/Orders screen is clean
                      const activeOrdersSnap = await getDocs(
                        query(collection(db, 'restaurants', restaurant.id, 'orders'), where('status', 'in', ['pending', 'preparing', 'ready', 'served']), limit(200))
                      );
                      activeOrdersSnap.forEach(o => {
                        batch.update(o.ref, { status: 'cancelled', resetArchived: true, updatedAt: serverTimestamp() });
                      });

                      // Free occupied tables
                      const tablesSnap = await getDocs(
                        query(collection(db, 'restaurants', restaurant.id, 'tables'), where('status', '==', 'occupied'), limit(200))
                      );
                      tablesSnap.forEach(t => {
                        batch.update(t.ref, { status: 'free', currentOrderId: null, activeOrderId: null });
                      });

                      // Reset today's token sequence
                      const tKey = getTodayKey(restaurant);
                      batch.set(doc(db, 'restaurants', restaurant.id, 'tokens', tKey), {
                        latest: 0,
                        currentServing: null,
                        queue: [],
                        resetAt: serverTimestamp()
                      }, { merge: true });

                      await batch.commit();
                    }

                    // Clear local state & caches
                    useAuthStore.setState(s => ({
                      restaurant: s.restaurant ? { ...s.restaurant, ...restPatch } : s.restaurant
                    }));
                    setSettings(prev => ({ ...prev, ...restPatch }));
                    useOrderStore.setState({ activeOrders: [], settledOrderOverrides: {}, editingOrderId: null, items: [], tableId: null, tableName: null });
                    useShiftStore.setState({ activeShift: null });
                    useOfflineQueueStore.setState({ queue: [] });
                    useSandboxStore.getState().clearSandbox(restaurant.id);
                    if (freshStartClearExpenses) {
                      useExpenseStore.setState({ expenses: [] });
                    }
                    useTableStore.setState(s => ({
                      tables: (s.tables || []).map(t => ({ ...t, status: 'free', currentOrderId: null, activeOrderId: null }))
                    }));

                    if (typeof localStorage !== 'undefined') {
                      const tKey = getTodayKey(restaurant);
                      [
                        'dineos_active_shift',
                        `dineos_last_kept_float_${restaurant.id}`,
                        'dineos_offline_order_queue',
                        `dineos_cached_transactions_${restaurant.id}`,
                        'dineos_settled_overrides_v1',
                        `dineos_token_seq_${restaurant.id}_${tKey}`,
                        ...(freshStartClearExpenses ? ['dineos_cached_expenses'] : [])
                      ].forEach(k => { try { localStorage.removeItem(k); } catch {} });
                    }

                    toast.success('Fresh start complete! All transactions cleared.');
                    setShowFreshStartModal(false);
                    setFreshStartConfirmText('');
                  } catch (err) {
                    console.error('[Fresh Start] Failed:', err);
                    toast.error('Reset failed: ' + (err?.message || 'Unknown error'));
                  } finally {
                    setFreshStartBusy(false);
                  }
                }}
              >
                {freshStartBusy ? 'Clearing...' : 'Clear & Restart Fresh'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Glassmorphic Unsaved Changes Bar */}
      {hasUnsavedChanges && (
        <div className="settings-floating-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: '#38bdf8', boxShadow: '0 0 8px #38bdf8' }} />
            <span style={{ fontSize: 13, fontWeight: 600 }}>You have unsaved changes</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleDiscard}
              disabled={saving}
              style={{ color: 'var(--text-secondary)', borderColor: 'var(--border-strong)', background: 'var(--surface-subtle)' }}
            >
              Discard
            </button>
            <button
              type="button"
              id="save-settings-btn"
              className="btn btn-primary btn-sm"
              onClick={save}
              disabled={saving}
              style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700 }}
            >
              <Save size={13} /> {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
