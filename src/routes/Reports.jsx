import { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { useMenuStore } from '../stores/menuStore';
import { useStaffStore } from '../stores/staffStore';
import { useExpenseStore } from '../stores/expenseStore';
import { collection, query, where, getDocs, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { getOrderTimestampMs } from '../utils/timezoneUtils';
import { formatCurrency } from '../utils/formatCurrency';
import { downloadTallyXML, downloadGstr1CSV } from '../utils/tallyExport';
import { BarChart3, TrendingUp, ShoppingCart, CreditCard, Download, Users, Award, Activity, PieChart, X, HeartHandshake, Receipt, FileText, FileSpreadsheet, FileCode, Bot, WalletCards } from 'lucide-react';
import InfoTooltip from '../components/shared/InfoTooltip';
import AiBusinessAdvisorModal from '../components/analytics/AiBusinessAdvisorModal';
import toast from 'react-hot-toast';
import { useBusinessConfig } from '../hooks/useBusinessConfig';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid
} from 'recharts';

export default function Reports() {
  const { restaurant } = useAuthStore();
  const { hasMode, isRetail, isBillOnly } = useBusinessConfig();
  const [period, setPeriod] = useState('today');
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'menu' | 'staff' | 'tips' | 'till_shifts' | 'void_audits'
  const [showAiAdvisor, setShowAiAdvisor] = useState(false);
  const [data, setData] = useState([]);
  const { categories } = useMenuStore();
  const { staff } = useStaffStore();
  const [loading, setLoading] = useState(true);

  // Compute menuItems from categories
  const menuItems = useMemo(() => {
    const allItems = [];
    categories.forEach(cat => {
      if (Array.isArray(cat.items)) {
        cat.items.forEach(item => {
          allItems.push({ ...item, category: item.category || cat.name });
        });
      }
    });
    return allItems;
  }, [categories]);

  // Shifts and void audits states
  const [shifts, setShifts] = useState([]);
  const [voidLogs, setVoidLogs] = useState([]);
  const [loadingShifts, setLoadingShifts] = useState(false);
  const [loadingVoids, setLoadingVoids] = useState(false);
  const [selectedShiftForZReport, setSelectedShiftForZReport] = useState(null);
  const currency = restaurant?.currency ?? 'INR';

  // Live Expenses Subscription
  const { expenses, subscribeExpenses } = useExpenseStore();
  useEffect(() => {
    if (!restaurant?.id) return;
    const unsub = subscribeExpenses(restaurant.id);
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [restaurant?.id, subscribeExpenses]);

  // Helper to trigger loading states when dependencies change
  useEffect(() => {
    const id = setTimeout(() => setLoading(true), 0);
    return () => clearTimeout(id);
  }, [restaurant?.id, period]);

  useEffect(() => {
    const id = setTimeout(() => {
      if (activeTab === 'till_shifts') setLoadingShifts(true);
      if (activeTab === 'void_audits') setLoadingVoids(true);
    }, 0);
    return () => clearTimeout(id);
  }, [restaurant?.id, activeTab]);

  // 1. Fetch completed orders for the selected period
  useEffect(() => {
    if (!restaurant?.id) return;
    const now = new Date();
    const start = new Date();
    if (period === 'today') start.setHours(0, 0, 0, 0);
    if (period === 'week') start.setDate(now.getDate() - 7);
    if (period === 'month') start.setDate(now.getDate() - 30);

    // In production, an unbounded date query on a high-volume collection is dangerous.
    // We limit it to the most recent 1000 orders to prevent OOM/timeouts.
    // For older or full month data in high volume restaurants, a separate 
    // aggregation service/cloud function is required.
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'orders'),
      where('createdAt', '>=', start),
      orderBy('createdAt', 'desc'),
      limit(1000)
    );
    getDocs(q).then(snap => {
      const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));

      // Merge local buffered sales (essential in Local-Only mode and offline scenarios)
      const offlineOrders = (useOfflineQueueStore.getState().queue || []).filter(o => {
        const orderTime = getOrderTimestampMs(o);
        return orderTime && orderTime >= start.getTime() && o.restaurantId === restaurant.id;
      });

      const existingIds = new Set(docs.map(d => d.id));
      const combined = [...docs, ...offlineOrders.filter(o => !existingIds.has(o.id))];
      const salesDocs = combined.filter(d => (d.status === 'billed' || (d.paymentMethod && d.paymentMethod !== 'unpaid')) && d.status !== 'cancelled');

      setData(salesDocs);
      setLoading(false);
    }).catch(err => {
      console.warn("Reports cloud query deferred, loading from local buffer:", err);
      const offlineOrders = (useOfflineQueueStore.getState().queue || []).filter(o => {
        const orderTime = getOrderTimestampMs(o);
        return orderTime && orderTime >= start.getTime() && o.restaurantId === restaurant.id;
      });
      const salesDocs = offlineOrders.filter(d => (d.status === 'billed' || (d.paymentMethod && d.paymentMethod !== 'unpaid')) && d.status !== 'cancelled');
      setData(salesDocs);
      setLoading(false);
    });
  }, [restaurant?.id, period]);

  // 4. Fetch shifts
  useEffect(() => {
    if (!restaurant?.id || activeTab !== 'till_shifts') return;
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'shifts'),
      orderBy('openedAt', 'desc'),
      limit(100)
    );
    const unsub = onSnapshot(q, snap => {
      setShifts(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLoadingShifts(false);
    }, () => setLoadingShifts(false));
    return unsub;
  }, [restaurant?.id, activeTab]);

  // 5. Fetch void logs
  useEffect(() => {
    if (!restaurant?.id || activeTab !== 'void_audits') return;
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'void_logs'),
      orderBy('timestamp', 'desc'),
      limit(100)
    );
    const unsub = onSnapshot(q, snap => {
      setVoidLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLoadingVoids(false);
    }, () => setLoadingVoids(false));
    return unsub;
  }, [restaurant?.id, activeTab]);

  const staffMap = useMemo(() => {
    return staff.reduce((acc, s) => {
      acc[s.id] = s.name;
      return acc;
    }, {});
  }, [staff]);

  // KPI Calculations
  const kpis = useMemo(() => {
    const totalSales = data.reduce((s, d) => s + (d.total ?? 0), 0);
    const totalOrders = data.length;
    const avgOrder = totalOrders ? totalSales / totalOrders : 0;

    const ordersWithPrepTime = data.filter(d => d.prepDuration !== undefined && d.prepDuration !== null);
    const totalPrepDuration = ordersWithPrepTime.reduce((sum, d) => sum + d.prepDuration, 0);
    const avgPrepTime = ordersWithPrepTime.length
      ? Math.round((totalPrepDuration / ordersWithPrepTime.length) / 60 * 10) / 10
      : 0;

    // Unpack split payments for correct method breakdown
    const byPayment = data.reduce((acc, d) => {
      if (d.paymentMethod === 'split' && Array.isArray(d.splitPayments)) {
        d.splitPayments.forEach(p => {
          const method = p.method ?? 'cash';
          acc[method] = (acc[method] ?? 0) + (p.amount ?? 0);
        });
      } else {
        const method = d.paymentMethod ?? 'cash';
        acc[method] = (acc[method] ?? 0) + (d.total ?? 0);
      }
      return acc;
    }, {});

    const byType = data.reduce((acc, d) => {
      acc[d.type ?? 'pos'] = (acc[d.type ?? 'pos'] ?? 0) + 1;
      return acc;
    }, {});

    return { totalSales, totalOrders, avgOrder, avgPrepTime, byPayment, byType };
  }, [data]);

  const { totalSales, totalOrders, avgOrder, avgPrepTime, byPayment, byType } = kpis;

  // Filter expenses matching the active report period
  const periodExpenses = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    return (expenses || []).filter(item => {
      const itemDate = new Date(item.date || item.createdAt);
      if (period === 'today') {
        if (itemDate < startOfToday) return false;
      } else if (period === 'week') {
        const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        if (itemDate < weekAgo) return false;
      } else if (period === 'month') {
        const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        if (itemDate < monthAgo) return false;
      }
      return true;
    });
  }, [expenses, period]);

  const totalPeriodExpenses = useMemo(() => {
    return periodExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }, [periodExpenses]);

  const netOperatingProfit = totalSales - totalPeriodExpenses;
  const profitMargin = totalSales > 0 ? Math.round((netOperatingProfit / totalSales) * 100) : 0;

  // Chart Aggregation Helper (Sales Trend)
  const trendDataInfo = useMemo(() => {
    const getTodayTrend = () => {
      const hours = Array.from({ length: 24 }).map((_, i) => ({ label: `${i}:00`, sales: 0 }));
      data.forEach(order => {
        if (!order.createdAt) return;
        const date = typeof order.createdAt.toDate === 'function' ? order.createdAt.toDate() : new Date(order.createdAt);
        const hour = date.getHours();
        hours[hour].sales += order.total ?? 0;
      });
      return hours;
    };

    const getWeekTrend = () => {
      const days = [];
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        days.push({ dateStr: d.toDateString(), label: dayNames[d.getDay()], sales: 0 });
      }
      data.forEach(order => {
        if (!order.createdAt) return;
        const date = typeof order.createdAt.toDate === 'function' ? order.createdAt.toDate() : new Date(order.createdAt);
        const dateStr = date.toDateString();
        const found = days.find(day => day.dateStr === dateStr);
        if (found) {
          found.sales += order.total ?? 0;
        }
      });
      return days;
    };

    const getMonthTrend = () => {
      const days = [];
      for (let i = 29; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        days.push({ dateStr: d.toDateString(), label, sales: 0 });
      }
      data.forEach(order => {
        if (!order.createdAt) return;
        const date = typeof order.createdAt.toDate === 'function' ? order.createdAt.toDate() : new Date(order.createdAt);
        const dateStr = date.toDateString();
        const found = days.find(day => day.dateStr === dateStr);
        if (found) {
          found.sales += order.total ?? 0;
        }
      });
      return days;
    };

    const trend = period === 'today' ? getTodayTrend() : period === 'week' ? getWeekTrend() : getMonthTrend();
    const maxSales = Math.max(...trend.map(d => d.sales), 100);

    // SVG Chart Plotting Points
    const chartWidth = 540;
    const chartHeight = 160;
    const paddingLeft = 45;
    const paddingTop = 20;

    const pts = trend.map((d, i) => {
      const x = paddingLeft + i * (chartWidth / (trend.length - 1 || 1));
      const y = paddingTop + chartHeight - (d.sales / maxSales) * chartHeight;
      return { x, y, label: d.label, sales: d.sales };
    });

    const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    const area = pts.length > 0
      ? `${path} L ${pts[pts.length - 1].x} ${paddingTop + chartHeight} L ${pts[0].x} ${paddingTop + chartHeight} Z`
      : '';

    return { trendData: trend, maxSales, points: pts, pathD: path, areaD: area, chartWidth, chartHeight, paddingLeft, paddingTop };
  }, [data, period]);

  const { trendData } = trendDataInfo;

  // Hourly Heatmap (Aggregated Order Counts)
  const heatmapInfo = useMemo(() => {
    const hourlyCounts = Array.from({ length: 24 }).fill(0);
    data.forEach(order => {
      if (!order.createdAt) return;
      const date = typeof order.createdAt.toDate === 'function' ? order.createdAt.toDate() : new Date(order.createdAt);
      hourlyCounts[date.getHours()]++;
    });
    const activeHours = [];
    for (let h = 9; h <= 22; h++) {
      const label = `${h % 12 === 0 ? 12 : h % 12} ${h >= 12 ? 'PM' : 'AM'}`;
      activeHours.push({ hour: h, label, count: hourlyCounts[h] });
    }
    const maxCount = Math.max(...activeHours.map(h => h.count), 1);
    return { hourlyData: activeHours, maxHourlyCount: maxCount };
  }, [data]);

  const { hourlyData, maxHourlyCount } = heatmapInfo;

  // Menu Aggregators (Best Sellers)
  const bestSellers = useMemo(() => {
    const counts = {};
    data.forEach(order => {
      if (!Array.isArray(order.items)) return;
      order.items.forEach(item => {
        const key = item.name;
        if (!counts[key]) {
          counts[key] = { name: item.name, qty: 0, revenue: 0, emoji: item.emoji ?? '🍽️' };
        }
        counts[key].qty += item.qty ?? 0;
        counts[key].revenue += (item.price ?? 0) * (item.qty ?? 0);
      });
    });
    return Object.values(counts).sort((a, b) => b.qty - a.qty);
  }, [data]);

  // Menu Aggregators (Slow Movers)
  const slowMovers = useMemo(() => {
    const soldNames = new Set(bestSellers.map(b => b.name));
    return menuItems
      .filter(item => !soldNames.has(item.name))
      .map(item => ({ name: item.name, emoji: item.emoji ?? '🍽️', price: item.price }));
  }, [menuItems, bestSellers]);

  // Staff Leaderboard Aggregator
  const staffLeaderboard = useMemo(() => {
    const staffStats = {};
    data.forEach(order => {
      const sId = order.staffId ?? 'unknown';
      if (!staffStats[sId]) {
        staffStats[sId] = { id: sId, name: staffMap[sId] || (sId === 'unknown' ? 'Self-ordered' : 'Staff ' + sId.slice(-4)), role: '', revenue: 0, count: 0 };
      }
      staffStats[sId].revenue += order.total ?? 0;
      staffStats[sId].count++;
    });
    Object.keys(staffStats).forEach(id => {
      const match = staff.find(s => s.id === id);
      if (match) {
        staffStats[id].role = match.role;
        staffStats[id].name = match.name;
      }
    });
    return Object.values(staffStats).sort((a, b) => b.revenue - a.revenue);
  }, [data, staff, staffMap]);

  // Tips & Gratuity Aggregators
  const tipInfo = useMemo(() => {
    const tipsOrders = data.filter(d => (d.tipAmount ?? 0) > 0);
    const totalTips = data.reduce((s, d) => s + (d.tipAmount ?? 0), 0);
    const avgTip = tipsOrders.length ? totalTips / tipsOrders.length : 0;
    const tipRate = totalOrders ? (tipsOrders.length / totalOrders) * 100 : 0;

    const tipStats = {};
    data.forEach(order => {
      if (!order.tipAmount || order.tipAmount <= 0) return;
      const sId = order.staffId ?? 'unknown';
      if (!tipStats[sId]) {
        tipStats[sId] = { id: sId, name: staffMap[sId] || (sId === 'unknown' ? 'Self-ordered' : 'Staff ' + sId.slice(-4)), tipTotal: 0, tipCount: 0 };
      }
      tipStats[sId].tipTotal += order.tipAmount;
      tipStats[sId].tipCount++;
    });
    Object.keys(tipStats).forEach(id => {
      const match = staff.find(s => s.id === id);
      if (match) tipStats[id].name = match.name;
    });
    const tipLeaderboard = Object.values(tipStats).sort((a, b) => b.tipTotal - a.tipTotal);

    return { tipsOrders, totalTips, avgTip, tipRate, tipLeaderboard };
  }, [data, staff, staffMap, totalOrders]);

  const { tipsOrders, totalTips, avgTip, tipRate, tipLeaderboard } = tipInfo;

  // PDF / Document Export Handler
  const handleExportPDF = () => {
    if (!restaurant) return;
    const win = window.open('', '_blank', 'width=800,height=900');
    if (!win) { toast.error('Please allow popups to export reports.'); return; }

    const bestRows = bestSellers.slice(0, 10).map((b, idx) => `
      <tr>
        <td>#${idx + 1}</td>
        <td>${b.emoji} ${b.name}</td>
        <td style="text-align: center;">${b.qty}</td>
        <td style="text-align: right;">${formatCurrency(b.revenue, currency)}</td>
      </tr>
    `).join('');

    const staffRows = staffLeaderboard.map((s, idx) => `
      <tr>
        <td>#${idx + 1}</td>
        <td>${s.name} ${s.role ? `(${s.role})` : ''}</td>
        <td style="text-align: center;">${s.count}</td>
        <td style="text-align: right;">${formatCurrency(s.revenue, currency)}</td>
      </tr>
    `).join('');

    const tipLeaderboardRows = tipLeaderboard.map((s, idx) => `
      <tr>
        <td>#${idx + 1}</td>
        <td>${s.name}</td>
        <td style="text-align: center;">${s.tipCount}</td>
        <td style="text-align: right;">${formatCurrency(s.tipTotal, currency)}</td>
      </tr>
    `).join('');

    win.document.write(`
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8"/>
<title>POS Sales Report - ${restaurant.name}</title>
<style>
  body { font-family: monospace; font-size: 13px; color: #000; padding: 25px; line-height: 1.4; }
  .header { text-align: center; margin-bottom: 25px; }
  .title { font-size: 20px; font-weight: bold; margin-bottom: 5px; }
  .subtitle { font-size: 12px; color: #555; }
  .divider { border-top: 1px dashed #000; margin: 15px 0; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 20px; }
  .card { border: 1px solid #000; padding: 15px; border-radius: 4px; }
  .card-title { font-weight: bold; font-size: 14px; margin-bottom: 10px; text-transform: uppercase; border-bottom: 1px dashed #000; padding-bottom: 5px; }
  table { width: 100%; border-collapse: collapse; margin-top: 5px; }
  th { text-align: left; font-weight: bold; border-bottom: 1px solid #000; padding: 4px 0; }
  td { padding: 4px 0; vertical-align: top; }
  .stat-row { display: flex; justify-content: space-between; margin-bottom: 4px; }
</style>
</head>
<body>
  <div class="header">
    <div class="title">${restaurant.name.toUpperCase()} SALES REPORT</div>
    <div class="subtitle">Period: ${period.toUpperCase()} | Generated: ${new Date().toLocaleString()}</div>
  </div>
  
  <div class="divider"></div>
  
  <div class="grid">
    <div class="card">
      <div class="card-title">Key Performance Indicators</div>
      <div class="stat-row"><span>Total Revenue:</span> <strong>${formatCurrency(totalSales, currency)}</strong></div>
      <div class="stat-row"><span>Total Orders:</span> <strong>${totalOrders}</strong></div>
      <div class="stat-row"><span>Average Ticket:</span> <strong>${formatCurrency(avgOrder, currency)}</strong></div>
      <div class="stat-row"><span>Average Prep Time:</span> <strong>${avgPrepTime > 0 ? `${avgPrepTime} mins` : 'N/A'}</strong></div>
    </div>
    
    <div class="card">
      <div class="card-title">Revenue by Method</div>
      ${Object.entries(byPayment).map(([method, amt]) => `
        <div class="stat-row"><span style="text-transform: capitalize;">${method}:</span> <span>${formatCurrency(amt, currency)}</span></div>
      `).join('')}
    </div>
  </div>

  <div class="grid" style="margin-bottom: 20px;">
    <div class="card">
      <div class="card-title">Tips & Gratuity Overview</div>
      <div class="stat-row"><span>Total Tips Collected:</span> <strong>${formatCurrency(totalTips, currency)}</strong></div>
      <div class="stat-row"><span>Orders With Tips:</span> <strong>${tipsOrders.length} / ${totalOrders}</strong></div>
      <div class="stat-row"><span>Average Tip Amount:</span> <strong>${avgTip > 0 ? formatCurrency(avgTip, currency) : 'N/A'}</strong></div>
      <div class="stat-row"><span>Tip Attachment Rate:</span> <strong>${tipRate.toFixed(1)}%</strong></div>
    </div>
    <div class="card" style="display: flex; flex-direction: column; justify-content: flex-start;">
      <div class="card-title">Staff Tip Share</div>
      <table style="font-size: 11px;">
        <thead>
          <tr>
            <th style="width: 40px;">Rank</th>
            <th>Staff Name</th>
            <th style="text-align: center; width: 60px;">Tipped</th>
            <th style="text-align: right; width: 90px;">Total Tips</th>
          </tr>
        </thead>
        <tbody>
          ${tipLeaderboardRows || '<tr><td colspan="4" style="text-align:center;">No tips recorded</td></tr>'}
        </tbody>
      </table>
    </div>
  </div>

  <div class="card" style="margin-bottom: 20px;">
    <div class="card-title">Top 10 Best Selling Items</div>
    <table>
      <thead>
        <tr>
          <th style="width: 50px;">Rank</th>
          <th>Item Name</th>
          <th style="text-align: center; width: 80px;">Qty Sold</th>
          <th style="text-align: right; width: 120px;">Revenue</th>
        </tr>
      </thead>
      <tbody>
        ${bestRows || '<tr><td colspan="4" style="text-align:center;">No data available</td></tr>'}
      </tbody>
    </table>
  </div>

  <div class="card">
    <div class="card-title">Staff Sales Leaderboard</div>
    <table>
      <thead>
        <tr>
          <th style="width: 50px;">Rank</th>
          <th>Staff Name</th>
          <th style="text-align: center; width: 80px;">Orders</th>
          <th style="text-align: right; width: 120px;">Revenue Sales</th>
        </tr>
      </thead>
      <tbody>
        ${staffRows || '<tr><td colspan="4" style="text-align:center;">No data available</td></tr>'}
      </tbody>
    </table>
  </div>

  <div class="divider" style="margin-top: 30px;"></div>
  <div style="text-align: center; font-size: 10px; color: #555;">End of report. Generated via DineOS.</div>
</body>
</html>
    `);
    win.document.close();
    win.focus();
    setTimeout(() => { win.print(); win.close(); }, 500);
  };

  // CSV Export Handler
  const handleExportCSV = () => {
    if (!data.length) {
      toast.error('No orders available to export for this period.');
      return;
    }
    const headers = ['Order ID', 'Date', 'Type', 'Table', 'Payment Method', 'Subtotal', 'Tax', 'Tip', 'Total', 'Status'];
    const rows = data.map(o => [
      o.id,
      o.createdAt?.seconds ? new Date(o.createdAt.seconds * 1000).toISOString() : new Date().toISOString(),
      o.type || 'dine-in',
      o.tableName || 'N/A',
      o.paymentMethod || 'cash',
      (o.subtotal || 0).toFixed(2),
      (o.taxAmount || o.taxTotal || 0).toFixed(2),
      (o.tipAmount || 0).toFixed(2),
      (o.total || 0).toFixed(2),
      o.status || 'completed'
    ]);
    const csvContent = [headers.join(','), ...rows.map(r => r.map(cell => `"${cell}"`).join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${restaurant?.name || 'restaurant'}_sales_${period}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success('CSV Export downloaded!');
  };

  // Tally XML Export Handler
  const handleExportTally = () => {
    if (!data.length) {
      toast.error('No orders available to export for Tally.');
      return;
    }
    downloadTallyXML(data, restaurant, `${restaurant?.name || 'restaurant'}_tally_${period}.xml`);
    toast.success('Tally XML vouchers generated & downloaded!');
  };

  // GSTR-1 CA Summary CSV Export Handler
  const handleExportGstr1 = () => {
    if (!data.length) {
      toast.error('No orders available to generate GSTR-1 summary.');
      return;
    }
    downloadGstr1CSV(data, restaurant, `${restaurant?.name || 'restaurant'}_gstr1_${period}.csv`);
    toast.success('GSTR-1 slab & B2B/B2CS summary downloaded!');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
      {/* ── Modern Frosted Header Bar ── */}
      <div className="reports-header-bar">
        <div className="reports-header-left">
          <div className="reports-header-icon">
            <BarChart3 size={15} />
          </div>
          <div className="reports-header-title-wrap">
            <h2 className="reports-header-title">Reports & Analytics</h2>
            <span className="reports-live-badge">
              <span className="reports-live-dot" />
              Live Insights
            </span>
          </div>
        </div>

        {/* Export & AI Advisor Action Group */}
        <div className="reports-header-actions">
          <button
            type="button"
            className="reports-advisor-btn"
            onClick={() => setShowAiAdvisor(true)}
            title="Analyze business with AI Advisor"
          >
            <Bot size={13} />
            <span>Advisor</span>
          </button>
          <button
            type="button"
            className="reports-action-btn"
            onClick={handleExportPDF}
            title="Export reports as PDF"
          >
            <Download size={13} />
            <span>PDF</span>
          </button>
          <button
            type="button"
            className="reports-action-btn"
            onClick={handleExportCSV}
            title="Export reports as CSV spreadsheet"
          >
            <FileSpreadsheet size={13} />
            <span>CSV</span>
          </button>
          {hasMode('tax_reconcile') && (
            <>
              <button
                type="button"
                className="reports-action-btn"
                onClick={handleExportTally}
                title="Export Sales Invoices to Tally ERP 9 / TallyPrime XML"
              >
                <FileCode size={13} />
                <span>Tally</span>
              </button>
              <button
                type="button"
                id="reports-export-gstr1-btn"
                className="reports-action-btn"
                onClick={handleExportGstr1}
                title="Export CA-ready GSTR-1 Slab, B2B/B2CS & SAC Summary"
              >
                <FileSpreadsheet size={13} />
                <span>GSTR-1</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* ── Unified Modern Controls Toolbar ── */}
      <div className="reports-controls-bar">
        {/* Left Side: Report Navigation Tabs */}
        <div className="reports-controls-left">
          <div className="reports-nav-tabs" role="tablist" aria-label="Report sections">
            {[
              { key: 'overview', label: 'Sales Overview', icon: Activity, enabled: true },
              { key: 'menu', label: 'Menu Performance', icon: PieChart, enabled: true },
              { key: 'staff', label: 'Staff Leaderboard', icon: Users, enabled: true },
              { key: 'tips', label: 'Tips & Gratuities', icon: HeartHandshake, enabled: !isRetail && !isBillOnly },
              { key: 'till_shifts', label: 'Cash Shift History', icon: Receipt, enabled: hasMode('till_shift') },
              { key: 'void_audits', label: 'Cancelled Items Log', icon: FileText, enabled: hasMode('audit_shield') }
            ].filter(t => t.enabled).map(t => {
              const Icon = t.icon;
              const active = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={(e) => {
                    setActiveTab(t.key);
                    e.currentTarget?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
                  }}
                  className={`reports-nav-tab ${active ? 'reports-nav-tab--active' : ''}`}
                >
                  <Icon size={13} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Side: Period Segmented Switcher */}
        <div className="reports-controls-right">
          <div className="reports-toolbar-divider" />
          <div className="reports-period-control" role="radiogroup" aria-label="Time period">
            {['today', 'week', 'month'].map(p => {
              const active = period === p;
              return (
                <button
                  key={p}
                  id={`report-period-${p}`}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`reports-period-btn ${active ? 'reports-period-btn--active' : ''}`}
                  onClick={() => setPeriod(p)}
                >
                  {p.charAt(0).toUpperCase() + p.slice(1)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* TAB CONTENTS WITH SMOOTH CROSSFADE */}
      <div key={activeTab} className="reports-tab-pane">
        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            {/* Key Performance Indicators */}
            <div className="card card-padded">
              <h3 className="text-title3" style={{ marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center' }}>
                Key Performance Indicators
                <InfoTooltip text="High-level summary of your restaurant's performance for the selected time period" />
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 'var(--space-4)' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 'var(--weight-bold)' }}>Total Revenue</span>
                  <span className="text-title1" style={{ color: 'var(--color-green)' }}>{formatCurrency(totalSales, currency)}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 'var(--weight-bold)' }}>Total Orders</span>
                  <span className="text-title1">{totalOrders}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 'var(--weight-bold)', display: 'flex', alignItems: 'center' }}>
                    Avg. Bill Size
                    <InfoTooltip text="The typical amount a customer spends per order" size={12} />
                  </span>
                  <span className="text-title1" style={{ color: 'var(--color-orange)' }}>{formatCurrency(avgOrder, currency)}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 'var(--weight-bold)', display: 'flex', alignItems: 'center' }}>
                    Avg Kitchen Time
                    <InfoTooltip text="How long it takes the kitchen to prepare an order on average" size={12} />
                  </span>
                  <span className="text-title1">{avgPrepTime > 0 ? `${avgPrepTime}m` : 'N/A'}</span>
                </div>
              </div>
            </div>

            {/* P&L Financial Summary */}
            <div className="card card-padded" style={{
              background: 'var(--color-bg-elevated)',
              border: '1px solid var(--color-separator)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-3)', flexWrap: 'wrap', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <div style={{
                    width: 32,
                    height: 32,
                    borderRadius: 'var(--radius-sm)',
                    background: 'rgba(16, 185, 129, 0.1)',
                    color: 'var(--color-green, #10b981)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}>
                    <WalletCards size={18} />
                  </div>
                  <div>
                    <h3 className="text-title3" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                      Profit & Loss Overview (Est.)
                      <InfoTooltip text="Calculated as Total Sales minus recorded Operating Expenses and Petty Cash for this period" />
                    </h3>
                    <span style={{ fontSize: '12px', color: 'var(--color-label-secondary)' }}>
                      Sales vs Operating Costs
                    </span>
                  </div>
                </div>
                <Link
                  to="/admin/expenses"
                  className="btn btn-secondary"
                  style={{ fontSize: '12px', padding: '6px 12px', display: 'flex', alignItems: 'center', gap: 6 }}
                >
                  <span>Manage Expenses</span>
                  <span aria-hidden="true">→</span>
                </Link>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 'var(--space-3)' }}>
                <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                  <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Gross Sales</span>
                  <div className="text-title2" style={{ color: 'var(--color-label)', fontWeight: 800, marginTop: 4 }}>
                    {formatCurrency(totalSales, currency)}
                  </div>
                  <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>{totalOrders} completed orders</span>
                </div>

                <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                  <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Operating Expenses</span>
                  <div className="text-title2" style={{ color: 'var(--color-orange, #f59e0b)', fontWeight: 800, marginTop: 4 }}>
                    -{formatCurrency(totalPeriodExpenses, currency)}
                  </div>
                  <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>{periodExpenses.length} vouchers logged</span>
                </div>

                <div style={{
                  padding: 'var(--space-3)',
                  background: netOperatingProfit >= 0 ? 'rgba(16, 185, 129, 0.06)' : 'rgba(239, 68, 68, 0.06)',
                  borderRadius: 'var(--radius-md)',
                  border: netOperatingProfit >= 0 ? '1px solid rgba(16, 185, 129, 0.2)' : '1px solid rgba(239, 68, 68, 0.2)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: '11px', color: 'var(--color-label-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Operating Profit</span>
                    <span style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      padding: '1px 6px',
                      borderRadius: 99,
                      background: netOperatingProfit >= 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                      color: netOperatingProfit >= 0 ? 'var(--color-green, #10b981)' : 'var(--color-red, #ef4444)'
                    }}>
                      {profitMargin}% margin
                    </span>
                  </div>
                  <div className="text-title2" style={{
                    color: netOperatingProfit >= 0 ? 'var(--color-green, #10b981)' : 'var(--color-red, #ef4444)',
                    fontWeight: 800,
                    marginTop: 4
                  }}>
                    {formatCurrency(netOperatingProfit, currency)}
                  </div>
                  <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)' }}>Estimated EBITDA margin</span>
                </div>
              </div>
            </div>

            {/* SVG Trend Chart */}
            <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <h3 className="text-title3" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                📈 Revenue Trend
              </h3>
              <div style={{ height: 260, position: 'relative', width: '100%', marginTop: 'var(--space-3)' }}>
                {loading ? (
                  <div className="skeleton" style={{ height: '100%', borderRadius: 'var(--radius-lg)' }} />
                ) : trendData.length === 0 ? (
                  <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-label-tertiary)' }}>
                    No data available for trend
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={trendData} margin={{ top: 10, right: 10, left: -10, bottom: 0 }}>
                      <defs>
                        <linearGradient id="reports-chart-gradient" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="var(--color-accent)" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="var(--color-accent)" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-separator)" />
                      <XAxis
                        dataKey="label"
                        tickLine={false}
                        axisLine={false}
                        tick={{ fill: 'var(--color-label-tertiary)', fontSize: 10, fontWeight: 600 }}
                      />
                      <YAxis
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={val => Math.round(val)}
                        tick={{ fill: 'var(--color-label-tertiary)', fontSize: 10, fontWeight: 600 }}
                      />
                      <Tooltip content={({ active, payload }) => {
                        if (active && payload && payload.length) {
                          return (
                            <div style={{
                              background: 'var(--color-bg-elevated)',
                              border: '1px solid var(--color-separator)',
                              padding: '10px 14px',
                              borderRadius: 'var(--radius-md)',
                              boxShadow: 'var(--shadow-lg)'
                            }}>
                              <p style={{ margin: 0, fontWeight: 700, fontSize: '13px' }}>{payload[0].payload.label || 'Details'}</p>
                              <p style={{ margin: '4px 0 0 0', color: 'var(--color-accent)', fontWeight: 700, fontSize: '13px' }}>
                                {formatCurrency(payload[0].value, currency)}
                              </p>
                            </div>
                          );
                        }
                        return null;
                      }} />
                      <Area
                        type="monotone"
                        dataKey="sales"
                        stroke="var(--color-accent)"
                        strokeWidth={3}
                        fillOpacity={1}
                        fill="url(#reports-chart-gradient)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* Breakdown cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 'var(--space-4)' }}>
              {/* By Payment Method */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{ marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CreditCard size={18} /> By Payment Method
                </h3>
                {Object.entries(byPayment).map(([method, amt]) => (
                  <div key={method} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-3) 0', borderBottom: '1px solid var(--color-separator)' }}>
                    <span style={{ textTransform: 'capitalize', fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-medium)' }}>
                      {method === 'cash' ? '💵 Cash' : method === 'card' ? '💳 Card' : method === 'terminal' ? '📟 Terminal / EDC' : method === 'upi' ? '📱 UPI' : method === 'split' ? '🔄 Split' : method}
                    </span>
                    <span style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-label)' }}>{formatCurrency(amt, currency)}</span>
                  </div>
                ))}
                {Object.keys(byPayment).length === 0 && !loading && (
                  <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', fontSize: 'var(--text-footnote)', padding: 'var(--space-4)' }}>No transactions found</div>
                )}
              </div>

              {/* By Order Type */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{ marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <PieChart size={18} /> By Order Type
                </h3>
                {Object.entries(byType).map(([type, count]) => (
                  <div key={type} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-3) 0', borderBottom: '1px solid var(--color-separator)' }}>
                    <span style={{ textTransform: 'capitalize', fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-medium)' }}>
                      {type === 'dine-in' ? '🍽️ Dine In' : type === 'online' ? '📱 Online Order' : '🛍️ Takeaway'}
                    </span>
                    <span style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-label)' }}>{count} orders</span>
                  </div>
                ))}
                {Object.keys(byType).length === 0 && !loading && (
                  <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', fontSize: 'var(--text-footnote)', padding: 'var(--space-4)' }}>No orders found</div>
                )}
              </div>
            </div>

            {/* Orders list */}
            <div className="card">
              <div className="card-header">
                <span className="card-title">Completed Orders</span>
                <span className="badge badge-gray">{data.length}</span>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-separator)' }}>
                      {['Time', 'Type', 'Customer/Table', 'Items', 'Payment', 'Total'].map(h => (
                        <th key={h} style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'left', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-semibold)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.slice(0, 50).map(o => (
                      <tr key={o.id} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', whiteSpace: 'nowrap' }}>
                          {getOrderTimestampMs(o) ? new Date(getOrderTimestampMs(o)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                          <span className={`badge ${o.type === 'online' ? 'badge-purple' : o.type === 'dine-in' ? 'badge-blue' : 'badge-orange'}`}>{o.type}</span>
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>
                          {o.customerName || o.tableName || (o.token ? `#${o.token}` : '—')}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', color: 'var(--color-label-secondary)' }}>
                          {(o.items ?? []).length}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                          <span className="badge badge-gray" style={{ textTransform: 'uppercase' }}>{o.paymentMethod}</span>
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 'var(--weight-semibold)' }}>
                          {formatCurrency(o.total ?? 0, o.currency ?? currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {data.length === 0 && !loading && (
                  <div style={{ padding: 'var(--space-8)', textAlign: 'center', color: 'var(--color-label-tertiary)' }}>
                    No completed orders for this period
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: MENU PERFORMANCE */}
        {activeTab === 'menu' && (
          <div className="reports-menu-grid">

            {/* Best Sellers */}
            <div className="card card-padded">
              <h3 className="text-title3" style={{ marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 6 }}>
                🔥 Best Sellers (by Quantity)
              </h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-separator)' }}>
                      <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Rank</th>
                      <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Item</th>
                      <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'center' }}>Qty Sold</th>
                      <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'right' }}>Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bestSellers.map((item, idx) => (
                      <tr key={idx} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 'var(--weight-bold)', color: idx < 3 ? 'var(--color-accent)' : 'var(--color-label-tertiary)', textAlign: 'left' }}>
                          #{idx + 1}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 'var(--weight-semibold)', textAlign: 'left' }}>
                          <span style={{ marginRight: 6 }}>{item.emoji}</span>
                          {item.name}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'center', fontWeight: 'var(--weight-semibold)' }}>
                          {item.qty}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', fontWeight: 'var(--weight-bold)', color: 'var(--color-accent)' }}>
                          {formatCurrency(item.revenue, currency)}
                        </td>
                      </tr>
                    ))}
                    {bestSellers.length === 0 && (
                      <tr>
                        <td colSpan="4" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                          No items sold in this period
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Side panel: Slow movers + Heatmap */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>

              {/* Hourly heatmap */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{ marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  🕒 Hourly Peak Times
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {hourlyData.map(h => (
                    <div key={h.hour} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                      <span style={{ width: 55, fontSize: 10, color: 'var(--color-label-secondary)', fontWeight: 600 }}>{h.label}</span>
                      <div style={{ flex: 1, height: 12, background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-full)', overflow: 'hidden' }}>
                        <div
                          style={{
                            width: `${(h.count / maxHourlyCount) * 100}%`,
                            height: '100%',
                            background: 'linear-gradient(90deg, var(--color-accent) 0%, var(--color-indigo) 100%)',
                            borderRadius: 'var(--radius-full)'
                          }}
                        />
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 'var(--weight-bold)', minWidth: 20, textAlign: 'right' }}>{h.count}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Slow Movers */}
              <div className="card card-padded">
                <h3 className="text-title3" style={{ marginBottom: 'var(--space-2)', display: 'flex', alignItems: 'center', gap: 6, color: 'var(--color-red)' }}>
                  ❄️ Slow Movers (0 Sales)
                </h3>
                <p style={{ fontSize: 11, color: 'var(--color-label-secondary)', marginBottom: 'var(--space-3)' }}>
                  Items currently in the menu with zero sales in the selected period.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', maxHeight: 200, overflowY: 'auto' }}>
                  {slowMovers.map((item, idx) => (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid var(--color-separator)' }}>
                      <span style={{ fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-medium)' }}>
                        <span style={{ marginRight: 6 }}>{item.emoji}</span>
                        {item.name}
                      </span>
                      <span style={{ fontSize: 'var(--text-footnote)', color: 'var(--color-label-secondary)' }}>
                        {formatCurrency(item.price, currency)}
                      </span>
                    </div>
                  ))}
                  {slowMovers.length === 0 && (
                    <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', fontSize: 'var(--text-footnote)', padding: 'var(--space-4)' }}>
                      Awesome! Every menu item has been sold.
                    </div>
                  )}
                </div>
              </div>

            </div>
          </div>
        )}

        {/* TAB 3: STAFF LEADERBOARD */}
        {activeTab === 'staff' && (
          <div className="card card-padded">
            <h3 className="text-title3" style={{ marginBottom: 'var(--space-4)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <Award size={18} color="var(--color-accent)" /> Staff Performance Leaderboard
            </h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-separator)' }}>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Rank</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Staff Member</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Role</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'center' }}>Orders Taken</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'right' }}>Total Sales</th>
                  </tr>
                </thead>
                <tbody>
                  {staffLeaderboard.map((staffMember, idx) => (
                    <tr key={idx} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                      <td style={{ padding: 'var(--space-3) var(--space-4)', fontWeight: 'var(--weight-bold)', color: idx === 0 ? 'var(--color-orange)' : 'var(--color-label-tertiary)', textAlign: 'left' }}>
                        {idx === 0 ? '👑 #1' : `#${idx + 1}`}
                      </td>
                      <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                          <div style={{
                            width: 28, height: 28, borderRadius: '50%',
                            background: idx === 0 ? 'var(--color-orange-light)' : 'var(--color-fill-tertiary)',
                            color: idx === 0 ? 'var(--color-orange)' : 'var(--color-label-secondary)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: 12, fontWeight: 'var(--weight-bold)'
                          }}>
                            {staffMember.name.charAt(0).toUpperCase()}
                          </div>
                          <span style={{ fontWeight: 'var(--weight-semibold)' }}>{staffMember.name}</span>
                        </div>
                      </td>
                      <td style={{ padding: 'var(--space-3) var(--space-4)', textTransform: 'capitalize', color: 'var(--color-label-secondary)', fontSize: 'var(--text-footnote)', textAlign: 'left' }}>
                        {staffMember.role || 'System / Web'}
                      </td>
                      <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'center', fontWeight: 'var(--weight-semibold)' }}>
                        {staffMember.count}
                      </td>
                      <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', fontWeight: 'var(--weight-bold)', color: 'var(--color-green)' }}>
                        {formatCurrency(staffMember.revenue, currency)}
                      </td>
                    </tr>
                  ))}
                  {staffLeaderboard.length === 0 && (
                    <tr>
                      <td colSpan="5" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                        No staff sales recorded
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: TILL SHIFTS */}
        {activeTab === 'till_shifts' && (
          <div className="card">
            <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span className="card-title" style={{ display: 'flex', alignItems: 'center' }}>
                  Cash Shift History
                  <InfoTooltip text="Audit opened and closed till drawers, expected vs actual cash balances, and variance records." />
                </span>
              </div>
              {loadingShifts && <div className="skeleton" style={{ width: 60, height: 20, borderRadius: 4 }} />}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-separator)' }}>
                    {['Opened At', 'Closed At', 'Cashier', 'Status', 'Start Cash', 'Expected Cash', 'Actual Cash', 'Variance', 'Actions'].map(h => (
                      <th key={h} style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'left', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-semibold)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shifts.map(s => {
                    const openedDate = s.openedAt ? new Date(s.openedAt.seconds ? s.openedAt.seconds * 1000 : s.openedAt).toLocaleString() : '—';
                    const closedDate = s.closedAt ? new Date(s.closedAt.seconds ? s.closedAt.seconds * 1000 : s.closedAt).toLocaleString() : '—';
                    const variance = s.variance ?? 0;
                    return (
                      <tr key={s.id} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', whiteSpace: 'nowrap' }}>{openedDate}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', whiteSpace: 'nowrap' }}>{closedDate}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>{s.openedBy}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                          <span className={`badge ${s.status === 'open' ? 'badge-green' : 'badge-gray'}`} style={{ textTransform: 'uppercase' }}>
                            {s.status}
                          </span>
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>{formatCurrency(s.startCash || 0, currency)}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>{formatCurrency(s.expectedCash || 0, currency)}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>
                          {s.status === 'closed' ? formatCurrency(s.actualCash || 0, currency) : '—'}
                        </td>
                        <td style={{
                          padding: 'var(--space-3) var(--space-4)',
                          fontSize: 'var(--text-footnote)',
                          fontWeight: 'var(--weight-bold)',
                          color: s.status !== 'closed' ? 'inherit' : variance === 0 ? 'var(--color-green)' : 'var(--color-red)'
                        }}>
                          {s.status === 'closed' ? formatCurrency(variance, currency) : '—'}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() => setSelectedShiftForZReport(s)}
                          >
                            Z-Report
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {shifts.length === 0 && !loadingShifts && (
                    <tr>
                      <td colSpan="9" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                        No shifts recorded.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: VOID AUDITS */}
        {activeTab === 'void_audits' && (
          <div className="card">
            <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <span className="card-title" style={{ display: 'flex', alignItems: 'center' }}>
                  Cancelled Items Log
                  <InfoTooltip text="Chronological register of manager-authorized voids, cancellations, and spillage write-offs." />
                </span>
              </div>
              {loadingVoids && <div className="skeleton" style={{ width: 60, height: 20, borderRadius: 4 }} />}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-separator)' }}>
                    {['Time', 'Order Ref', 'Table', 'Item Name', 'Price', 'Qty', 'Void Value', 'Cashier', 'Authorized By', 'Reason'].map(h => (
                      <th key={h} style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'left', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-semibold)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {voidLogs.map(l => {
                    const timeStr = l.timestamp ? new Date(l.timestamp.seconds ? l.timestamp.seconds * 1000 : l.timestamp).toLocaleString() : '—';
                    const voidVal = l.value ?? ((l.itemPrice ?? 0) * (l.reducedQty ?? 0));
                    return (
                      <tr key={l.id} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', whiteSpace: 'nowrap' }}>{timeStr}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', color: 'var(--color-label-secondary)' }}>
                          #{l.orderId?.substring(0, 8) || 'N/A'}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>{l.tableName || 'N/A'}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', fontWeight: 'var(--weight-semibold)' }}>{l.itemName}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>{formatCurrency(l.itemPrice || 0, currency)}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', textAlign: 'center' }}>{l.reducedQty}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', fontWeight: 'var(--weight-bold)', color: 'var(--color-red)' }}>
                          {formatCurrency(voidVal, currency)}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>{l.cashierName}</td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', fontWeight: 'var(--weight-semibold)' }}>
                          🔑 {l.managerName}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)' }}>
                          <span className={`badge ${l.reason === 'Burnt/Kitchen Error' ? 'badge-red' :
                            l.reason === 'Customer Rejected' ? 'badge-orange' :
                              l.reason === 'Promotion Comp' ? 'badge-green' :
                                l.reason === 'Spillage' ? 'badge-purple' : 'badge-gray'
                            }`} style={{ fontSize: 9, padding: '2px 6px', textTransform: 'uppercase' }}>
                            {l.reason}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  {voidLogs.length === 0 && !loadingVoids && (
                    <tr>
                      <td colSpan="10" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                        No void logs recorded.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Historic Z-Report Details Modal */}
        {selectedShiftForZReport && (
          <div className="modal-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1001 }}>
            <div className="modal-content" style={{ maxWidth: '400px', width: '100%', padding: 'var(--space-4)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-3)', borderBottom: '1px solid var(--color-separator)', paddingBottom: '8px' }}>
                <h3 style={{ fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-bold)' }}>⎙ Historic Z-Report</h3>
                <button className="btn btn-ghost btn-sm" onClick={() => setSelectedShiftForZReport(null)}>
                  <X size={16} />
                </button>
              </div>

              <div style={{
                background: 'var(--color-bg-tertiary)',
                color: 'var(--color-label)',
                padding: '16px',
                fontFamily: 'monospace',
                fontSize: '11px',
                whiteSpace: 'pre',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-separator)',
                maxHeight: '400px',
                overflowY: 'auto',
                marginBottom: '16px'
              }}>
                {(() => {
                  const z = selectedShiftForZReport;
                  const openedDate = z.openedAt ? new Date(z.openedAt.seconds ? z.openedAt.seconds * 1000 : z.openedAt).toLocaleString() : '';
                  const closedDate = z.closedAt ? new Date(z.closedAt.seconds ? z.closedAt.seconds * 1000 : z.closedAt).toLocaleString() : 'Open Shift';
                  const formatMonospace = (label, value) => {
                    const paddingLen = 38 - label.length - value.length;
                    const pad = paddingLen > 0 ? '.'.repeat(paddingLen) : ' ';
                    return `${label}${pad}${value}\n`;
                  };

                  let report = `======================================\n`;
                  report += `          ${restaurant?.name?.toUpperCase() || 'POS RESTAURANT'}\n`;
                  report += `          HISTORIC Z-REPORT           \n`;
                  report += `======================================\n`;
                  report += `Shift ID: ${z.id?.substring(0, 8) || 'N/A'}\n`;
                  report += `Status: ${z.status?.toUpperCase() || 'N/A'}\n`;
                  report += `Opened By: ${z.openedBy || 'N/A'}\n`;
                  report += `Opened At: ${openedDate}\n`;
                  if (z.status === 'closed') {
                    report += `Closed By: ${z.closedBy || 'N/A'}\n`;
                    report += `Closed At: ${closedDate}\n`;
                  }
                  report += `--------------------------------------\n`;
                  report += formatMonospace('STARTING FLOAT', formatCurrency(z.startCash || 0, currency));
                  report += `--------------------------------------\n`;
                  report += formatMonospace(`CASH SALES (${z.cashSalesCount || 0})`, formatCurrency(z.cashSalesAmount || 0, currency));
                  report += formatMonospace(`CARD SALES (${z.cardSalesCount || 0})`, formatCurrency(z.cardSalesAmount || 0, currency));
                  report += formatMonospace(`UPI SALES (${z.upiSalesCount || 0})`, formatCurrency(z.upiSalesAmount || 0, currency));
                  report += `--------------------------------------\n`;
                  report += formatMonospace('TOTAL SALES', formatCurrency(z.totalSalesAmount || 0, currency));
                  report += `--------------------------------------\n`;
                  const dropsAmt = (z.cashDrops ?? []).reduce((sum, d) => sum + d.amount, 0);
                  const paidOutsAmt = (z.paidOuts ?? []).reduce((sum, p) => sum + p.amount, 0);
                  report += formatMonospace('TOTAL CASH DROPS', `-${formatCurrency(dropsAmt, currency)}`);
                  report += formatMonospace('TOTAL PAID-OUTS', `-${formatCurrency(paidOutsAmt, currency)}`);
                  report += `--------------------------------------\n`;
                  report += formatMonospace('EXPECTED CASH', formatCurrency(z.expectedCash || 0, currency));
                  if (z.status === 'closed') {
                    report += formatMonospace('COUNTED CASH', formatCurrency(z.actualCash || 0, currency));
                    report += formatMonospace('DRAWER VARIANCE', formatCurrency(z.variance || 0, currency));
                  } else {
                    report += `DRAWER CURRENT EXPECTED: ${formatCurrency(z.expectedCash || 0, currency)}\n`;
                  }
                  report += `======================================\n\n`;
                  return report;
                })()}
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ flex: 1 }}
                  onClick={() => {
                    const printWin = window.open('', '_blank', 'width=600,height=600');
                    const z = selectedShiftForZReport;
                    const openedDate = z.openedAt ? new Date(z.openedAt.seconds ? z.openedAt.seconds * 1000 : z.openedAt).toLocaleString() : '';
                    const closedDate = z.closedAt ? new Date(z.closedAt.seconds ? z.closedAt.seconds * 1000 : z.closedAt).toLocaleString() : 'Open Shift';
                    const formatMonospace = (label, value) => {
                      const paddingLen = 38 - label.length - value.length;
                      const pad = paddingLen > 0 ? '.'.repeat(paddingLen) : ' ';
                      return `${label}${pad}${value}\n`;
                    };

                    let report = `======================================\n`;
                    report += `          ${restaurant?.name?.toUpperCase() || 'POS RESTAURANT'}\n`;
                    report += `          HISTORIC Z-REPORT           \n`;
                    report += `======================================\n`;
                    report += `Shift ID: ${z.id?.substring(0, 8) || 'N/A'}\n`;
                    report += `Status: ${z.status?.toUpperCase() || 'N/A'}\n`;
                    report += `Opened By: ${z.openedBy || 'N/A'}\n`;
                    report += `Opened At: ${openedDate}\n`;
                    if (z.status === 'closed') {
                      report += `Closed By: ${z.closedBy || 'N/A'}\n`;
                      report += `Closed At: ${closedDate}\n`;
                    }
                    report += `--------------------------------------\n`;
                    report += formatMonospace('STARTING FLOAT', formatCurrency(z.startCash || 0, currency));
                    report += `--------------------------------------\n`;
                    report += formatMonospace(`CASH SALES (${z.cashSalesCount || 0})`, formatCurrency(z.cashSalesAmount || 0, currency));
                    report += formatMonospace(`CARD SALES (${z.cardSalesCount || 0})`, formatCurrency(z.cardSalesAmount || 0, currency));
                    report += formatMonospace(`UPI SALES (${z.upiSalesCount || 0})`, formatCurrency(z.upiSalesAmount || 0, currency));
                    report += `--------------------------------------\n`;
                    report += formatMonospace('TOTAL SALES', formatCurrency(z.totalSalesAmount || 0, currency));
                    report += `--------------------------------------\n`;
                    const dropsAmt = (z.cashDrops ?? []).reduce((sum, d) => sum + d.amount, 0);
                    const paidOutsAmt = (z.paidOuts ?? []).reduce((sum, p) => sum + p.amount, 0);
                    report += formatMonospace('TOTAL CASH DROPS', `-${formatCurrency(dropsAmt, currency)}`);
                    report += formatMonospace('TOTAL PAID-OUTS', `-${formatCurrency(paidOutsAmt, currency)}`);
                    report += `--------------------------------------\n`;
                    report += formatMonospace('EXPECTED CASH', formatCurrency(z.expectedCash || 0, currency));
                    if (z.status === 'closed') {
                      report += formatMonospace('COUNTED CASH', formatCurrency(z.actualCash || 0, currency));
                      report += formatMonospace('DRAWER VARIANCE', formatCurrency(z.variance || 0, currency));
                    }
                    report += `======================================\n\n`;

                    printWin.document.write(`<html><head><title>Z-Report</title><style>body{font-family:monospace;white-space:pre;padding:20px;color:#18181b;}</style></head><body>${report}</body></html>`);
                    printWin.document.close();
                    printWin.focus();
                    printWin.print();
                    printWin.close();
                  }}
                >
                  🖨️ Print Receipt
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  onClick={() => setSelectedShiftForZReport(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
        {/* TAB: TIPS & GRATUITIES */}
        {activeTab === 'tips' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>

            {/* KPI Summary Cards */}
            <div className="stat-grid">
              {[
                { label: 'Total Tips Collected', value: formatCurrency(totalTips, currency), color: 'var(--color-orange)', bg: 'var(--color-orange-light)', icon: HeartHandshake },
                { label: 'Orders With Tips', value: `${tipsOrders.length} / ${totalOrders}`, color: 'var(--color-green)', bg: 'var(--color-green-light)', icon: ShoppingCart },
                { label: 'Average Tip Amount', value: avgTip > 0 ? formatCurrency(avgTip, currency) : 'N/A', color: 'var(--color-accent)', bg: 'var(--color-accent-light)', icon: BarChart3 },
                { label: 'Tip Attachment Rate', value: `${tipRate.toFixed(1)}%`, color: 'var(--color-purple)', bg: 'var(--color-purple-light)', icon: TrendingUp },
              ].map((kpi, i) => (
                <div key={i} className="stat-card">
                  <div className="stat-card-icon" style={{ background: kpi.bg }}>
                    <kpi.icon size={20} color={kpi.color} />
                  </div>
                  <div className="stat-card-value">{loading ? <div className="skeleton" style={{ height: 28, width: 80, borderRadius: 6 }} /> : kpi.value}</div>
                  <div className="stat-card-label">{kpi.label}</div>
                </div>
              ))}
            </div>

            {/* Staff Tip Leaderboard */}
            <div className="card card-padded">
              <h3 className="text-title3" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 'var(--space-4)' }}>
                <HeartHandshake size={18} color="var(--color-orange)" /> Staff Tip Leaderboard
              </h3>
              {loading ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {[1, 2, 3].map(i => <div key={i} className="skeleton" style={{ height: 48, borderRadius: 8 }} />)}
                </div>
              ) : tipLeaderboard.length === 0 ? (
                <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', padding: 'var(--space-6)' }}>
                  No tips recorded in this period.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {tipLeaderboard.map((s, idx) => (
                    <div key={s.id} style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: 'var(--space-3) var(--space-4)',
                      background: idx === 0 ? 'rgba(255,149,0,0.08)' : 'var(--color-bg-secondary)',
                      borderRadius: 'var(--radius-lg)',
                      border: `1.5px solid ${idx === 0 ? 'rgba(255,149,0,0.3)' : 'var(--color-separator)'}`,
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                        <span style={{
                          width: 28, height: 28, borderRadius: '50%',
                          background: idx === 0 ? 'var(--color-orange)' : 'var(--color-bg-tertiary)',
                          color: idx === 0 ? 'var(--color-on-dark)' : 'var(--color-label-secondary)',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          fontWeight: 'var(--weight-heavy)', fontSize: 12, flexShrink: 0
                        }}>
                          {idx === 0 ? '🏆' : `#${idx + 1}`}
                        </span>
                        <div>
                          <div style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-subhead)' }}>{s.name}</div>
                          <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>{s.tipCount} tipped orders</div>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-orange)', fontSize: 'var(--text-subhead)' }}>
                          {formatCurrency(s.tipTotal, currency)}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--color-label-secondary)' }}>
                          avg {formatCurrency(s.tipTotal / s.tipCount, currency)}/order
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Detailed Tip Log */}
            <div className="card card-padded">
              <h3 className="text-title3" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 'var(--space-4)' }}>
                📋 Tip Transaction Log
              </h3>
              {loading ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {[1, 2, 3, 4].map(i => <div key={i} className="skeleton" style={{ height: 40, borderRadius: 8 }} />)}
                </div>
              ) : tipsOrders.length === 0 ? (
                <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', padding: 'var(--space-6)' }}>
                  No tipped orders for this period.
                </div>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--text-footnote)' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--color-separator)' }}>
                        {['Date & Time', 'Order #', 'Staff', 'Order Total', 'Tip Amount', 'Tip %'].map(h => (
                          <th key={h} style={{ padding: '8px 12px', textAlign: 'left', color: 'var(--color-label-secondary)', fontWeight: 'var(--weight-semibold)', whiteSpace: 'nowrap' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tipsOrders.slice(0, 100).map((order, idx) => {
                        const orderDate = order.createdAt?.toDate ? order.createdAt.toDate() : new Date(order.createdAt);
                        const tipPct = order.subtotal > 0 ? (order.tipAmount / order.subtotal) * 100 : 0;
                        const staffName = order.staffId ? (staffMap[order.staffId] || 'Staff ' + order.staffId.slice(-4)) : '—';
                        return (
                          <tr key={order.id} style={{ borderBottom: '1px solid var(--color-separator)', background: idx % 2 === 0 ? 'transparent' : 'var(--color-bg-secondary)' }}>
                            <td style={{ padding: '8px 12px', whiteSpace: 'nowrap', color: 'var(--color-label-secondary)' }}>
                              {orderDate.toLocaleString()}
                            </td>
                            <td style={{ padding: '8px 12px', fontWeight: 'var(--weight-semibold)' }}>
                              #{order.id?.slice(-6).toUpperCase()}
                            </td>
                            <td style={{ padding: '8px 12px' }}>{staffName}</td>
                            <td style={{ padding: '8px 12px' }}>{formatCurrency(order.total ?? 0, currency)}</td>
                            <td style={{ padding: '8px 12px', fontWeight: 'var(--weight-bold)', color: 'var(--color-orange)' }}>
                              +{formatCurrency(order.tipAmount, currency)}
                            </td>
                            <td style={{ padding: '8px 12px', color: 'var(--color-label-secondary)' }}>
                              {tipPct.toFixed(1)}%
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* AI Business Advisor Modal */}
      <AiBusinessAdvisorModal
        isOpen={showAiAdvisor}
        onClose={() => setShowAiAdvisor(false)}
        orders={data}
        menuItems={menuItems}
        restaurant={restaurant}
        periodLabel={period === 'today' ? "Today's Performance" : (period === 'week' ? "This Week's Performance" : "This Month's Performance")}
      />
    </div>
  );
}
