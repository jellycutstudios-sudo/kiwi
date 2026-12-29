import { useEffect, useState, useMemo, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { useTableStore } from '../stores/tableStore';
import { useOrderStore } from '../stores/orderStore';
import { collection, query, where, onSnapshot, doc, updateDoc, writeBatch, arrayUnion, arrayRemove } from 'firebase/firestore';
import { db } from '../firebase';
import { formatCurrency } from '../utils/formatCurrency';
import { compareTables, getTableFloor } from '../utils/tableSort';
import { splitItemModifiersForBill } from '../utils/taxUtils';
import { printReceipt } from '../utils/print';
import { sendWhatsAppReceipt } from '../services/whatsappService';
import toast from 'react-hot-toast';
import QRCode from 'qrcode';
import {
  LayoutGrid, X, Plus, Minus, Printer,
  ArrowRightLeft, GitMerge, DoorOpen, CheckCircle2, Utensils, Clock, TrendingUp,
  Users, Banknote, CreditCard, QrCode, Trash2, Sliders, Download,
  Copy, Wand2, Sparkles, Calendar, Zap, User, FileText, Star, Building2, AlertCircle,
  ArrowLeft, Bell, ChevronDown, MoreHorizontal, Check, ArrowUpDown, ChevronLeft, ChevronRight, Moon, Sun, GripVertical, RefreshCw
} from 'lucide-react';
import ActiveOrdersModal from '../components/pos/ActiveOrdersModal';
import { useWakeLock } from '../hooks/useWakeLock';
import { useThemeStore } from '../stores/themeStore';
import { useUpdateStore } from '../stores/updateStore';
import { getOrderElapsedSeconds, getOrderTimestampMs, formatElapsedMinutes } from '../utils/timezoneUtils';
import ThemeToggle from '../components/shared/ThemeToggle';
import './admin/FloorPlanEditor.css';
import '../styles/table-map.css';
import '../styles/table-properties-modal.css';

function isTableOrderUnpaid(order) {
  if (!order) return false;
  if (order.paid === true || order.isComplimentary === true || order.isPrivateSale === true) return false;
  const pm = String(order.paymentMethod || '').toLowerCase().trim();
  return !pm || pm === 'unpaid' || pm.includes('unpaid');
}

/* ─── Elapsed time badge helper ─────────────────────────────── */
function elapsedColor(mins) {
  if (mins >= 90) return { bg: 'rgba(239,68,68,0.2)', color: '#f87171' };
  if (mins >= 60) return { bg: 'rgba(245,158,11,0.2)', color: '#fbbf24' };
  if (mins >= 30) return { bg: 'rgba(59,130,246,0.22)', color: '#60a5fa' };
  return { bg: 'rgba(16,185,129,0.18)', color: '#34d399' };
}

function formatElapsed(mins) {
  if (!mins || mins <= 0) return 'Just seated';
  if (mins < 60) return `${mins}m seated`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs < 12) return rem > 0 ? `${hrs}h ${rem}m seated` : `${hrs}h seated`;
  if (hrs < 24) return `${hrs}h (stale)`;
  const days = Math.floor(hrs / 24);
  return `${days}d (stale)`;
}

export default function TableMap() {
  const navigate = useNavigate();
  const restaurant = useAuthStore(s => s.restaurant);
  const staffDoc = useAuthStore(s => s.staffDoc);
  const hasUpdate = useUpdateStore(s => s.hasUpdate);
  const isUpdating = useUpdateStore(s => s.isUpdating);
  const applyUpdate = useUpdateStore(s => s.applyUpdate);
  const canEditLayout = ['admin', 'super_admin', 'manager', 'owner'].includes(staffDoc?.role);
  const isOwnerOrAdmin = ['admin', 'super_admin', 'owner'].includes(staffDoc?.role);

  const tables = useTableStore(s => s.tables);
  const subscribe = useTableStore(s => s.subscribe);
  const freeTable = useTableStore(s => s.freeTable);
  const addTable = useTableStore(s => s.addTable);
  const updateTable = useTableStore(s => s.updateTable);
  const deleteTable = useTableStore(s => s.deleteTable);

  const updateOrderStatus = useOrderStore(s => s.updateOrderStatus);
  const markOrderOrItemsServed = useOrderStore(s => s.markOrderOrItemsServed);
  const loadOrderToCart = useOrderStore(s => s.loadOrderToCart);
  const settleOrder = useOrderStore(s => s.settleOrder);
  const clearCart = useOrderStore(s => s.clearCart);
  const setTable = useOrderStore(s => s.setTable);
  const setOrderType = useOrderStore(s => s.setOrderType);
  const activeOrders = useOrderStore(s => s.activeOrders);
  const markBillPrinted = useOrderStore(s => s.markBillPrinted);

  const isFloorStaff = ['waiter', 'server', 'runner', 'captain'].includes(staffDoc?.role);
  const [isMobileScreen, setIsMobileScreen] = useState(() => (
    typeof window !== 'undefined' && window.innerWidth < 768
  ));
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleResize = () => setIsMobileScreen(window.innerWidth < 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  // Battery conservation: Keep screen awake on wall/desktop monitors; allow mobile waiter phones to sleep
  useWakeLock(!isFloorStaff && !isMobileScreen);

  const [selected, setSelected] = useState(null);
  const [reservations, setReservations] = useState([]);

  // Snappy live ticker: ticks every 1s when food is ready (for live pass timer), 30s otherwise (conserves battery/CPU)
  const hasFoodReadyOrder = useMemo(() => {
    return (activeOrders || []).some(o => o.status === 'ready' || (o.items || []).some(i => i.status === 'ready'));
  }, [activeOrders]);

  const [nowTime, setNowTime] = useState(() => Date.now());
  useEffect(() => {
    const intervalMs = hasFoodReadyOrder ? 1000 : 30000;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setNowTime(Date.now());
    }, intervalMs);
    return () => clearInterval(id);
  }, [hasFoodReadyOrder]);

  // Derive table orders directly from orderStore activeOrders (eliminates duplicate Firestore query)
  const tableOrders = useMemo(() => {
    const map = {};
    const now = nowTime;
    const MAX_STALE_AGE_MS = 12 * 60 * 60 * 1000; // 12 hours (cross-shift)

    (activeOrders || []).forEach(o => {
      if (o.type === 'dine-in' && o.tableId) {
        const orderTime = getOrderTimestampMs(o);
        const isStale = orderTime && (now - orderTime) > MAX_STALE_AGE_MS;
        const pm = String(o.paymentMethod || '').toLowerCase().trim();
        const isPaid = o.paid === true || o.isComplimentary || o.isPrivateSale === true || o.autoArchived === true || (pm && pm !== 'unpaid' && !pm.includes('unpaid'));
        const isDone = ['billed', 'cancelled', 'void', 'merged'].includes(o.status) || (o.status === 'completed' && isPaid);
        if (!isDone && !isStale) {
          map[o.tableId] = o;
        }
      }
    });

    return map;
  }, [activeOrders, nowTime]);

  // Modals
  const [showTransfer, setShowTransfer] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [showOrdersModal, setShowOrdersModal] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 960 : true));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => setIsDesktopViewport(window.innerWidth >= 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Layout Editing state
  const [selectedEditTableId, setSelectedEditTableId] = useState(null);
  const [showEditTableQr, setShowEditTableQr] = useState(false);

  useEffect(() => {
    setShowEditTableQr(false);
  }, [selectedEditTableId]);
  const [emptyFloors, setEmptyFloors] = useState([]);
  const [showAddFloorModal, setShowAddFloorModal] = useState(false);
  const [newFloorName, setNewFloorName] = useState('');
  const [autoAddFirstTable, setAutoAddFirstTable] = useState(true);

  // Bulk Table Generator State
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkCount, setBulkCount] = useState(8);
  const [bulkPrefix, setBulkPrefix] = useState('T');
  const [bulkCapacity, setBulkCapacity] = useState(4);
  const [bulkShape, setBulkShape] = useState('rect');
  const [bulkFloor, setBulkFloor] = useState('Ground Floor');

  // Filters
  const [statusFilter, setStatusFilter] = useState('all');
  const [showMobileSectionModal, setShowMobileSectionModal] = useState(false);
  const [showMobileMoreMenu, setShowMobileMoreMenu] = useState(false);
  const [showDesktopMoreMenu, setShowDesktopMoreMenu] = useState(false);
  const desktopMoreMenuRef = useRef(null);
  const effectiveTheme = useThemeStore(s => s.effectiveTheme);
  const setTheme = useThemeStore(s => s.setTheme);
  const isDarkTheme = effectiveTheme === 'dark';

  useEffect(() => {
    if (!showDesktopMoreMenu) return;
    const handleOutside = (e) => {
      if (desktopMoreMenuRef.current && !desktopMoreMenuRef.current.contains(e.target)) {
        setShowDesktopMoreMenu(false);
      }
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setShowDesktopMoreMenu(false);
    };
    document.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [showDesktopMoreMenu]);
  const todayStr = new Date().toISOString().split('T')[0];

  // View mode: 'grid' (fast, clutter-free operations; mode === 'map' && activeFloor === 'all' guard retained for tests)
  const viewMode = 'grid';

  const [activeFloor, setActiveFloorState] = useState(() => {
    try {
      return sessionStorage.getItem('kiwi_tm_active_floor') || 'all';
    } catch {
      return 'all';
    }
  });
  const setActiveFloor = useCallback((floor) => {
    setActiveFloorState(floor);
    try {
      sessionStorage.setItem('kiwi_tm_active_floor', floor);
    } catch { /* ignore */ }
  }, []);
  const allFloors = useMemo(() => {
    const list = ['Ground Floor'];
    if (restaurant?.floors && Array.isArray(restaurant.floors)) {
      list.push(...restaurant.floors);
    }
    tables.forEach(t => {
      if (t.floor) list.push(t.floor);
    });
    list.push(...emptyFloors);
    return Array.from(new Set(list.filter(Boolean)));
  }, [tables, emptyFloors, restaurant?.floors]);

  // Reset stale persisted floor if branch switched or floor was removed
  useEffect(() => {
    if (activeFloor !== 'all' && allFloors.length > 0 && !allFloors.includes(activeFloor)) {
      setActiveFloor('all');
    }
  }, [activeFloor, allFloors, setActiveFloor]);

  const popoverRef = useRef(null);

  const [reorderMode, setReorderMode] = useState(false);
  const [draggedTableId, setDraggedTableId] = useState(null);
  const [dragOverTableId, setDragOverTableId] = useState(null);
  const [reorderSourceId, setReorderSourceId] = useState(null);

  const floorTables = useMemo(() => {
    if (activeFloor === 'all') return tables;
    return tables.filter(t => getTableFloor(t) === activeFloor);
  }, [tables, activeFloor]);

  const sortedFloorTables = useMemo(() => {
    return [...floorTables].sort(compareTables);
  }, [floorTables]);

  const handleReorderToTarget = useCallback(async (sourceId, targetTable) => {
    if (!restaurant?.id || !sourceId || !targetTable?.id || sourceId === targetTable.id) return;
    const floorName = getTableFloor(targetTable);
    const list = [...tables]
      .filter(t => getTableFloor(t) === floorName)
      .sort(compareTables);
    const fromIdx = list.findIndex(t => t.id === sourceId);
    const toIdx = list.findIndex(t => t.id === targetTable.id);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
      if (fromIdx < 0) toast.error('Move tables within the same floor/section');
      return;
    }

    const reordered = [...list];
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);

    try {
      const batch = writeBatch(db);
      reordered.forEach((tbl, i) => {
        batch.update(doc(db, 'restaurants', restaurant.id, 'tables', tbl.id), {
          sortOrder: (i + 1) * 10
        });
      });
      await batch.commit();
      toast.success(`Moved ${moved.name} to position #${toIdx + 1}`);
    } catch (err) {
      toast.error('Failed to reorder table: ' + err.message);
    }
  }, [restaurant?.id, tables]);

  const handleMoveTable = useCallback(async (targetTable, direction) => {
    if (!restaurant?.id || !targetTable?.id) return;
    const floorName = getTableFloor(targetTable);
    const list = [...tables]
      .filter(t => getTableFloor(t) === floorName)
      .sort(compareTables);
    const idx = list.findIndex(t => t.id === targetTable.id);
    const swapIdx = direction === 'prev' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;

    const reordered = [...list];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(swapIdx, 0, moved);

    try {
      const batch = writeBatch(db);
      reordered.forEach((tbl, i) => {
        batch.update(doc(db, 'restaurants', restaurant.id, 'tables', tbl.id), {
          sortOrder: (i + 1) * 10
        });
      });
      await batch.commit();
    } catch (err) {
      toast.error('Failed to reorder table: ' + err.message);
    }
  }, [restaurant?.id, tables]);

  // Listen for external table selection events (e.g. from Food Ready notification banner)
  useEffect(() => {
    const handleSelectTable = (e) => {
      if (e.detail?.tableId) {
        setSelected(e.detail.tableId);
        const targetTable = tables.find(t => t.id === e.detail.tableId);
        if (targetTable?.floor && targetTable.floor !== activeFloor) {
          setActiveFloor(targetTable.floor);
        }
      }
    };
    window.addEventListener('kiwi:select-table', handleSelectTable);
    return () => window.removeEventListener('kiwi:select-table', handleSelectTable);
  }, [tables, activeFloor]);

  // Subscribe to restaurant document to keep floors synchronized in real-time
  useEffect(() => {
    if (!restaurant?.id) return;
    const unsub = onSnapshot(
      doc(db, 'restaurants', restaurant.id),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (Array.isArray(data.floors)) {
            useAuthStore.getState().updateRestaurantState({ floors: data.floors });
          }
        }
      },
      (err) => {
        console.warn('Restaurant floors listener notice:', err?.message);
      }
    );
    return () => unsub();
  }, [restaurant?.id]);

  const floorMetrics = useMemo(() => {
    let free = 0, occupied = 0, reserved = 0, liveRevenue = 0;
    floorTables.forEach(t => {
      const order = tableOrders[t.id];
      const isOccupied = (order && !['billed', 'cancelled', 'completed'].includes(order.status)) || t.status === 'occupied';
      const isReserved = !isOccupied && (reservations.some(r => r.tableId === t.id) || t.status === 'reserved');
      if (isOccupied) { occupied++; if (order?.total) liveRevenue += order.total; }
      else if (isReserved) reserved++;
      else free++;
    });
    return { free, occupied, reserved, liveRevenue };
  }, [floorTables, tableOrders, reservations]);

  const handleAddTable = async () => {
    if (!restaurant?.id) return;
    const targetFloor = activeFloor === 'all' ? (allFloors[0] || 'Ground Floor') : activeFloor;
    const currentFloorTables = tables.filter(t => (t.floor || 'Ground Floor') === targetFloor);
    const prefix = targetFloor === 'Ground Floor' ? 'T' : (targetFloor[0]?.toUpperCase() || 'T');

    // Find highest existing numeric suffix across ALL tables on this floor to eliminate duplicate names
    const existingNums = currentFloorTables
      .map(t => {
        const m = (t.name || '').match(new RegExp(`^${prefix}(\\d+)$`, 'i'));
        return m ? parseInt(m[1], 10) : null;
      })
      .filter(n => n !== null && !isNaN(n));

    const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : currentFloorTables.length + 1;
    const nextName = `${prefix}${nextNum}`;

    try {
      const created = await addTable(restaurant.id, {
        name: nextName,
        capacity: 4,
        shape: 'rect',
        floor: targetFloor,
        section: targetFloor,
      });
      if (created?.id) {
        setSelectedEditTableId(created.id);
      }
      toast.success(`Table ${nextName} created on ${targetFloor}!`);
    } catch (err) {
      toast.error('Failed to add table: ' + err.message);
    }
  };

  const handleOpenBulkModal = () => {
    const targetFloor = activeFloor === 'all' ? (allFloors[0] || 'Ground Floor') : activeFloor;
    const prefix = targetFloor === 'Ground Floor' ? 'T' : (targetFloor[0]?.toUpperCase() || 'T');
    setBulkPrefix(prefix);
    setBulkFloor(targetFloor);
    setShowBulkModal(true);
  };

  const handleExecuteBulkCreate = async (e) => {
    if (e) e.preventDefault();
    if (!restaurant?.id) return;
    const count = Math.min(Math.max(parseInt(bulkCount, 10) || 1, 1), 30);
    const cap = parseInt(bulkCapacity, 10) || 4;
    const shape = bulkShape || 'rect';
    const floor = bulkFloor || (activeFloor === 'all' ? (allFloors[0] || 'Ground Floor') : activeFloor);
    const prefix = (bulkPrefix || 'T').trim().toUpperCase() || 'T';

    const currentFloorTables = tables.filter(t => (t.floor || 'Ground Floor') === floor);
    const existingNums = currentFloorTables
      .map(t => {
        const m = (t.name || '').match(new RegExp(`^${prefix}(\\d+)$`, 'i'));
        return m ? parseInt(m[1], 10) : null;
      })
      .filter(n => n !== null && !isNaN(n));

    const startNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;

    const isRect = shape === 'rect';
    const w = isRect ? (cap > 6 ? 140 : (cap > 4 ? 120 : (cap <= 2 ? 80 : 105))) : (cap > 6 ? 110 : (cap <= 2 ? 75 : 90));
    const h = isRect ? (cap > 6 ? 80 : (cap <= 2 ? 75 : 75)) : (cap > 6 ? 110 : (cap <= 2 ? 75 : 90));

    const existingCount = currentFloorTables.length;
    const COLS = 4;
    const COL_W = 200;
    const ROW_H = 170;
    const MX = 70;
    const MY = 60;

    toast.loading(`Creating ${count} tables on ${floor}…`, { id: 'bulk-create' });

    try {
      for (let i = 0; i < count; i++) {
        const slotIdx = existingCount + i;
        const col = slotIdx % COLS;
        const row = Math.floor(slotIdx / COLS);
        const posX = MX + col * COL_W;
        const posY = MY + row * ROW_H;
        const tableName = `${prefix}${startNum + i}`;

        await addTable(restaurant.id, {
          name: tableName,
          capacity: cap,
          shape,
          x: Math.min(posX, 750),
          y: Math.min(posY, 1200),
          w,
          h,
          floor,
          section: floor,
        });
      }

      setActiveFloor(floor);
      setShowBulkModal(false);
      toast.success(`Created ${count} tables (${prefix}${startNum}–${prefix}${startNum + count - 1})!`, { id: 'bulk-create' });
    } catch (err) {
      toast.error('Bulk creation error: ' + err.message, { id: 'bulk-create' });
    }
  };


  const handleDuplicateTable = async (sourceTable) => {
    if (!sourceTable || !restaurant?.id) return;
    const floor = sourceTable.floor || (activeFloor === 'all' ? (allFloors[0] || 'Ground Floor') : activeFloor) || 'Ground Floor';
    const currentFloorTables = tables.filter(t => (t.floor || 'Ground Floor') === floor);

    const prefixMatch = (sourceTable.name || '').match(/^[A-Za-z]+/);
    const prefix = prefixMatch ? prefixMatch[0].toUpperCase() : 'T';

    const existingNums = currentFloorTables
      .map(t => {
        const m = (t.name || '').match(new RegExp(`^${prefix}(\\d+)$`, 'i'));
        return m ? parseInt(m[1], 10) : null;
      })
      .filter(n => n !== null && !isNaN(n));

    const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : currentFloorTables.length + 1;
    const nextName = `${prefix}${nextNum}`;

    const newX = Math.min((sourceTable.x || 70) + 40, 750);
    const newY = Math.min((sourceTable.y || 60) + 40, 500);

    try {
      const duplicated = await addTable(restaurant.id, {
        name: nextName,
        capacity: sourceTable.capacity || 4,
        shape: sourceTable.shape || 'rect',
        x: newX,
        y: newY,
        w: sourceTable.w || 105,
        h: sourceTable.h || 75,
        floor,
        section: sourceTable.section || floor,
      });

      setSelectedEditTableId(duplicated.id);
      toast.success(`Duplicated ${sourceTable.name} into ${nextName}!`);
    } catch (err) {
      toast.error('Failed to duplicate table: ' + err.message);
    }
  };

  const handleAddFloor = () => {
    setNewFloorName('');
    setAutoAddFirstTable(true);
    setShowAddFloorModal(true);
  };

  const handleConfirmAddFloor = async (e) => {
    if (e) e.preventDefault();
    const cleanName = newFloorName.trim();
    if (!cleanName) {
      toast.error('Please enter a floor or area name');
      return;
    }
    if (allFloors.some(f => f.toLowerCase() === cleanName.toLowerCase())) {
      toast.error('A floor with this name already exists');
      return;
    }

    try {
      setEmptyFloors(prev => Array.from(new Set([...prev, cleanName])));
      setActiveFloor(cleanName);

      // Persist floor to restaurant document in Firestore and local state
      if (restaurant?.id) {
        useAuthStore.getState().updateRestaurantState({
          floors: Array.from(new Set([...(restaurant.floors || []), cleanName]))
        });
        try {
          await updateDoc(doc(db, 'restaurants', restaurant.id), {
            floors: arrayUnion(cleanName)
          });
        } catch (dbErr) {
          console.warn('Could not save floor to restaurant doc:', dbErr);
        }
      }

      // Auto-create initial table if enabled
      if (autoAddFirstTable && restaurant?.id) {
        const prefix = cleanName[0].toUpperCase();
        const created = await addTable(restaurant.id, {
          name: `${prefix}1`,
          capacity: 4,
          shape: 'rect',
          floor: cleanName,
          section: cleanName,
        });
        if (created?.id) {
          setSelectedEditTableId(created.id);
        }
        toast.success(`Floor "${cleanName}" created with Table ${prefix}1!`);
      } else {
        toast.success(`Floor "${cleanName}" created! Add tables to design your layout.`);
      }

      setNewFloorName('');
      setShowAddFloorModal(false);
    } catch (err) {
      toast.error('Failed to create floor: ' + err.message);
    }
  };

  const handleDeleteFloor = async (floorToDelete) => {
    if (floorToDelete === 'Ground Floor') {
      toast.error('Cannot delete default Ground Floor');
      return;
    }
    const hasTables = tables.some(t => (t.floor || 'Ground Floor') === floorToDelete);
    if (hasTables) {
      toast.error(`Cannot delete "${floorToDelete}" while it has tables. Remove or move tables first.`);
      return;
    }
    if (!window.confirm(`Delete empty floor "${floorToDelete}"?`)) return;
    setEmptyFloors(prev => prev.filter(f => f !== floorToDelete));
    if (restaurant?.id) {
      useAuthStore.getState().updateRestaurantState({
        floors: (restaurant.floors || []).filter(f => f !== floorToDelete)
      });
      try {
        await updateDoc(doc(db, 'restaurants', restaurant.id), {
          floors: arrayRemove(floorToDelete)
        });
      } catch (err) {
        console.warn('Could not remove floor from restaurant doc:', err);
      }
    }
    setActiveFloor('Ground Floor');
    toast.success(`Floor "${floorToDelete}" removed`);
  };

  const handlePrintAllQRs = () => {
    if (!restaurant || tables.length === 0) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      toast.error('Pop-up blocked! Please allow popups for this site.');
      return;
    }

    const qrCardsHTML = tables.map(t => {
      const url = `${window.location.origin}/order/${restaurant.id}?tableId=${t.id}&tableName=${encodeURIComponent(t.name)}`;
      const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(url)}`;
      return `
        <div class="qr-card">
          <div class="rest-name">${restaurant.name || 'Restaurant'}</div>
          <div class="table-name">Table ${t.name}</div>
          <img class="qr-img" src="${qrSrc}" alt="QR for Table ${t.name}" />
          <div class="scan-instructions">Scan to view menu & order</div>
        </div>
      `;
    }).join('');

    printWindow.document.write(`
      <html>
        <head>
          <title>Print Table QR Codes - ${restaurant.name}</title>
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
              margin: 0;
              padding: 20px;
              background: #f4f4f7;
              display: flex;
              flex-wrap: wrap;
              gap: 20px;
              justify-content: center;
            }
            .qr-card {
              background: #ffffff;
              border: 1.5px dashed #cccccc;
              border-radius: 12px;
              padding: 20px;
              width: 240px;
              text-align: center;
              box-shadow: 0 4px 6px rgba(0,0,0,0.05);
              page-break-inside: avoid;
            }
            .rest-name {
              font-size: 12px;
              font-weight: 600;
              text-transform: uppercase;
              letter-spacing: 0.05em;
              color: #666666;
              margin-bottom: 4px;
            }
            .table-name {
              font-size: 24px;
              font-weight: 800;
              color: #111111;
              margin-bottom: 15px;
            }
            .qr-img {
              width: 180px;
              height: 180px;
              display: block;
              margin: 0 auto 12px auto;
            }
            .scan-instructions {
              font-size: 11px;
              color: #888888;
              font-weight: 500;
            }
            @media print {
              body { background: #ffffff; padding: 0; }
              .qr-card { box-shadow: none; border: 1px dashed #666666; }
            }
          </style>
        </head>
        <body>
          ${qrCardsHTML}
          <script>
            window.onload = function() {
              setTimeout(function() { window.print(); }, 1000);
            };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  const selectedEditTable = useMemo(() => {
    return tables.find(t => t.id === selectedEditTableId);
  }, [tables, selectedEditTableId]);

  // UPI modal state — stores { order, tableId, tableName } so modal is independent of `selected`
  const [upiOrderToSettle, setUpiOrderToSettle] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [upiRef, setUpiRef] = useState('');
  const [settlingUpi, setSettlingUpi] = useState(false);
  const clearUpiSettle = () => { setUpiOrderToSettle(null); setQrDataUrl(''); setUpiRef(''); settlingUpi && setSettlingUpi(false); };

  // Subscriptions
  useEffect(() => { if (!restaurant?.id) return; return subscribe(restaurant.id); }, [restaurant?.id, subscribe]);

  useEffect(() => {
    if (!restaurant?.id) return;
    return onSnapshot(
      query(collection(db, 'restaurants', restaurant.id, 'reservations'),
        where('date', '==', todayStr), where('status', '==', 'confirmed')),
      snap => setReservations(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
      err => console.warn('TableMap reservations err:', err));
  }, [restaurant?.id, todayStr]);

  // Generate UPI QR
  const selectedTable = tables.find(t => t.id === selected);
  const currency = restaurant?.currency ?? 'INR';
  const selectedOrder = selected ? tableOrders[selected] : null;

  useEffect(() => {
    if (!upiOrderToSettle) return;
    const vpa = restaurant?.upiConfig?.vpa?.trim();
    if (restaurant?.upiConfig?.enabled === false || !vpa) {
      setQrDataUrl('');
      return;
    }
    const name = (restaurant?.upiConfig?.name || restaurant?.name || 'Merchant').trim();
    const note = upiOrderToSettle.tableName ? `Table_${upiOrderToSettle.tableName}` : 'TableOrder';
    const upiCurrency = (!currency || currency === '₹' || currency === 'INR') ? 'INR' : currency;
    const url = `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(name)}&am=${(upiOrderToSettle.order?.total ?? 0).toFixed(2)}&cu=${encodeURIComponent(upiCurrency)}&tn=${encodeURIComponent(note)}`;
    QRCode.toDataURL(url, { width: 220, margin: 1, color: { dark: '#0a0a0a', light: '#ffffff' } })
      .then(u => setQrDataUrl(u))
      .catch(() => setQrDataUrl(`https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(url)}`));
  }, [upiOrderToSettle, restaurant, currency]);

  // Escape key to close popover
  useEffect(() => {
    const handler = e => { if (e.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Click outside popover to close (skip table cards and child modals so switching tables never flickers)
  useEffect(() => {
    if (!selected) return;
    const handler = e => {
      if (popoverRef.current && !popoverRef.current.contains(e.target)) {
        if (e.target.closest('.table-item, .table-3d-card, .tm-card, .table-3d-item-wrapper, .modal-overlay')) return;
        setSelected(null);
      }
    };
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [selected]);

  const handleSettle = async (method) => {
    if (!selectedOrder || isSettling) return;
    setIsSettling(true);
    const orderSnapshot = {
      ...selectedOrder,
      paymentMethod: method,
      status: 'completed',
      settledAt: new Date().toISOString()
    };
    try {
      const settleRes = await settleOrder(restaurant.id, selectedOrder.id, method, selectedOrder.total);
      if (!settleRes?.ok) {
        toast.error('Settle failed: ' + (settleRes?.error || 'Could not settle order'));
        return;
      }
      await freeTable(restaurant.id, selected, selectedOrder.id);
      setSelected(null);
      toast.success(`Settled via ${method.toUpperCase()} ✓ Table freed`);

      // WhatsApp Cloud auto-receipt dispatch
      const custPhone = orderSnapshot.customerPhone || orderSnapshot.customer?.phone;
      const waConfig = restaurant?.whatsapp || restaurant?.settings?.whatsapp;
      const isWaActive = waConfig?.enabled === true || (waConfig?.enabled !== false && Boolean(waConfig?.phoneNumberId && waConfig?.accessToken));
      if (custPhone && isWaActive) {
        sendWhatsAppReceipt({
          restaurant,
          orderId: orderSnapshot.id,
          customerName: orderSnapshot.customerName || orderSnapshot.customer?.name || '',
          customerPhone: custPhone,
          items: orderSnapshot.items || [],
          total: orderSnapshot.total,
          currency: restaurant?.currency || 'INR',
          paymentMethod: method,
          token: orderSnapshot.token || null
        }).then(waRes => {
          if (waRes.ok) {
            toast.success(`WhatsApp receipt sent to +${waRes.phone}`, { icon: '📲', duration: 3000 });
          } else {
            console.warn('[TableMap] WhatsApp send skipped/failed:', waRes.error);
          }
        }).catch(err => console.warn('[TableMap] WhatsApp send error:', err));
      }

      // Print final settled receipt automatically upon payment collection ONLY if bill wasn't already printed
      if (!selectedOrder.billPrinted) {
        setTimeout(() => {
          try {
            printReceipt({
              restaurant,
              order: orderSnapshot,
              items: orderSnapshot.items || [],
              taxInfo: orderSnapshot.taxInfo,
              staffName: orderSnapshot.staffName || staffDoc?.name || 'Cashier'
            });
          } catch (printErr) {
            console.warn('[TableMap] Receipt print failed on settle:', printErr);
          }
        }, 100);
      }
    } catch (err) { toast.error('Settle failed: ' + err.message); }
    finally { setIsSettling(false); }
  };

  const handlePrintBill = async () => {
    if (!selectedOrder) return;
    printReceipt({
      restaurant,
      order: selectedOrder,
      items: selectedOrder.items,
      taxInfo: selectedOrder.taxInfo,
      staffName: selectedOrder.staffName || staffDoc?.name || (isFloorStaff ? 'Waiter' : 'Cashier'),
      isManual: true
    });
    await markBillPrinted(restaurant.id, selectedOrder.id, selectedOrder.staffName || staffDoc?.name || (isFloorStaff ? 'Waiter' : 'Cashier'));
    toast.success(isFloorStaff ? `Pre-bill printed for Table ${selectedTable?.name || ''}!` : 'Bill sent to printer!');
  };

  const handleAddItems = () => {
    if (!selectedOrder) return;
    loadOrderToCart(selectedOrder);
    toast.success(`Loaded ${selectedTable.name} order to cart`);
    navigate('/pos');
  };

  const handlePayBill = () => {
    if (!selectedOrder) return;
    loadOrderToCart(selectedOrder);
    navigate('/pos', { state: { openPayment: true, returnTo: '/tables' } });
  };

  /* ─── Derived: order status for popover ─────────────────────── */
  const selOrder = selected ? tableOrders[selected] : null;
  const selElapsedMins = selOrder
    ? Math.floor(getOrderElapsedSeconds(selOrder, nowTime) / 60)
    : 0;

  const handleFloorTabClick = useCallback((floor) => {
    if (floor === 'all') {
      setActiveFloor('all');
      setSelected(null);
      const container = document.querySelector('.tm-all-floors-container');
      if (container) {
        container.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }
    if (activeFloor === 'all') {
      const el = document.getElementById(`tm-floor-section-${floor.replace(/\s+/g, '-').toLowerCase()}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    setActiveFloor(floor);
    setSelected(null);
  }, [activeFloor]);

  const filterTable = useCallback((t) => {
    const order = tableOrders[t.id];
    const hasOrder = order && order.status !== 'billed' && order.status !== 'cancelled';
    const effectiveStatus = hasOrder ? 'occupied' : (t.status || 'free');
    const isReserved = !hasOrder && (reservations.some(r => r.tableId === t.id) || t.status === 'reserved');

    if (statusFilter === 'free' && effectiveStatus !== 'free') return false;
    if (statusFilter === 'occupied' && effectiveStatus !== 'occupied') return false;
    if (statusFilter === 'reserved' && !isReserved) return false;

    return true;
  }, [tableOrders, reservations, statusFilter]);

  const renderTableCard = useCallback((t) => {
    const order = tableOrders[t.id];
    const hasOrder = order && order.status !== 'billed' && order.status !== 'cancelled';
    const readyItems = (order?.items || []).filter(i => i.status === 'ready');
    const isFoodReady = hasOrder && (order.status === 'ready' || readyItems.length > 0);
    const effectiveStatus = hasOrder ? 'occupied' : (t.status || 'free');
    const isReserved = !hasOrder && (reservations.some(r => r.tableId === t.id) || t.status === 'reserved');
    const isBilled = order?.status === 'billed';
    const capacity = Number(t.capacity) || 4;
    const shape = t.shape || 'rect';
    const isRound = shape === 'round';
    const isOval = shape === 'oval';
    const isLargeTable = capacity >= 6 && !isRound;

    let elapsedMins = 0;
    if (hasOrder && order) {
      elapsedMins = Math.floor(getOrderElapsedSeconds(order, nowTime) / 60);
    }
    const ec = elapsedColor(elapsedMins);

    let passElapsedSecs = 0;
    if (isFoodReady && order) {
      const readyTs = order.prepCompletedAt || readyItems[0]?.readyAt || order.lastFoodReadyAlert?.timestamp || order.updatedAt;
      if (readyTs) {
        const ms = typeof readyTs === 'number' ? readyTs : new Date(readyTs).getTime();
        if (!isNaN(ms)) {
          passElapsedSecs = Math.max(0, Math.floor((nowTime - ms) / 1000));
        }
      }
    }
    const isPassOverdue = isFoodReady && passElapsedSecs >= 180;
    const passMins = Math.floor(passElapsedSecs / 60);
    const passTimerStr = passMins >= 60
      ? `${Math.floor(passMins / 60)}h ${passMins % 60}m`
      : `${passMins}:${String(passElapsedSecs % 60).padStart(2, '0')}`;
    const itemCount = hasOrder && order?.items ? order.items.reduce((sum, item) => sum + (item.quantity || 1), 0) : 0;

    const statusKey = isFoodReady
      ? (isPassOverdue ? 'ready overdue' : 'ready')
      : isBilled
      ? 'billed'
      : (effectiveStatus === 'occupied' && elapsedMins >= 90)
      ? 'occupied overdue'
      : effectiveStatus === 'occupied'
      ? 'occupied'
      : isReserved
      ? 'reserved'
      : 'free';
    const chairStatus = statusKey.split(' ')[0];

    const isReorderActive = Boolean(canEditLayout && reorderMode);
    const isDraggedCard = isReorderActive && draggedTableId === t.id;
    const isDropTargetCard = isReorderActive && dragOverTableId === t.id && draggedTableId !== t.id;
    const isTapSelectedCard = isReorderActive && reorderSourceId === t.id;

    return (
      <div
        key={t.id}
        draggable={isReorderActive}
        onDragStart={(e) => {
          if (!isReorderActive) return;
          setDraggedTableId(t.id);
          setReorderSourceId(null);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', t.id);
        }}
        onDragOver={(e) => {
          if (!isReorderActive || !draggedTableId || draggedTableId === t.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dragOverTableId !== t.id) setDragOverTableId(t.id);
        }}
        onDragLeave={() => {
          if (dragOverTableId === t.id) setDragOverTableId(null);
        }}
        onDrop={(e) => {
          if (!isReorderActive) return;
          e.preventDefault();
          const sourceId = draggedTableId || e.dataTransfer.getData('text/plain');
          setDraggedTableId(null);
          setDragOverTableId(null);
          if (sourceId && sourceId !== t.id) {
            handleReorderToTarget(sourceId, t);
          }
        }}
        onDragEnd={() => {
          setDraggedTableId(null);
          setDragOverTableId(null);
        }}
        style={isReorderActive ? {
          opacity: isDraggedCard ? 0.45 : 1,
          outline: isDropTargetCard
            ? '2px dashed #3b82f6'
            : isTapSelectedCard
              ? '2px solid #f59e0b'
              : undefined,
          outlineOffset: (isDropTargetCard || isTapSelectedCard) ? 3 : undefined,
          borderRadius: 14,
          cursor: 'grab',
        } : undefined}
        className={`table-3d-item-wrapper ${isLargeTable ? 'tm-card--large' : 'tm-card--standard'} ${isRound ? 'is-round-table' : ''}`}
      >
        <div className={`table-3d-frame ${isRound ? 'round' : ''}`}>
          {/* Surrounding 3D Chair Cushions */}
          <div className={`table-3d-chair chair-top ${isRound ? 'round-chair' : ''} ${chairStatus}`} />
          <div className={`table-3d-chair chair-bottom ${isRound ? 'round-chair' : ''} ${chairStatus}`} />
          <div className={`table-3d-chair chair-left ${isRound ? 'round-chair' : ''} ${chairStatus}`} />
          <div className={`table-3d-chair chair-right ${isRound ? 'round-chair' : ''} ${chairStatus}`} />

          {/* 3D Realistic Tabletop Keycap */}
          <div
          onClick={() => {
            if (isReorderActive) {
              if (!reorderSourceId) {
                setReorderSourceId(t.id);
              } else if (reorderSourceId === t.id) {
                setReorderSourceId(null);
              } else {
                const src = reorderSourceId;
                setReorderSourceId(null);
                handleReorderToTarget(src, t);
              }
              return;
            }
            if (effectiveStatus === 'free') {
              clearCart();
              setTable(t.id, t.name);
              setOrderType('dine-in');
              toast.success(`Order started for ${t.name}`);
              navigate('/pos');
            } else {
              setSelected(t.id);
            }
          }}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (effectiveStatus === 'free') {
                clearCart();
                setTable(t.id, t.name);
                setOrderType('dine-in');
                toast.success(`Order started for ${t.name}`);
                navigate('/pos');
              } else {
                setSelected(t.id);
              }
            }
          }}
          className={`tm-card table-3d-card ${isRound ? 'round' : ''} ${isOval ? 'oval' : ''} ${
            isFoodReady
              ? (isPassOverdue ? 'tm-card--ready ready overdue' : 'tm-card--ready ready')
              : isBilled
              ? 'tm-card--billed billed'
              : (effectiveStatus === 'occupied' && elapsedMins >= 90)
              ? 'tm-card--occupied occupied overdue'
              : effectiveStatus === 'occupied'
              ? 'tm-card--occupied occupied'
              : isReserved
              ? 'tm-card--reserved reserved'
              : 'tm-card--free free'
          } ${selected === t.id ? 'tm-card--selected' : ''}`}
        >
          {/* Status Pill Badge at Top (Only for urgent/special states: READY, Billed, Overdue, Reserved) */}
          {isFoodReady ? (
            <span className={`tm-card-ready-pill ${isPassOverdue ? 'overdue' : ''}`}>
              <Bell size={10} strokeWidth={2.5} />
              <span>{isPassOverdue ? 'PASS' : 'READY'} {passTimerStr}</span>
            </span>
          ) : isBilled ? (
            <span className="table-3d-status-pill billed">
              <span className="tm-status-dot billed" />
              <span>Billed</span>
            </span>
          ) : isReserved ? (
            <span className="table-3d-status-pill reserved">
              <Star size={10} fill="currentColor" />
              <span>Reserved</span>
            </span>
          ) : null}

          {/* Table Name (Prominent, High-Contrast Center) */}
          <div className="table-3d-name-row">
            <span className="tm-card-code table-3d-name">{t.name}</span>
            {order && (order.isOffline || order.id?.startsWith('offline_')) && (
              <span title="Local offline order" className="tm-card-offline-icon">
                <Zap size={10} color="#38bdf8" />
              </span>
            )}
          </div>

          {/* Capacity (Only on Free or Reserved tables — hidden once seated) */}
          {!hasOrder && !isBilled && !isFoodReady && (
            <span className="table-3d-capacity">
              {capacity} {capacity === 1 ? 'seat' : 'seats'}
            </span>
          )}

          {/* Live Order Metrics (if occupied / billed / ready) */}
          {(hasOrder || isBilled || isFoodReady) && order?.total != null && (
            <div className="table-3d-metrics">
              <span className="tm-card-bill-amount table-3d-order-total">
                {String(formatCurrency(order.total, currency) || '').replace(/\.00$/, '')}
              </span>
              {elapsedMins > 0 && (
                <span
                  className="tm-card-elapsed-badge table-3d-elapsed-badge"
                  style={{
                    background: elapsedMins >= 720 ? '#dc2626' : ec.bg,
                    color: elapsedMins >= 720 ? '#ffffff' : ec.color,
                  }}
                  title={formatElapsed(elapsedMins)}
                >
                  <Clock size={10} />
                  <span>{formatElapsedMinutes(elapsedMins)}</span>
                </span>
              )}
            </div>
          )}

          {/* Order note only if present */}
          {order?.note && (
            <span className="table-3d-items-sub">
              {order.note}
            </span>
          )}

          {/* Quick Edit / Reorder Controls if canEditLayout */}
          {canEditLayout && reorderMode ? (
            <>
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 7,
                  left: 8,
                  color: 'var(--color-label-tertiary)',
                  opacity: 0.55,
                  pointerEvents: 'none',
                  display: 'inline-flex',
                  alignItems: 'center'
                }}
              >
                <GripVertical size={13} />
              </span>
              <div
                className="tm-reorder-arrows"
                onClick={e => e.stopPropagation()}
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-icon btn-xs"
                  title={`Move ${t.name} earlier`}
                  aria-label={`Move ${t.name} earlier`}
                  onClick={() => handleMoveTable(t, 'prev')}
                  style={{ width: 22, height: 22, padding: 0, borderRadius: 6 }}
                >
                  <ChevronLeft size={12} />
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-icon btn-xs"
                  title={`Move ${t.name} later`}
                  aria-label={`Move ${t.name} later`}
                  onClick={() => handleMoveTable(t, 'next')}
                  style={{ width: 22, height: 22, padding: 0, borderRadius: 6 }}
                >
                  <ChevronRight size={12} />
                </button>
              </div>
            </>
          ) : canEditLayout && (
            <button
              type="button"
              className="tm-card-edit-btn"
              title={`Configure Table ${t.name}`}
              aria-label={`Configure Table ${t.name}`}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedEditTableId(t.id);
              }}
            >
              <Sliders size={11} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
  }, [tableOrders, reservations, selected, clearCart, setTable, setOrderType, navigate, nowTime, currency, canEditLayout, reorderMode, handleMoveTable, handleReorderToTarget, draggedTableId, dragOverTableId, reorderSourceId]);

  return (
    <div className="tm-root">
      {/* ═══ TOUCH-FIRST CONTROLS BAR ═══ */}
      <div className="tm-controls-bar">
        {/* Left Side: Back to POS, Floor Tabs & Status Filters */}
        <div className="tm-controls-left">
          {/* 3-Way Cashier Peer Switcher: POS | Tables | Orders */}
          <div className="tm-floor-tabs-group pos-peer-switcher" role="navigation" aria-label="Cashier workspaces">
            <button
              type="button"
              id="tablemap-back-to-pos-btn"
              className="tm-floor-tab"
              onClick={() => navigate('/pos')}
              title="POS Terminal"
            >
              <ArrowLeft size={14} strokeWidth={2.2} />
              <span>POS</span>
            </button>
            <button
              type="button"
              className="tm-floor-tab tm-floor-tab--active"
              aria-current="page"
            >
              <span>Tables</span>
            </button>
            <button
              type="button"
              id="tablemap-checks-list-btn"
              className="tm-floor-tab"
              onClick={() => setShowOrdersModal(true)}
              title="Open Checks & Orders"
            >
              <span>Orders</span>
            </button>
          </div>

          {/* Mobile 1-Tap Section Picker Button (replaces horizontal scroll rail on phones) */}
          <button
            type="button"
            className="tm-mobile-section-btn"
            onClick={() => {
              setShowMobileMoreMenu(false);
              setShowMobileSectionModal(true);
            }}
            aria-label="Choose floor section"
          >
            <span className="tm-mobile-section-label">
              {activeFloor === 'all' ? 'All Sections' : activeFloor}
            </span>
            <span className="tm-floor-badge">
              {activeFloor === 'all' ? tables.length : tables.filter(t => (t.floor || 'Ground Floor') === activeFloor).length}
            </span>
            <ChevronDown size={14} style={{ flexShrink: 0, opacity: 0.75 }} />
          </button>

          {/* Floor Navigation Tabs */}
          <div className="tm-floor-tabs-group" role="tablist" aria-label="Floors">
            {allFloors.length > 1 && viewMode === 'grid' && (
              <div className="tm-floor-tab-wrapper">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeFloor === 'all'}
                  className={`tm-floor-tab ${activeFloor === 'all' ? 'tm-floor-tab--active tm-floor-tab--all' : ''}`}
                  onClick={() => handleFloorTabClick('all')}
                  title="View all sections"
                >
                  <span className="tm-floor-name">All</span>
                </button>
              </div>
            )}
            {allFloors.map(floor => {
              const floorCount = tables.filter(t => (t.floor || 'Ground Floor') === floor).length;
              const isCanDelete = canEditLayout && floor !== 'Ground Floor' && floorCount === 0;
              return (
                <div key={floor} className="tm-floor-tab-wrapper">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeFloor === floor}
                    className={`tm-floor-tab ${activeFloor === floor ? 'tm-floor-tab--active' : ''}`}
                    onClick={() => handleFloorTabClick(floor)}
                  >
                    <span className="tm-floor-name">{floor}</span>
                  </button>
                  {isCanDelete && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); handleDeleteFloor(floor); }}
                      className="tm-floor-del-btn"
                      title={`Delete empty floor "${floor}"`}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Side: Seated Filter, Search, Checks & More */}
        <div className="tm-controls-right">
          {/* Minimal Seated Toggle */}
          <div className="tm-filter-pills" role="toolbar" aria-label="Filter tables by status">
            <button
              type="button"
              className={`tm-pill ${statusFilter === 'occupied' ? 'tm-pill--active tm-pill--occupied' : ''}`}
              onClick={() => setStatusFilter(statusFilter === 'occupied' ? 'all' : 'occupied')}
              title="Toggle seated tables only"
            >
              <span className="tm-pill-dot tm-pill-dot--occupied" />
              <span>Seated</span>
              <span className="tm-pill-count">({floorMetrics.occupied})</span>
            </button>
            {floorMetrics.reserved > 0 && (
              <button
                type="button"
                className={`tm-pill ${statusFilter === 'reserved' ? 'tm-pill--active tm-pill--reserved' : ''}`}
                onClick={() => setStatusFilter(statusFilter === 'reserved' ? 'all' : 'reserved')}
              >
                <span className="tm-pill-dot tm-pill-dot--reserved" style={{ display: 'inline-flex', alignItems: 'center' }}>
                  <Star size={10} fill="#eab308" color="#eab308" />
                </span>
                <span>Reserved</span>
                <span className="tm-pill-count">({floorMetrics.reserved})</span>
              </button>
            )}
          </div>

          {/* Done Reordering quick-exit pill (shown on bar only while actively reordering) */}
          {canEditLayout && reorderMode && (
            <button
              type="button"
              id="tablemap-done-reorder-btn"
              className="btn btn-primary btn-sm tm-desktop-only"
              onClick={() => setReorderMode(false)}
              title="Finish reordering tables"
              style={{ height: 36, fontSize: 12.5, fontWeight: 700, gap: 5, padding: '0 12px', flexShrink: 0 }}
            >
              <Check size={14} strokeWidth={2.5} />
              <span>Done Reordering</span>
            </button>
          )}

          {/* Desktop Floor Utilities Dropdown (⋯ keeps top bar clean & room tabs uncrowded) */}
          <div className="tm-desktop-only tm-desktop-more-wrap" ref={desktopMoreMenuRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <button
              type="button"
              id="tablemap-more-btn"
              className={`tm-desktop-more-btn ${(showDesktopMoreMenu || reorderMode) ? 'is-non-default' : ''}`}
              onClick={() => setShowDesktopMoreMenu(v => !v)}
              aria-expanded={showDesktopMoreMenu}
              aria-haspopup="menu"
              aria-label="More floor options"
              title="Add table, add room, bulk create, reorder, print QRs & theme"
            >
              <MoreHorizontal size={17} />
            </button>

            {showDesktopMoreMenu && (
              <div className="pos-more-dropdown" role="menu" aria-label="Floor map options">
                {canEditLayout && (
                  <>
                    <div className="pos-more-section-label">Manage Floor</div>
                    <button
                      type="button"
                      id="tablemap-more-add-table-btn"
                      className="pos-more-item tm-add-table-btn"
                      role="menuitem"
                      onClick={() => { setShowDesktopMoreMenu(false); handleAddTable(); }}
                    >
                      <span className="pos-more-item-left">
                        <Plus size={15} color="#10b981" />
                        <span>Add Table</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      id="tablemap-more-add-room-btn"
                      className="pos-more-item"
                      role="menuitem"
                      onClick={() => { setShowDesktopMoreMenu(false); handleAddFloor(); }}
                    >
                      <span className="pos-more-item-left">
                        <Building2 size={15} />
                        <span>Add Room / Section</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      id="tablemap-more-bulk-btn"
                      className="pos-more-item"
                      role="menuitem"
                      onClick={() => { setShowDesktopMoreMenu(false); handleOpenBulkModal(); }}
                    >
                      <span className="pos-more-item-left">
                        <Wand2 size={15} />
                        <span>Bulk Generate Tables</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      id="tablemap-more-reorder-btn"
                      className="pos-more-item"
                      role="menuitem"
                      onClick={() => {
                        setReorderMode(v => !v);
                        setShowDesktopMoreMenu(false);
                      }}
                    >
                      <span className="pos-more-item-left">
                        <ArrowUpDown size={15} />
                        <span>Reorder Tables</span>
                      </span>
                      <span className="pos-more-pill">{reorderMode ? 'ON' : 'OFF'}</span>
                    </button>
                    <button
                      type="button"
                      id="tablemap-more-print-qr-btn"
                      className="pos-more-item"
                      role="menuitem"
                      disabled={tables.length === 0}
                      onClick={() => { setShowDesktopMoreMenu(false); handlePrintAllQRs(); }}
                    >
                      <span className="pos-more-item-left">
                        <Printer size={15} />
                        <span>Print All QR Codes</span>
                      </span>
                    </button>

                    <div className="pos-more-divider" />
                  </>
                )}

                <div className="pos-more-divider" />

                <div className="pos-more-section-label">Theme</div>
                <div className="pos-more-layout-switch" id="tablemap-more-theme-btn" style={{ gridTemplateColumns: 'repeat(2, 1fr)' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setTheme('sunlight');
                      toast('Sunlight mode enabled', { icon: '☀️', id: 'theme-toast', duration: 2000 });
                    }}
                    className={`pos-more-layout-btn ${!isDarkTheme ? 'active' : ''}`}
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                  >
                    <Sun size={14} />
                    <span>Sunlight</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTheme('dark');
                      toast('Dark mode enabled', { icon: '🌙', id: 'theme-toast', duration: 2000 });
                    }}
                    className={`pos-more-layout-btn ${isDarkTheme ? 'active' : ''}`}
                    style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                  >
                    <Moon size={14} />
                    <span>Dark</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Mobile Overflow Manage Menu Button */}
          <div className="tm-mobile-more-wrap">
            <button
              type="button"
              className="tm-mobile-more-btn"
              onClick={() => setShowMobileMoreMenu(v => !v)}
              aria-label="Table filters and options"
              aria-expanded={showMobileMoreMenu}
            >
              <MoreHorizontal size={17} />
            </button>
          </div>
        </div>
      </div>

      {/* Mobile Floor Options Bottom Sheet (rendered outside .tm-controls-bar backdrop-filter) */}
      {showMobileMoreMenu && (
        <div
          className="modal-overlay tm-mobile-sheet-overlay"
          style={{ zIndex: 1200 }}
          onClick={() => setShowMobileMoreMenu(false)}
        >
          <div
            className="tm-mobile-more-popover tm-mobile-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tm-sheet-handle" />
            <div className="tm-mobile-section-modal-header">
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, letterSpacing: '-0.01em' }}>Floor Options</h3>
              <button
                type="button"
                className="tm-sheet-close-btn"
                onClick={() => setShowMobileMoreMenu(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            {floorMetrics.liveRevenue > 0 && (
              <div className="tm-mobile-more-rev">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="tm-rev-live-dot" />
                  <span>Active Dining</span>
                </div>
                <strong style={{ fontVariantNumeric: 'tabular-nums', fontSize: 14 }}>
                  {formatCurrency(floorMetrics.liveRevenue, currency)}
                </strong>
              </div>
            )}

            <div className="tm-mobile-more-section-label">Table Status</div>
            <div className="tm-mobile-status-segmented">
              <button
                type="button"
                className={`tm-seg-btn ${statusFilter === 'all' ? 'active' : ''}`}
                onClick={() => { setStatusFilter('all'); setShowMobileMoreMenu(false); }}
              >
                <span>All</span>
                <span className="tm-seg-count">{floorTables.length}</span>
              </button>
              <button
                type="button"
                className={`tm-seg-btn ${statusFilter === 'free' ? 'active free' : ''}`}
                onClick={() => { setStatusFilter(statusFilter === 'free' ? 'all' : 'free'); setShowMobileMoreMenu(false); }}
              >
                <span>Free</span>
                <span className="tm-seg-count">{floorMetrics.free}</span>
              </button>
              <button
                type="button"
                className={`tm-seg-btn ${statusFilter === 'occupied' ? 'active occupied' : ''}`}
                onClick={() => { setStatusFilter(statusFilter === 'occupied' ? 'all' : 'occupied'); setShowMobileMoreMenu(false); }}
              >
                <span>Seated</span>
                <span className="tm-seg-count">{floorMetrics.occupied}</span>
              </button>
              {floorMetrics.reserved > 0 && (
                <button
                  type="button"
                  className={`tm-seg-btn ${statusFilter === 'reserved' ? 'active reserved' : ''}`}
                  onClick={() => { setStatusFilter(statusFilter === 'reserved' ? 'all' : 'reserved'); setShowMobileMoreMenu(false); }}
                >
                  <span>Res.</span>
                  <span className="tm-seg-count">{floorMetrics.reserved}</span>
                </button>
              )}
            </div>

            {canEditLayout && (
              <>
                <div className="tm-mobile-more-section-label">Manage Floor</div>
                <div className="tm-mobile-more-actions">
                  <button
                    type="button"
                    className="tm-mobile-action-row"
                    onClick={() => { setShowMobileMoreMenu(false); handleAddTable(); }}
                  >
                    <Plus size={15} color="#10b981" />
                    <span>Add Table</span>
                  </button>
                  <button
                    type="button"
                    className="tm-mobile-action-row"
                    onClick={() => { setShowMobileMoreMenu(false); handleAddFloor(); }}
                  >
                    <Building2 size={15} />
                    <span>Add Room / Section</span>
                  </button>
                  <button
                    type="button"
                    className="tm-mobile-action-row"
                    onClick={() => { setShowMobileMoreMenu(false); handleOpenBulkModal(); }}
                  >
                    <Wand2 size={15} />
                    <span>Bulk Generate Tables</span>
                  </button>
                  <button
                    type="button"
                    className="tm-mobile-action-row"
                    disabled={tables.length === 0}
                    onClick={() => { setShowMobileMoreMenu(false); handlePrintAllQRs(); }}
                  >
                    <Printer size={15} />
                    <span>Print All QR Codes</span>
                  </button>
                </div>
              </>
            )}

            <div className="tm-mobile-more-theme-row">
              <span>Appearance</span>
              <ThemeToggle />
            </div>

            {hasUpdate && (
              <button
                type="button"
                className="tm-mobile-more-item"
                onClick={() => {
                  setShowMobileMoreMenu(false);
                  applyUpdate();
                }}
                style={{
                  marginTop: 8,
                  width: '100%',
                  justifyContent: 'center',
                  gap: 6,
                  background: 'linear-gradient(135deg, #f97316, #ef4444)',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: 10,
                  fontWeight: 700,
                }}
              >
                <RefreshCw size={14} className={isUpdating ? 'animate-spin' : ''} />
                <span>{isUpdating ? 'Updating...' : 'Update App'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Mobile 1-Tap Section Picker Bottom Sheet */}
      {showMobileSectionModal && (
        <div
          className="modal-overlay tm-mobile-sheet-overlay"
          style={{ zIndex: 1200 }}
          onClick={() => setShowMobileSectionModal(false)}
        >
          <div
            className="tm-mobile-section-modal tm-mobile-sheet"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tm-sheet-handle" />
            <div className="tm-mobile-section-modal-header">
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, letterSpacing: '-0.01em' }}>Floor Sections</h3>
              <button
                type="button"
                className="tm-sheet-close-btn"
                onClick={() => setShowMobileSectionModal(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="tm-mobile-section-list">
              {allFloors.length > 1 && (
                <button
                  type="button"
                  className={`tm-mobile-section-item ${activeFloor === 'all' ? 'active' : ''}`}
                  onClick={() => {
                    handleFloorTabClick('all');
                    setShowMobileSectionModal(false);
                  }}
                >
                  <div className="tm-mobile-section-item-left">
                    <span className="tm-section-dot all" />
                    <span className="tm-mobile-section-item-title">All Sections</span>
                  </div>
                  <div className="tm-mobile-section-item-right">
                    <span className="tm-section-count-pill">{tables.length}</span>
                    {activeFloor === 'all' && <Check size={16} color="#10b981" strokeWidth={2.5} />}
                  </div>
                </button>
              )}

              {allFloors.map(floor => {
                const floorCount = tables.filter(t => (t.floor || 'Ground Floor') === floor).length;
                const isSelected = activeFloor === floor;
                return (
                  <button
                    key={floor}
                    type="button"
                    className={`tm-mobile-section-item ${isSelected ? 'active' : ''}`}
                    onClick={() => {
                      handleFloorTabClick(floor);
                      setShowMobileSectionModal(false);
                    }}
                  >
                    <div className="tm-mobile-section-item-left">
                      <span className="tm-section-dot" />
                      <span className="tm-mobile-section-item-title">{floor}</span>
                    </div>
                    <div className="tm-mobile-section-item-right">
                      <span className="tm-section-count-pill">{floorCount}</span>
                      {isSelected && <Check size={16} color="#10b981" strokeWidth={2.5} />}
                    </div>
                  </button>
                );
              })}
            </div>

            {canEditLayout && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ width: '100%', minHeight: 42, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 4 }}
                onClick={() => {
                  setShowMobileSectionModal(false);
                  handleAddFloor();
                }}
              >
                <Plus size={15} /> Add New Room
              </button>
            )}
          </div>
        </div>
      )}

      {/* ═══ REORDER MODE BANNER ═══ */}
      {reorderMode && canEditLayout && viewMode === 'grid' && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '8px 14px',
          marginBottom: 10,
          borderRadius: 10,
          background: 'rgba(59, 130, 246, 0.1)',
          border: '1px solid rgba(59, 130, 246, 0.28)',
          fontSize: 12.5,
          color: 'var(--color-label)'
        }}>
          <span>
            <strong>Reorder Mode:</strong> Drag &amp; drop any table, tap two tables to move, or use <strong>‹</strong> <strong>›</strong> (syncs with POS Table Picker).
            {reorderSourceId && (
              <span style={{ marginLeft: 8, color: '#f59e0b', fontWeight: 700 }}>
                Tap destination table to place…
              </span>
            )}
          </span>
          <button type="button" className="btn btn-primary btn-xs" onClick={() => setReorderMode(false)}>
            Done
          </button>
        </div>
      )}

      {/* ═══ VIEW MODE: QUICK GRID (TOUCH & SMALL DEVICE OPTIMIZED) ═══ */}
      <div
        className={isDesktopViewport && selected && selectedTable ? 'tm-split-shell' : undefined}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          alignItems: 'stretch',
          gap: isDesktopViewport && selected && selectedTable ? 16 : 0,
        }}
      >
        <div
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            order: 2,
          }}
        >
      {viewMode === 'grid' && (
        activeFloor === 'all' && allFloors.length > 1 ? (
          /* Continuous Grouped Scroll across all floors/sections (Petpooja style) */
          <div className="tm-all-floors-container">
            {allFloors.map(floor => {
              const floorTablesRaw = tables.filter(t => getTableFloor(t) === floor);
              const floorTablesFiltered = floorTablesRaw
                .filter(filterTable)
                .sort(compareTables);

              if (floorTablesFiltered.length === 0) return null;

              let fFree = 0, fOccupied = 0, fReserved = 0;
              floorTablesRaw.forEach(t => {
                const order = tableOrders[t.id];
                const isOcc = Boolean(order) || t.status === 'occupied';
                const isRes = !isOcc && (reservations.some(r => r.tableId === t.id) || t.status === 'reserved');
                if (isOcc) fOccupied++;
                else if (isRes) fReserved++;
                else fFree++;
              });

              return (
                <div key={floor} className="tm-all-floors-group" id={`tm-floor-section-${floor.replace(/\s+/g, '-').toLowerCase()}`}>
                  <div className="tm-floor-section-header">
                    <h3 className="tm-floor-section-name">{floor}</h3>
                    <span className="tm-floor-section-summary">
                      {fFree} free
                      {fOccupied > 0 ? ` · ${fOccupied} seated` : ''}
                      {fReserved > 0 ? ` · ${fReserved} reserved` : ''}
                    </span>
                  </div>
                  {floorTablesFiltered.length > 0 ? (
                    <div className={`tm-grid tm-grid--section ${floorTablesRaw.length > 20 || (isDesktopViewport && selected && selectedTable) ? 'tm-grid--dense' : ''}`}>
                      {floorTablesFiltered.map(renderTableCard)}
                    </div>
                  ) : (
                    <div className="tm-empty-state" style={{ padding: '20px 0', fontSize: 13 }}>
                      No matching tables in {floor}.
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className={`tm-grid ${sortedFloorTables.length > 20 || (isDesktopViewport && selected && selectedTable) ? 'tm-grid--dense' : ''}`}>
            {sortedFloorTables.filter(filterTable).map(renderTableCard)}
            {sortedFloorTables.filter(filterTable).length === 0 && (
              <div className="tm-empty-state" style={{ padding: '40px 20px', textAlign: 'center', gridColumn: '1 / -1' }}>
                <div style={{ fontWeight: 700, fontSize: 16, color: 'var(--color-label)', marginBottom: 6 }}>
                  No tables found on this floor
                </div>
                <div style={{ fontSize: 13, color: 'var(--color-label-secondary)', marginBottom: 16 }}>
                  Click below to create a new table for this area
                </div>
                {canEditLayout && (
                  <button type="button" className="btn btn-primary btn-sm" onClick={handleAddTable} style={{ gap: 6, margin: '0 auto' }}>
                    <Plus size={14} /> Add Table
                  </button>
                )}
              </div>
            )}
          </div>
        )
      )}
        </div>

        {/* ═══ TABLE DETAILS MODAL / DOCKED DRAWER ═══ — docked left on desktop, centered sheet on mobile */}
        {selected && selectedTable && (
          <div
            className={isDesktopViewport ? 'tm-docked-drawer-wrap' : 'modal-overlay'}
            style={isDesktopViewport ? {
              width: 420,
              flexShrink: 0,
              order: 1,
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
              minHeight: 0,
              maxHeight: '100%',
              zIndex: 20,
            } : {
              position: 'fixed',
              inset: 0,
              zIndex: 1000,
              background: 'var(--modal-backdrop)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
              backdropFilter: 'blur(5px)',
            }}
            onClick={isDesktopViewport ? undefined : () => setSelected(null)}
          >
            <div
              ref={popoverRef}
              className={isDesktopViewport ? 'tm-split-drawer' : 'animate-scale-in'}
              style={{
                position: 'relative',
                width: '100%',
                height: isDesktopViewport ? '100%' : 'auto',
                maxWidth: isDesktopViewport ? '100%' : '430px',
                maxHeight: isDesktopViewport ? '100%' : '90vh',
                zIndex: 1001,
                overflowY: isDesktopViewport ? 'hidden' : 'auto',
                ...(isDesktopViewport
                  ? {}
                  : { boxShadow: '0 24px 70px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.12)', border: '1px solid var(--color-separator-opaque, rgba(255, 255, 255, 0.1))' }),
                borderRadius: isDesktopViewport ? '16px' : '24px',
                pointerEvents: 'all',
                background: 'var(--color-bg-elevated)',
                display: 'flex',
                flexDirection: 'column',
              }}
              onClick={e => e.stopPropagation()}
            >
              <div key={selectedTable.id} className="tm-drawer-content-swap" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
              {/* ─ Clean Header ─ */}
              <div style={{
                padding: '18px 20px 14px',
                borderBottom: '1px solid var(--color-separator)',
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
              }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h3 style={{ fontSize: 21, fontWeight: 800, margin: 0, color: 'var(--color-label)', letterSpacing: '-0.4px' }}>
                      Table {selectedTable.name}
                    </h3>
                    {selOrder ? (
                      <span style={{
                        fontSize: 11,
                        padding: '3px 10px',
                        fontWeight: 700,
                        borderRadius: 999,
                        background: selOrder.status === 'ready' ? 'rgba(16, 185, 129, 0.2)' : 'rgba(239, 68, 68, 0.14)',
                        color: selOrder.status === 'ready' ? '#10b981' : '#ef4444',
                        border: selOrder.status === 'ready' ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(239, 68, 68, 0.3)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6
                      }}>
                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: selOrder.status === 'ready' ? '#10b981' : '#ef4444' }} />
                        {selOrder.status === 'ready' ? 'Food Ready at Pass' : 'Occupied'}
                      </span>
                    ) : (
                      <span style={{
                        fontSize: 11,
                        padding: '3px 10px',
                        fontWeight: 700,
                        borderRadius: 999,
                        background: 'rgba(16, 185, 129, 0.14)',
                        color: '#10b981',
                        border: '1px solid rgba(16, 185, 129, 0.3)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6
                      }}>
                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#10b981' }} />
                        Available
                      </span>
                    )}
                  </div>

                  {/* Clean single-line subtitle instead of 4 pill boxes */}
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-label-secondary)', marginTop: 6, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    <span>{selectedTable.capacity} Guests</span>
                    {selOrder && (
                      <>
                        <span style={{ opacity: 0.45 }}>·</span>
                        <span style={{ color: selElapsedMins > 60 ? '#f87171' : 'inherit' }}>{formatElapsed(selElapsedMins)}</span>
                        <span style={{ opacity: 0.45 }}>·</span>
                        <span>{selOrder.assignedWaiterName || selOrder.staffName || 'Staff'}</span>
                        <span style={{ opacity: 0.45 }}>·</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>#{selOrder.id.slice(-6).toUpperCase()}</span>
                      </>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {canEditLayout && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      onClick={() => {
                        setSelectedEditTableId(selectedTable.id);
                        setSelected(null);
                      }}
                      title="Edit table name and seating capacity"
                      style={{ height: 36, width: 36, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 10 }}
                      aria-label="Edit table"
                    >
                      <Sliders size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="modal-close-touch"
                    onClick={() => setSelected(null)}
                    title="Close table details"
                    aria-label="Close table details"
                  >
                    <X size={20} strokeWidth={2.4} />
                  </button>
                </div>
              </div>

              {selOrder ? (
                <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 14, flex: 1, minHeight: 0 }}>
                  {/* Stale / Overdue Order Warning Banner */}
                  {selElapsedMins >= 720 && (
                    <div style={{
                      background: 'rgba(239, 68, 68, 0.1)',
                      border: '1.5px solid rgba(239, 68, 68, 0.35)',
                      borderRadius: '12px',
                      padding: '12px 14px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12
                    }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', color: '#dc2626' }}>
                          Overdue Tab ({Math.floor(selElapsedMins / 60)}h old)
                        </span>
                        <span style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                          This order was started in an earlier shift. If the guest has left, clear it to release the table.
                        </span>
                      </div>
                      <button
                        className="btn btn-sm"
                        style={{
                          background: '#dc2626',
                          color: '#fff',
                          fontWeight: 700,
                          fontSize: 12,
                          borderRadius: 8,
                          padding: '6px 14px',
                          border: 'none',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          flexShrink: 0
                        }}
                        onClick={async () => {
                          const isUnpaid = isTableOrderUnpaid(selOrder);
                          const msg = isUnpaid
                            ? `Release ${selectedTable.name} and cancel this unpaid overdue order?`
                            : `Release ${selectedTable.name} and close this paid overdue order?`;
                          if (window.confirm(msg)) {
                            if (isUnpaid) {
                              await updateOrderStatus(restaurant.id, selOrder.id, 'cancelled', {
                                cancelReason: 'Overdue table released'
                              });
                            } else {
                              await updateOrderStatus(restaurant.id, selOrder.id, 'billed');
                            }
                            await freeTable(restaurant.id, selectedTable.id, selOrder.id);
                            setSelected(null);
                            toast.success(`Table ${selectedTable.name} freed!`);
                          }
                        }}
                      >
                        Free Table
                      </button>
                    </div>
                  )}

                  {/* High-Frequency 1-Tap Actions: Add Items (POS) & Print Bill */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, flexShrink: 0 }}>
                    <button
                      className="btn tm-add-items-btn"
                      style={{
                        height: 50,
                        borderRadius: '12px',
                        fontWeight: 700,
                        fontSize: 14,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        touchAction: 'manipulation',
                      }}
                      onClick={handleAddItems}
                      title="Open order in POS to add more items"
                    >
                      <Plus size={18} /> Add Items
                    </button>
                    <button
                      className="btn btn-secondary"
                      style={{
                        height: 50,
                        borderRadius: '12px',
                        fontWeight: 650,
                        fontSize: 14,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        touchAction: 'manipulation',
                        border: selOrder?.billPrinted ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid var(--color-separator-opaque)',
                        color: selOrder?.billPrinted ? '#34d399' : undefined,
                        background: selOrder?.billPrinted ? 'rgba(16, 185, 129, 0.12)' : undefined
                      }}
                      onClick={handlePrintBill}
                      title={selOrder?.billPrinted ? 'Bill already printed. Tap to reprint.' : (isFloorStaff ? 'Print pre-bill estimate for table' : 'Print customer receipt bill')}
                    >
                      <Printer size={17} /> {selOrder?.billPrinted ? '✓ Bill Printed' : (isFloorStaff ? 'Print Pre-Bill' : 'Print Bill')}
                    </button>
                  </div>

                  {/* Special Instructions / Table Note Banner */}
                  {selOrder.note && (
                    <div style={{
                      background: 'rgba(245, 158, 11, 0.1)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      borderRadius: '12px',
                      padding: '10px 14px',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10
                    }}>
                      <FileText size={16} color="#b45309" style={{ flexShrink: 0, marginTop: 2 }} />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', color: '#b45309' }}>
                          Table Note / Instructions
                        </span>
                        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-label)' }}>
                          {selOrder.note}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Order Items Breakdown Box */}
                  <div style={{
                    background: 'var(--color-bg-secondary)',
                    borderRadius: '14px',
                    padding: '12px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    flex: isDesktopViewport ? 1 : undefined,
                    minHeight: 0,
                    border: '1px solid var(--color-separator)'
                  }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 9, flex: isDesktopViewport ? 1 : undefined, maxHeight: isDesktopViewport ? 'none' : '190px', overflowY: 'auto' }}>
                      {(selOrder.items ?? []).map((item, i) => {
                        const { qtyNum, baseLineAmount, addons } = splitItemModifiersForBill(item);
                        const pricedAddons = addons.filter(a => a.lineAmount > 0);
                        const freeAddonNames = addons.filter(a => a.lineAmount <= 0).map(a => a.name);
                        return (
                          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', fontSize: 13 }}>
                              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                                <span style={{
                                  fontSize: 11,
                                  fontWeight: 800,
                                  background: 'var(--color-bg-elevated)',
                                  border: '1px solid var(--color-separator)',
                                  padding: '2px 7px',
                                  borderRadius: 5,
                                  color: 'var(--color-label)',
                                  marginTop: 1,
                                  flexShrink: 0
                                }}>
                                  {qtyNum}×
                                </span>
                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                  <span style={{ color: 'var(--color-label)', fontWeight: 600, fontSize: 13, lineHeight: 1.3, display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    {(() => {
                                      const kStatus = item.status || selOrder.status || 'pending';
                                      const dotColor = kStatus === 'served' ? '#38bdf8' : kStatus === 'ready' ? '#10b981' : kStatus === 'preparing' ? '#60a5fa' : '#f59e0b';
                                      const dotLabel = kStatus === 'served' ? 'Served' : kStatus === 'ready' ? 'Ready at pass' : kStatus === 'preparing' ? 'Preparing in kitchen' : 'Sent to kitchen';
                                      return (
                                        <span
                                          title={dotLabel}
                                          style={{ width: 7, height: 7, borderRadius: '50%', background: dotColor, flexShrink: 0, display: 'inline-block' }}
                                        />
                                      );
                                    })()}
                                    <span>{item.name}</span>
                                    {item.isTakeaway && (
                                      <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 5px', borderRadius: 4, background: 'rgba(245, 158, 11, 0.16)', color: '#f59e0b' }}>PACK</span>
                                    )}
                                  </span>
                                  {(item.variantMatrixSelection || freeAddonNames.length > 0 || item.itemNote || item.notes) && (
                                    <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)', marginTop: 2 }}>
                                      {[
                                        item.variantMatrixSelection ? Object.values(item.variantMatrixSelection).join(' · ') : null,
                                        freeAddonNames.join(', '),
                                        item.itemNote || item.notes
                                      ].filter(Boolean).join(' | ')}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <span style={{ fontWeight: 700, color: 'var(--color-label)', fontVariantNumeric: 'tabular-nums', flexShrink: 0, marginLeft: 8, fontSize: 13 }}>
                                {formatCurrency(baseLineAmount, currency)}
                              </span>
                            </div>
                            {pricedAddons.map((a, aIdx) => (
                              <div key={aIdx} style={{ display: 'flex', justifyContent: 'space-between', paddingLeft: 34, fontSize: 11.5, color: 'var(--color-label-secondary)' }}>
                                <span>+ {a.name}</span>
                                <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>+{formatCurrency(a.lineAmount, currency)}</span>
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                    
                    {/* Subtotal / Discount / Tax & Total Due */}
                    <div style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      paddingTop: 10,
                      marginTop: 2,
                      borderTop: '1px dashed var(--color-separator)'
                    }}>
                      {(Number(selOrder.taxTotal) > 0 || Number(selOrder.discountAmount) > 0) && (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--color-label-secondary)' }}>
                            <span>Subtotal</span>
                            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(selOrder.subtotal ?? selOrder.total ?? 0, currency)}</span>
                          </div>
                          {Number(selOrder.discountAmount) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#10b981' }}>
                              <span>Discount</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>-{formatCurrency(selOrder.discountAmount, currency)}</span>
                            </div>
                          )}
                          {Number(selOrder.taxTotal) > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--color-label-secondary)' }}>
                              <span>Tax</span>
                              <span style={{ fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(selOrder.taxTotal, currency)}</span>
                            </div>
                          )}
                        </>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label-secondary)' }}>Total</span>
                        <span style={{ fontSize: 20, fontWeight: 900, color: 'var(--color-label)', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.4px' }}>
                          {formatCurrency(selOrder.total ?? 0, currency)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Minimal Serve CTA only when food is Ready */}
                  {(selOrder.status === 'ready' || (selOrder.items || []).some(i => i.status === 'ready')) && selOrder.status !== 'served' && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 42, width: '100%', background: '#10b981', color: '#fff', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 13.5, borderRadius: 10 }}
                      onClick={async () => { await markOrderOrItemsServed(restaurant.id, selOrder.id); toast.success('Food Picked Up & Served! ✓'); }}
                    >
                      <Utensils size={15} /> Served
                    </button>
                  )}

                    {/* Settle Bill / Unified Pay Action */}
                    {!isFloorStaff ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        {isTableOrderUnpaid(selOrder) ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{
                              width: '100%',
                              height: 52,
                              borderRadius: 12,
                              fontSize: 15,
                              fontWeight: 800,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              gap: 8,
                              touchAction: 'manipulation',
                            }}
                            onClick={handlePayBill}
                            title="Open payment checkout (Cash, Card, UPI, Split, Discount)"
                          >
                            <CreditCard size={18} />
                            <span>Pay · {formatCurrency(selOrder.total, restaurant?.currency ?? 'INR')}</span>
                          </button>
                        ) : (
                          <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            background: 'rgba(16, 185, 129, 0.12)',
                            border: '1px solid rgba(16, 185, 129, 0.35)',
                            padding: '10px 14px',
                            borderRadius: 'var(--radius-md)',
                            color: '#10b981',
                            fontWeight: 700,
                            fontSize: 13
                          }}>
                            <span>✓ Settled via {selOrder.paymentMethod?.toUpperCase()}</span>
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ height: 30, fontSize: 12, fontWeight: 700 }}
                              onClick={async () => {
                                await updateOrderStatus(restaurant.id, selOrder.id, 'billed');
                                await freeTable(restaurant.id, selectedTable.id);
                                setSelected(null);
                                toast.success('Table freed!');
                              }}
                            >
                              <DoorOpen size={13} /> Free Table
                            </button>
                          </div>
                        )}
                      </div>
                    ) : (
                      /* Waiter / Floor Staff View: Clean Pre-Bill & Cashier Desk Direction */
                      <div>
                        {isTableOrderUnpaid(selOrder) ? (
                          <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            background: 'rgba(59, 130, 246, 0.08)',
                            border: '1px solid rgba(59, 130, 246, 0.22)',
                            padding: '12px 14px',
                            borderRadius: 'var(--radius-md)',
                            gap: 12
                          }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <div style={{
                                width: 34,
                                height: 34,
                                borderRadius: '50%',
                                background: 'rgba(59, 130, 246, 0.14)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}>
                                <Printer size={16} color="#3b82f6" />
                              </div>
                              <div style={{ display: 'flex', flexDirection: 'column' }}>
                                <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)' }}>
                                  Payment at Cashier Desk
                                </span>
                                <span style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                                  Print pre-bill and present to guest for payment
                                </span>
                              </div>
                            </div>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              style={{
                                height: 32,
                                padding: '0 12px',
                                fontWeight: 700,
                                fontSize: 12,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                flexShrink: 0,
                                background: selOrder?.billPrinted ? 'rgba(16, 185, 129, 0.2)' : undefined,
                                border: selOrder?.billPrinted ? '1px solid rgba(16, 185, 129, 0.5)' : undefined,
                                color: selOrder?.billPrinted ? '#34d399' : undefined
                              }}
                              onClick={handlePrintBill}
                              title={selOrder?.billPrinted ? 'Pre-bill already printed. Tap to reprint.' : 'Print pre-bill receipt for guest'}
                            >
                              <Printer size={13} /> {selOrder?.billPrinted ? '✓ Pre-Bill' : 'Pre-Bill'}
                            </button>
                          </div>
                        ) : (
                          <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            background: 'rgba(16, 185, 129, 0.12)',
                            border: '1px solid rgba(16, 185, 129, 0.35)',
                            padding: '10px 14px',
                            borderRadius: 'var(--radius-md)',
                            color: '#10b981',
                            fontWeight: 700,
                            fontSize: 13
                          }}>
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                              <span>✓ Settled via {selOrder.paymentMethod?.toUpperCase()}</span>
                              <span style={{ fontSize: 11, opacity: 0.85, fontWeight: 600 }}>Ready to clear & bus table</span>
                            </div>
                            <button
                              className="btn btn-secondary btn-sm"
                              style={{ height: 30, fontSize: 12, fontWeight: 700 }}
                              onClick={async () => {
                                await updateOrderStatus(restaurant.id, selOrder.id, 'billed');
                                await freeTable(restaurant.id, selectedTable.id);
                                setSelected(null);
                                toast.success('Table freed!');
                              }}
                            >
                              <DoorOpen size={13} /> Free Table
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Secondary Table Actions: Move, Merge, Free */}
                    <div style={{ display: 'flex', gap: 8, paddingTop: 10, borderTop: '1px solid var(--color-separator)', flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ flex: 1, height: 46, fontSize: 13.5, fontWeight: 700, border: '1px solid var(--color-separator)', color: 'var(--color-label-secondary)', borderRadius: 11, touchAction: 'manipulation', gap: 6 }}
                        onClick={() => setShowTransfer(true)}
                      >
                        <ArrowRightLeft size={15} /> Move
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ flex: 1, height: 46, fontSize: 13.5, fontWeight: 700, border: '1px solid var(--color-separator)', color: 'var(--color-label-secondary)', borderRadius: 11, touchAction: 'manipulation', gap: 6 }}
                        onClick={() => setShowMerge(true)}
                      >
                        <GitMerge size={15} /> Merge
                      </button>
                      {!isFloorStaff && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ flex: 1, height: 46, fontSize: 13.5, fontWeight: 700, border: '1px solid var(--color-separator)', color: '#ef4444', borderRadius: 11, touchAction: 'manipulation', gap: 6 }}
                          onClick={async () => {
                            const isUnpaid = isTableOrderUnpaid(selOrder);
                            const msg = isUnpaid
                              ? `Release and free ${selectedTable.name}? The unpaid active order will be cancelled.`
                              : `Close this paid order and free ${selectedTable.name}?`;
                            if (window.confirm(msg)) {
                              if (isUnpaid) {
                                await updateOrderStatus(restaurant.id, selOrder.id, 'cancelled', {
                                  cancelReason: 'Released from Table Map'
                                });
                              } else {
                                await updateOrderStatus(restaurant.id, selOrder.id, 'billed');
                              }
                              await freeTable(restaurant.id, selectedTable.id, selOrder.id);
                              setSelected(null);
                              toast.success(`${selectedTable.name} freed ✓`);
                            }
                          }}
                          title="Clear order and immediately free table"
                        >
                          <DoorOpen size={15} /> Free
                        </button>
                      )}
                    </div>
                </div>
              ) : (
                /* ─ FREE TABLE POPOVER ─ */
                (() => {
                  const resForTable = reservations.find(r => r.tableId === selectedTable.id);
                  if (resForTable) {
                    return (
                      <div className="tm-reservation-card">
                        <div className="tm-res-header" style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Calendar size={13} /> Reserved at {resForTable.time}</div>
                        <div className="tm-res-name">{resForTable.name}</div>
                        <div className="tm-res-detail">{resForTable.phone} · {resForTable.partySize} guests</div>
                        {resForTable.notes && <div className="tm-res-notes">{resForTable.notes}</div>}
                        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                          <button className="btn btn-primary" style={{ flex: 1, height: 36, fontSize: 13, background: '#f59e0b', border: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                            onClick={async () => {
                              try {
                                await updateDoc(doc(db, 'restaurants', restaurant.id, 'reservations', resForTable.id), { status: 'seated' });
                                await updateDoc(doc(db, 'restaurants', restaurant.id, 'tables', selectedTable.id), { status: 'occupied' });
                                toast.success(`Seated ${resForTable.name} at ${selectedTable.name}!`);
                                setSelected(null);
                              } catch (e) { toast.error('Failed: ' + e.message); }
                            }}>
                            <DoorOpen size={14} /> Seat Guest
                          </button>
                          <button className="btn btn-primary" style={{ flex: 1, height: 36, fontSize: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                            onClick={() => { clearCart(); setTable(selectedTable.id, selectedTable.name); setOrderType('dine-in'); toast.success(`Order started for ${selectedTable.name}`); navigate('/pos'); }}>
                            <Zap size={14} /> Start Order
                          </button>
                        </div>
                      </div>
                    );
                  }
                  if (selectedTable.status === 'occupied') {
                    return (
                      <div className="tm-free-cta" style={{ border: '1.5px dashed #f59e0b', borderRadius: 12, padding: 18, background: 'rgba(245, 158, 11, 0.05)' }}>
                        <div className="tm-free-icon" style={{ display: 'flex', justifyContent: 'center' }}><AlertCircle size={28} color="#d97706" /></div>
                        <div className="tm-free-label" style={{ color: '#d97706' }}>Table Marked Busy</div>
                        <div className="tm-free-hint">No active order was found attached to this table. Free it or start a new order.</div>
                        <div style={{ display: 'flex', gap: 8, marginTop: 14, width: '100%' }}>
                          <button
                            className="btn btn-secondary"
                            style={{ flex: 1, height: 40, fontWeight: 700 }}
                            onClick={async () => {
                              await freeTable(restaurant.id, selectedTable.id);
                              setSelected(null);
                              toast.success(`Table ${selectedTable.name} marked free!`);
                            }}
                          >
                            Mark Free
                          </button>
                          <button
                            className="btn btn-primary"
                            style={{ flex: 1, height: 40, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                            onClick={() => {
                              clearCart();
                              setTable(selectedTable.id, selectedTable.name);
                              setOrderType('dine-in');
                              toast.success(`Order started for ${selectedTable.name}`);
                              navigate('/pos');
                            }}
                          >
                            <Zap size={14} /> Start Order
                          </button>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div className="tm-free-cta">
                      <div className="tm-free-icon" style={{ display: 'flex', justifyContent: 'center' }}><Utensils size={32} color="var(--color-label-tertiary)" /></div>
                      <div className="tm-free-label">Table Available</div>
                      <div className="tm-free-hint">Tap to start a new dine-in order</div>
                      <button className="btn btn-primary" style={{ width: '100%', height: 42, marginTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 14, fontWeight: 700 }}
                        onClick={() => { clearCart(); setTable(selectedTable.id, selectedTable.name); setOrderType('dine-in'); toast.success(`Order started for ${selectedTable.name}`); navigate('/pos'); }}>
                        <Zap size={14} /> Start Order for {selectedTable.name}
                      </button>
                    </div>
                  );
                })()
              )}
              </div>
            </div>
          </div>
        )}
      </div>

        {/* ═══ TABLE PROPERTIES MODAL (Edit Table Name & Seats) ═══ */}
        {selectedEditTable && (
          <div
            className="modal-overlay"
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 1100,
              background: 'var(--modal-backdrop)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '16px',
              backdropFilter: 'blur(5px)',
            }}
            onClick={() => setSelectedEditTableId(null)}
          >
            <div
              className="animate-scale-in tm-prop-modal"
              onClick={e => e.stopPropagation()}
            >
              {/* Header */}
              <div className="tm-prop-header">
                <div className="tm-prop-header-left">
                  <div className="tm-prop-header-icon">
                    <LayoutGrid size={17} strokeWidth={2.2} />
                  </div>
                  <div className="tm-prop-header-meta">
                    <h3 className="tm-prop-header-title">
                      Table {selectedEditTable.name}
                    </h3>
                    <span className="tm-prop-header-sub">
                      {selectedEditTable.floor || 'Ground Floor'} · {selectedEditTable.capacity || 4} seats
                    </span>
                  </div>
                </div>
                <div className="tm-prop-header-actions">
                  <button
                    type="button"
                    className="tm-prop-action-btn duplicate"
                    onClick={() => handleDuplicateTable(selectedEditTable)}
                    title="Duplicate table"
                    aria-label="Duplicate table"
                  >
                    <Copy size={15} />
                  </button>
                  {isOwnerOrAdmin && (
                    <button
                      type="button"
                      className="tm-prop-action-btn delete"
                      onClick={() => {
                        const activeOrder = tableOrders[selectedEditTable.id];
                        const hasActiveOrder = (activeOrder && !['billed', 'cancelled'].includes(activeOrder.status)) || selectedEditTable.status === 'occupied';
                        if (hasActiveOrder) {
                          toast.error(`Cannot delete Table ${selectedEditTable.name} while an order is active. Please settle or move the order first.`, { duration: 5000 });
                          return;
                        }
                        if (window.confirm(`Permanently delete Table ${selectedEditTable.name}? This cannot be undone.`)) {
                          deleteTable(restaurant.id, selectedEditTable.id);
                          setSelectedEditTableId(null);
                          toast.success(`Table ${selectedEditTable.name} permanently removed`);
                        }
                      }}
                      title="Delete table (Owner/Admin only)"
                      aria-label="Delete table"
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="tm-prop-close-btn modal-close-touch"
                    onClick={() => setSelectedEditTableId(null)}
                    title="Close table settings"
                    aria-label="Close table settings"
                  >
                    <X size={18} strokeWidth={2.4} />
                  </button>
                </div>
              </div>

              {/* Compact Single-Screen Body */}
              <div className="tm-prop-body">
                {/* Row 1: Name & Floor side-by-side */}
                <div className="tm-prop-two-col">
                  <div className="tm-prop-section fpe-form-group">
                    <label className="tm-prop-label fpe-label">Name</label>
                    <input
                      className="tm-prop-input fpe-input"
                      value={selectedEditTable.name}
                      onChange={e => updateTable(restaurant.id, selectedEditTable.id, { name: e.target.value })}
                      onBlur={e => {
                        const trimmed = (e.target.value || '').trim();
                        if (!trimmed) {
                          updateTable(restaurant.id, selectedEditTable.id, { name: selectedEditTable.name || 'T1' });
                          return;
                        }
                        const duplicate = tables.find(t => t.id !== selectedEditTable.id && (t.floor || 'Ground Floor') === (selectedEditTable.floor || 'Ground Floor') && (t.name || '').trim().toLowerCase() === trimmed.toLowerCase());
                        if (duplicate) {
                          toast.error(`A table named "${trimmed}" already exists on this floor!`);
                        }
                      }}
                      placeholder="e.g. T1"
                    />
                  </div>

                  <div className="tm-prop-section fpe-form-group">
                    <label className="tm-prop-label fpe-label">Floor / Area</label>
                    <select
                      className="tm-prop-input fpe-input"
                      value={selectedEditTable.floor ?? 'Ground Floor'}
                      onChange={e => {
                        const nextFloor = e.target.value;
                        updateTable(restaurant.id, selectedEditTable.id, { floor: nextFloor });
                        setActiveFloor(nextFloor);
                        toast.success(`Moved table to ${nextFloor}`);
                      }}
                    >
                      {allFloors.map(f => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Row 2: Table Shape (Compact 4-in-1 row) */}
                <div className="tm-prop-section">
                  <label className="tm-prop-label">
                    <span>Shape</span>
                  </label>
                  <div className="tm-prop-shape-grid">
                    {[
                      { id: 'rect', label: 'Rect', cls: '' },
                      { id: 'round', label: 'Round', cls: 'round' },
                      { id: 'oval', label: 'Oval', cls: 'oval' },
                    ].map(opt => {
                      const currentShape = selectedEditTable.shape || 'rect';
                      const isSelectedShape = opt.id === 'rect'
                        ? !['round', 'oval'].includes(currentShape)
                        : currentShape === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`tm-prop-shape-card ${isSelectedShape ? 'active' : ''}`}
                          onClick={() => updateTable(restaurant.id, selectedEditTable.id, { shape: opt.id })}
                        >
                          <div className={`tm-shape-icon-table ${opt.cls}`} />
                          <span className="tm-prop-shape-name">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 3: Seats (Presets + Compact Stepper) */}
                <div className="tm-prop-section fpe-form-group">
                  <div className="tm-prop-label fpe-label">
                    <span>Seats</span>
                    <span className={`tm-prop-span-badge ${Number(selectedEditTable.capacity) >= 6 ? 'wide' : 'standard'}`}>
                      {Number(selectedEditTable.capacity) >= 6 ? 'Wide card · 2 cols' : 'Standard · 1 col'}
                    </span>
                  </div>

                  <div className="tm-prop-seats-grid">
                    {[2, 4, 6, 8, 10, 12].map(cap => (
                      <button
                        key={cap}
                        type="button"
                        className={`tm-prop-seat-btn ${Number(selectedEditTable.capacity) === cap ? 'active' : ''}`}
                        onClick={() => updateTable(restaurant.id, selectedEditTable.id, { capacity: cap })}
                      >
                        {cap}p
                      </button>
                    ))}
                  </div>

                  <div className="tm-prop-custom-seats-row">
                    <span className="tm-prop-custom-seats-label">Custom seats</span>
                    <div className="tm-prop-stepper-row">
                      <button
                        type="button"
                        className="tm-prop-stepper-btn"
                        onClick={() => {
                          const cur = Math.max(1, (parseInt(selectedEditTable.capacity, 10) || 4) - 1);
                          updateTable(restaurant.id, selectedEditTable.id, { capacity: cur });
                        }}
                        disabled={Number(selectedEditTable.capacity) <= 1}
                        title="Decrease seats"
                      >
                        <Minus size={14} strokeWidth={2.5} />
                      </button>
                      <input
                        className="tm-prop-stepper-input"
                        type="number"
                        min={1}
                        max={50}
                        value={selectedEditTable.capacity ?? ''}
                        onChange={e => {
                          const val = e.target.value;
                          if (val === '') {
                            updateTable(restaurant.id, selectedEditTable.id, { capacity: '' });
                          } else {
                            const num = parseInt(val, 10);
                            if (!isNaN(num)) updateTable(restaurant.id, selectedEditTable.id, { capacity: num });
                          }
                        }}
                        onBlur={() => {
                          if (!selectedEditTable.capacity || selectedEditTable.capacity < 1) {
                            updateTable(restaurant.id, selectedEditTable.id, { capacity: 1 });
                          } else if (selectedEditTable.capacity > 50) {
                            updateTable(restaurant.id, selectedEditTable.id, { capacity: 50 });
                          }
                        }}
                        placeholder="4"
                        aria-label="Custom seat count"
                      />
                      <button
                        type="button"
                        className="tm-prop-stepper-btn"
                        onClick={() => {
                          const cur = Math.min(50, (parseInt(selectedEditTable.capacity, 10) || 4) + 1);
                          updateTable(restaurant.id, selectedEditTable.id, { capacity: cur });
                        }}
                        disabled={Number(selectedEditTable.capacity) >= 50}
                        title="Increase seats"
                      >
                        <Plus size={14} strokeWidth={2.5} />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Row 4: Optional QR Code Accordion (collapsed by default to keep modal scroll-free) */}
                <div className="tm-prop-qr-accordion">
                  <button
                    type="button"
                    className="tm-prop-qr-toggle"
                    onClick={() => setShowEditTableQr(v => !v)}
                    aria-expanded={showEditTableQr}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <QrCode size={15} />
                      <span>Dine-In Table QR</span>
                    </span>
                    <ChevronDown
                      size={15}
                      style={{
                        transform: showEditTableQr ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.15s ease'
                      }}
                    />
                  </button>

                  {showEditTableQr && (() => {
                    const qrUrl = `${window.location.origin}/order/${restaurant?.id}?tableId=${selectedEditTable.id}&tableName=${encodeURIComponent(selectedEditTable.name)}`;
                    const qrSrc = `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${encodeURIComponent(qrUrl)}`;
                    return (
                      <div className="fpe-qr-card" style={{ padding: '12px', borderRadius: '12px', marginTop: 8 }}>
                        <div className="fpe-qr-wrapper" style={{ padding: '6px', borderRadius: '10px' }}>
                          <img className="fpe-qr-img" src={qrSrc} alt={`QR for Table ${selectedEditTable.name}`} style={{ width: 96, height: 96 }} />
                        </div>
                        <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ flex: 1, height: 36, fontSize: 12, fontWeight: 700, gap: 6, borderRadius: 9 }}
                            onClick={() => window.open(qrSrc, '_blank')}
                          >
                            <Download size={13} /> Download
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ flex: 1, height: 36, fontSize: 12, fontWeight: 700, gap: 6, borderRadius: 9 }}
                            onClick={() => {
                              const pw = window.open('', '_blank');
                              if (!pw) { toast.error('Pop-up blocked'); return; }
                              pw.document.write(`
                                <html>
                                  <head>
                                    <title>Table ${selectedEditTable.name} QR</title>
                                    <style>
                                      body { font-family: sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
                                      .card { border: 2px dashed #999; border-radius: 12px; padding: 24px; text-align: center; width: 220px; }
                                      h2 { margin: 0 0 12px; font-size: 20px; }
                                      p { font-size: 11px; color: #666; margin-top: 10px; }
                                    </style>
                                  </head>
                                  <body>
                                    <div class="card">
                                      <h2>${restaurant?.name || 'Restaurant'}</h2>
                                      <div style="font-weight: 800; font-size: 24px; margin-bottom: 12px;">Table ${selectedEditTable.name}</div>
                                      <img src="${qrSrc}" width="160" height="160" />
                                      <p>Scan to order & pay</p>
                                    </div>
                                    <script>window.onload = function() { setTimeout(function(){ window.print(); }, 500); }</script>
                                  </body>
                                </html>
                              `);
                              pw.document.close();
                            }}
                          >
                            <Printer size={13} /> Print
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Footer */}
              <div className="tm-prop-footer">
                <button
                  type="button"
                  className="tm-prop-done-btn"
                  onClick={() => setSelectedEditTableId(null)}
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

      {/* ═══ MOVE TABLE MODAL ═══ */}
      {showTransfer && selectedTable && selOrder && (
        <div className="modal-overlay" onClick={() => setShowTransfer(false)}>
          <div className="modal animate-slide-up" style={{ maxWidth: 360 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ArrowRightLeft size={16} /> Move Table
              </h3>
              <button
                type="button"
                className="modal-close-touch"
                onClick={() => setShowTransfer(false)}
                title="Close move table"
                aria-label="Close move table"
              >
                <X size={20} strokeWidth={2.4} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ fontSize: 13, color: 'var(--color-label-secondary)', marginBottom: 4 }}>Move order from <strong>{selectedTable.name}</strong> to:</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                {(() => {
                  const vacantTargets = tables.filter(t => {
                    if (t.id === selectedTable.id) return false;
                    const order = tableOrders[t.id];
                    const hasActiveOrder = order && !['billed', 'cancelled', 'void', 'merged'].includes(order.status);
                    return !hasActiveOrder && t.status !== 'occupied' && t.status !== 'reserved';
                  });
                  if (vacantTargets.length === 0) {
                    return (
                      <div style={{ textAlign: 'center', padding: 'var(--space-4)', color: 'var(--color-label-tertiary)' }}>No vacant tables available</div>
                    );
                  }
                  return vacantTargets.map(t => (
                    <button
                      key={t.id}
                      type="button"
                      className="btn btn-secondary"
                      disabled={isTransferring}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', opacity: isTransferring ? 0.6 : 1 }}
                      onClick={async () => {
                        if (isTransferring) return;
                        setIsTransferring(true);
                        try {
                          const res = await useOrderStore.getState().transferTable(restaurant.id, selectedTable.id, t.id, selOrder.id, t.name);
                          if (res.ok) {
                            toast.success(`Moved to ${t.name}!`);
                            setSelected(null);
                            setShowTransfer(false);
                          } else {
                            toast.error('Move failed: ' + res.error);
                          }
                        } finally {
                          setIsTransferring(false);
                        }
                      }}
                    >
                      <span style={{ fontWeight: 700 }}>{t.name}</span>
                      <span style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>{t.capacity} seats</span>
                    </button>
                  ));
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══ MERGE BILLS MODAL ═══ */}
      {showMerge && selectedTable && selOrder && (
        <div className="modal-overlay" onClick={() => setShowMerge(false)}>
          <div className="modal animate-slide-up" style={{ maxWidth: 360 }} onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <GitMerge size={16} /> Merge Bills
              </h3>
              <button
                type="button"
                className="modal-close-touch"
                onClick={() => setShowMerge(false)}
                title="Close merge bills"
                aria-label="Close merge bills"
              >
                <X size={20} strokeWidth={2.4} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <p style={{ fontSize: 13, color: 'var(--color-label-secondary)', marginBottom: 4 }}>Merge <strong>{selectedTable.name}</strong> into:</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 280, overflowY: 'auto' }}>
                {tables.filter(t => {
                  if (t.id === selectedTable.id) return false;
                  const order = tableOrders[t.id];
                  const pm = String(order?.paymentMethod || '').toLowerCase().trim();
                  const isPaid = order?.paid === true || (order?.paid !== false && Boolean(pm) && pm !== 'unpaid' && !pm.includes('unpaid'));
                  const hasActiveOrder = order && !['billed', 'cancelled', 'void', 'merged'].includes(order.status) && !isPaid;
                  return hasActiveOrder;
                }).map(t => (
                  <button key={t.id} type="button" className="btn btn-secondary" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px' }}
                    onClick={async () => {
                      const primaryOrder = tableOrders[t.id];
                      if (!primaryOrder) return;
                      const res = await useOrderStore.getState().mergeTables(restaurant.id, t.id, selectedTable.id, primaryOrder.id, selOrder.id);
                      if (res.ok) { toast.success(`Merged into ${t.name}!`); setSelected(null); setShowMerge(false); }
                      else toast.error('Merge failed: ' + res.error);
                    }}>
                    <span style={{ fontWeight: 700 }}>{t.name}</span>
                    <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-accent)' }}>{formatCurrency(tableOrders[t.id]?.total ?? 0, currency)}</span>
                  </button>
                ))}
                {tables.filter(t => {
                  if (t.id === selectedTable.id) return false;
                  const order = tableOrders[t.id];
                  const pm = String(order?.paymentMethod || '').toLowerCase().trim();
                  const isPaid = order?.paid === true || (order?.paid !== false && Boolean(pm) && pm !== 'unpaid' && !pm.includes('unpaid'));
                  const hasActiveOrder = order && !['billed', 'cancelled', 'void', 'merged'].includes(order.status) && !isPaid;
                  return hasActiveOrder;
                }).length === 0 && (
                  <div style={{ textAlign: 'center', padding: 'var(--space-4)', color: 'var(--color-label-tertiary)' }}>No other occupied tables</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══ UPI SETTLE MODAL ═══ */}
      {upiOrderToSettle && (
        <div
          className="modal-overlay"
          onClick={clearUpiSettle}
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: '16px' }}
        >
          <div
            className="modal"
            style={{ maxWidth: 380, width: '100%', borderRadius: 20, overflow: 'hidden', boxShadow: '0 24px 60px rgba(0,0,0,0.35)', border: '1.5px solid var(--color-separator-opaque)' }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 20px', borderBottom: '1px solid var(--color-separator)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <QrCode size={20} color="#8b5cf6" />
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--color-label)' }}>Collect UPI Payment</h3>
                  <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>{upiOrderToSettle.tableName} · Scan &amp; confirm when paid</span>
                </div>
              </div>
              <button
                type="button"
                className="modal-close-touch"
                onClick={clearUpiSettle}
                title="Close UPI payment"
                aria-label="Close UPI payment"
              >
                <X size={20} strokeWidth={2.4} />
              </button>
            </div>

            {/* Body */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, textAlign: 'center', padding: '20px 20px 12px' }}>
              {/* Amount hero */}
              <div style={{ background: 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 50%, #06b6d4 100%)', borderRadius: 'var(--radius-lg)', padding: '14px 20px', width: '100%' }}>
                <div style={{ fontSize: 10, opacity: 0.8, fontWeight: 700, letterSpacing: '0.1em', marginBottom: 4, color: '#fff' }}>{upiOrderToSettle.tableName?.toUpperCase()} · TOTAL DUE</div>
                <div style={{ fontSize: 30, fontWeight: 800, color: '#fff', letterSpacing: '-0.02em' }}>{formatCurrency(upiOrderToSettle.order?.total ?? 0, currency)}</div>
              </div>

              {restaurant?.upiConfig?.vpa?.trim() ? (
                <>
                  {/* QR Code */}
                  <div style={{ background: '#fff', padding: 12, borderRadius: 'var(--radius-lg)', boxShadow: '0 2px 12px rgba(0,0,0,0.08)', border: '1px solid rgba(0,0,0,0.06)', width: 220, height: 220, display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                    {qrDataUrl
                      ? <img src={qrDataUrl} alt="UPI QR" style={{ width: 196, height: 196, display: 'block', borderRadius: 4 }} />
                      : <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center' }}>
                          <div style={{ width: 28, height: 28, border: '3px solid var(--color-accent)', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
                          <span style={{ color: 'var(--color-label-tertiary)', fontSize: 11 }}>Generating QR…</span>
                        </div>
                    }
                  </div>

                  {/* App logos & VPA */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-label)' }}>Scan with any UPI app</div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {['GPay', 'PhonePe', 'Paytm', 'BHIM'].map(app => (
                        <span key={app} style={{ fontSize: 9, fontWeight: 700, color: 'var(--color-label-secondary)', padding: '2px 6px', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--color-separator-opaque)' }}>{app}</span>
                      ))}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>VPA: <strong style={{ color: 'var(--color-accent)' }}>{restaurant.upiConfig.vpa.trim()}</strong></div>
                  </div>
                </>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 4px' }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-label)' }}>Collect via Counter UPI QR</div>
                  <div style={{ fontSize: 11, color: 'var(--color-label-secondary)', lineHeight: 1.45 }}>
                    No UPI ID configured in Settings — ask the customer to scan your restaurant&apos;s counter QR.
                  </div>
                </div>
              )}

              {/* Ref input */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, width: '100%', textAlign: 'left', borderTop: '1px solid var(--color-separator)', paddingTop: 12 }}>
                <label className="form-label" style={{ fontSize: 11, marginBottom: 0 }}>UPI Transaction Ref (Optional)</label>
                <input className="form-input" placeholder="Last 4–6 digits of UPI Ref No." value={upiRef} onChange={e => setUpiRef(e.target.value)} style={{ height: 34, fontSize: 12 }} />
              </div>
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', gap: 8, padding: '12px 20px', borderTop: '1px solid var(--color-separator)', background: 'var(--color-bg-elevated)' }}>
              <button className="btn btn-secondary" onClick={clearUpiSettle} style={{ flex: '0 0 auto', padding: '0 16px', height: 42, borderRadius: 12 }}>Cancel</button>
              <button
                className="btn btn-success"
                disabled={settlingUpi}
                style={{ flex: 1, height: 42, borderRadius: 12, fontWeight: 800, fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                onClick={async () => {
                  setSettlingUpi(true);
                  try {
                    const orderId = upiOrderToSettle.order?.id;
                    const tableId = upiOrderToSettle.tableId;
                    const total = upiOrderToSettle.order?.total ?? 0;
                    const orderSnapshot = {
                      ...upiOrderToSettle.order,
                      paymentMethod: 'upi',
                      status: 'completed',
                      settledAt: new Date().toISOString()
                    };
                    const settleRes = await settleOrder(restaurant.id, orderId, 'upi', total, upiRef ? { upiRef } : {});
                    if (!settleRes?.ok) {
                      toast.error('Settle failed: ' + (settleRes?.error || 'Could not settle order'));
                      return;
                    }
                    await freeTable(restaurant.id, tableId, orderId);
                    clearUpiSettle();
                    setSelected(null);
                    toast.success('Bill settled via UPI! Table freed.');

                    // Print final receipt automatically upon UPI collection
                    setTimeout(() => {
                      try {
                        printReceipt({
                          restaurant,
                          order: orderSnapshot,
                          items: orderSnapshot.items || [],
                          taxInfo: orderSnapshot.taxInfo,
                          staffName: orderSnapshot.staffName || staffDoc?.name || 'Cashier'
                        });
                      } catch (printErr) {
                        console.warn('[TableMap UPI] Receipt print failed:', printErr);
                      }
                    }, 100);
                  } catch (err) { toast.error('Settle failed: ' + err.message); }
                  finally { setSettlingUpi(false); }
                }}
              >
                {settlingUpi ? <><div style={{ width: 16, height: 16, border: '2px solid rgba(255,255,255,0.4)', borderTopColor: '#fff', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />Settling…</> : <>✓ Confirm Settled</>}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ═══ ADD FLOOR MODAL ═══ */}
      {showAddFloorModal && (
        <div
          className="modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'var(--modal-backdrop)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            backdropFilter: 'blur(5px)',
          }}
          onClick={() => setShowAddFloorModal(false)}
        >
          <div
            className="animate-scale-in"
            style={{
              position: 'relative',
              width: '100%',
              maxWidth: 440,
              background: 'var(--color-bg-elevated)',
              border: '1.5px solid var(--color-separator-opaque)',
              borderRadius: 20,
              boxShadow: '0 24px 60px rgba(0,0,0,0.35)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '16px 20px',
              borderBottom: '1px solid var(--color-separator)',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Building2 size={22} color="#3b82f6" />
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--color-label)' }}>
                    Add New Dining Room / Area
                  </h3>
                  <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                    Organize tables across rooms, patios, bars, or floors
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="modal-close-touch"
                onClick={() => setShowAddFloorModal(false)}
                title="Close add floor"
                aria-label="Close add floor"
              >
                <X size={20} strokeWidth={2.4} />
              </button>
            </div>

            {/* Form Body */}
            <form onSubmit={handleConfirmAddFloor} style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="fpe-form-group">
                <label className="fpe-label">Room or Floor Area Name</label>
                <input
                  autoFocus
                  className="fpe-input"
                  placeholder="e.g. Outdoor Patio, First Floor, VIP Lounge, Bar Area"
                  value={newFloorName}
                  onChange={e => setNewFloorName(e.target.value)}
                />
              </div>

              {/* Quick suggestions */}
              <div>
                <label className="fpe-label" style={{ marginBottom: 6, display: 'block' }}>Quick Room Suggestions</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {['First Floor', 'Outdoor Patio', 'AC VIP Room', 'Bar & Lounge', 'Terrace', 'Private Dining', 'Garden', 'Second Floor', 'Mezzanine'].map(sugg => (
                    <button
                      key={sugg}
                      type="button"
                      className="btn btn-xs btn-ghost"
                      style={{
                        borderRadius: 999,
                        fontSize: 11,
                        background: 'var(--color-bg-secondary)',
                        border: '1px solid var(--color-separator)',
                        padding: '4px 10px',
                        color: newFloorName === sugg ? 'var(--color-accent)' : 'var(--color-label-secondary)',
                        fontWeight: newFloorName === sugg ? 700 : 500
                      }}
                      onClick={() => setNewFloorName(sugg)}
                    >
                      + {sugg}
                    </button>
                  ))}
                </div>
              </div>

              {/* Option to auto-add first table */}
              <label style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '10px 14px',
                background: 'var(--color-bg-secondary)',
                borderRadius: 12,
                border: '1px solid var(--color-separator)',
                cursor: 'pointer',
                fontSize: 12,
                color: 'var(--color-label)'
              }}>
                <input
                  type="checkbox"
                  checked={autoAddFirstTable}
                  onChange={e => setAutoAddFirstTable(e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: '#2563eb' }}
                />
                <span style={{ fontWeight: 600 }}>Create first table automatically (Table 1)</span>
              </label>

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowAddFloorModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  style={{ padding: '0 18px', fontWeight: 700 }}
                  disabled={!newFloorName.trim()}
                >
                  Create Floor
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ═══ BULK TABLE GENERATOR MODAL ═══ */}
      {showBulkModal && (
        <div
          className="modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'var(--modal-backdrop)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            backdropFilter: 'blur(5px)'
          }}
          onClick={() => setShowBulkModal(false)}
        >
          <div
            className="animate-scale-in"
            style={{
              position: 'relative',
              width: '100%',
              maxWidth: 480,
              background: 'var(--color-bg-elevated)',
              border: '1.5px solid var(--color-separator-opaque)',
              borderRadius: 22,
              boxShadow: '0 24px 70px rgba(0,0,0,0.35)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column'
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '18px 22px 14px',
              borderBottom: '1px solid var(--color-separator)',
              background: 'linear-gradient(135deg, rgba(99, 102, 241, 0.08), rgba(139, 92, 246, 0.04))'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Zap size={22} color="#6366f1" />
                <div>
                  <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--color-label)' }}>
                    Bulk Table Generator
                  </h3>
                  <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                    Set up your entire floor plan in seconds
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="modal-close-touch"
                onClick={() => setShowBulkModal(false)}
                title="Close bulk generator"
                aria-label="Close bulk generator"
              >
                <X size={20} strokeWidth={2.4} />
              </button>
            </div>

            {/* Form Body */}
            <form onSubmit={handleExecuteBulkCreate} style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Floor Selection */}
              <div className="fpe-form-group">
                <label className="fpe-label">Target Floor / Area</label>
                <select
                  className="fpe-input"
                  value={bulkFloor}
                  onChange={e => setBulkFloor(e.target.value)}
                >
                  {allFloors.map(f => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              </div>

              {/* Number of Tables */}
              <div className="fpe-form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label className="fpe-label" style={{ margin: 0 }}>Number of Tables to Create</label>
                  <span style={{ fontSize: 12, fontWeight: 800, color: '#6366f1' }}>{bulkCount} Tables</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                  {[4, 6, 8, 10, 12, 16, 20].map(cnt => (
                    <button
                      key={cnt}
                      type="button"
                      className="btn btn-xs btn-ghost"
                      onClick={() => setBulkCount(cnt)}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 8,
                        fontSize: 11,
                        fontWeight: bulkCount === cnt ? 800 : 500,
                        background: bulkCount === cnt ? '#6366f1' : 'var(--color-bg-secondary)',
                        color: bulkCount === cnt ? '#fff' : 'var(--color-label)',
                        border: '1px solid var(--color-separator)'
                      }}
                    >
                      {cnt} Tables
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={1}
                  max={30}
                  className="fpe-input"
                  value={bulkCount}
                  onChange={e => setBulkCount(Math.min(30, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                />
              </div>

              {/* Prefix & Seating Capacity Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="fpe-form-group">
                  <label className="fpe-label">Table Prefix</label>
                  <input
                    className="fpe-input"
                    value={bulkPrefix}
                    onChange={e => setBulkPrefix(e.target.value.toUpperCase())}
                    placeholder="e.g. T, B, G"
                    maxLength={6}
                  />
                </div>

                <div className="fpe-form-group">
                  <label className="fpe-label">Seats per Table</label>
                  <select
                    className="fpe-input"
                    value={bulkCapacity}
                    onChange={e => setBulkCapacity(parseInt(e.target.value, 10) || 4)}
                  >
                    <option value={2}>2 Guests (Bistro)</option>
                    <option value={4}>4 Guests (Standard)</option>
                    <option value={6}>6 Guests (Family)</option>
                    <option value={8}>8 Guests (Banquet)</option>
                  </select>
                </div>
              </div>

              {/* Table Shape */}
              <div className="fpe-form-group">
                <label className="fpe-label">Table Shape</label>
                <div className="fpe-segmented">
                  <button
                    type="button"
                    className={`fpe-segment-btn ${bulkShape === 'rect' ? 'active' : ''}`}
                    onClick={() => setBulkShape('rect')}
                  >
                    <span>▭</span> Rectangle
                  </button>
                  <button
                    type="button"
                    className={`fpe-segment-btn ${bulkShape === 'round' ? 'active' : ''}`}
                    onClick={() => setBulkShape('round')}
                  >
                    <span>○</span> Circle
                  </button>
                </div>
              </div>

              {/* Live Preview Summary Box */}
              <div style={{
                background: 'linear-gradient(135deg, rgba(99, 102, 241, 0.08), rgba(139, 92, 246, 0.04))',
                border: '1px dashed rgba(99, 102, 241, 0.35)',
                borderRadius: 14,
                padding: '12px 14px',
                display: 'flex',
                alignItems: 'center',
                gap: 12
              }}>
                <Sparkles size={22} color="#6366f1" />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: '#6366f1', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                    Instant Creation Preview
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label)' }}>
                    {bulkCount} {bulkShape === 'rect' ? 'Rectangular' : 'Circular'} Tables ({bulkPrefix}1 to {bulkPrefix}{bulkCount})
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--color-label-tertiary)' }}>
                    {bulkCapacity} seats each • Auto-aligned in neat 4-column rows on {bulkFloor}
                  </span>
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 4 }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowBulkModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  style={{
                    padding: '0 20px',
                    fontWeight: 800,
                    background: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
                    border: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <Wand2 size={13} /> Generate {bulkCount} Tables
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ═══ 1-TAP CHECKS / ORDERS LIST OVERLAY ═══ */}
      {showOrdersModal && (
        <ActiveOrdersModal
          isOpen={showOrdersModal}
          onClose={() => setShowOrdersModal(false)}
          onOpenPOS={() => {
            setShowOrdersModal(false);
            navigate('/pos');
          }}
          onOpenTables={() => setShowOrdersModal(false)}
          restaurant={restaurant}
          currency={currency}
          staffName={staffDoc?.name || 'Staff'}
          initialFilter="dine-in"
          onLoadOrderToCart={(order) => {
            loadOrderToCart(order);
            navigate('/pos');
          }}
          onOpenPayment={(opts = {}) => {
            navigate('/pos');
            setTimeout(() => {
              window.dispatchEvent(new CustomEvent('kiwi:open-payment', {
                detail: {
                  defaultMethod: opts?.defaultMethod || null,
                  returnTo: '/tables',
                  returnToOrders: true,
                }
              }));
            }, 80);
          }}
        />
      )}
    </div>
  );
}
