import { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { useMenuStore } from '../stores/menuStore';
import { useStaffStore } from '../stores/staffStore';
import { useExpenseStore } from '../stores/expenseStore';
import { collection, query, where, getDocs, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useOfflineQueueStore } from '../stores/offlineQueueStore';
import { useSandboxStore } from '../stores/sandboxStore';
import {
  getOrderTimestampMs,
  getBusinessDayRange,
  getBusinessDayRangeForKey,
  getBusinessDayKey,
  getShiftOrderedHours,
  formatCutoffHourLabel,
  isAfterTransactionReset
} from '../utils/timezoneUtils';
import { formatCurrency } from '../utils/formatCurrency';
import { convertRecipeAmount } from '../utils/inventoryUnits';
import { printDaySummaryReport, printTextReport, formatShiftDiscountLines } from '../utils/print';
import { downloadTallyXML, downloadGstr1CSV } from '../utils/tallyExport';
import { BarChart3, TrendingUp, ShoppingCart, CreditCard, Download, Users, Award, Activity, PieChart, X, HeartHandshake, Receipt, FileText, FileSpreadsheet, FileCode, Bot, WalletCards, Printer, Lightbulb, ChevronDown } from 'lucide-react';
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
  const { hasMode } = useBusinessConfig();
  const [period, setPeriod] = useState('today');
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'menu' | 'staff' | 'till_shifts'
  const [shiftsSubTab, setShiftsSubTab] = useState('shifts'); // 'shifts' | 'voids'
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showAiAdvisor, setShowAiAdvisor] = useState(false);
  const [allOrders, setAllOrders] = useState([]);
  const businessDayCutoffHour = restaurant?.businessDayCutoffHour ?? restaurant?.settings?.businessDayCutoffHour ?? 4;
  const sandboxEnabled = useSandboxStore(s => s.enabled);
  const sandboxOrdersByRest = useSandboxStore(s => s.ordersByRestaurant);
  const [customFrom, setCustomFrom] = useState(() => getBusinessDayRange(businessDayCutoffHour, 0).dateKey);
  const [customTo, setCustomTo] = useState(() => getBusinessDayRange(businessDayCutoffHour, 0).dateKey);
  const [customMode, setCustomMode] = useState('day'); // 'day' | 'range'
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

  // Inventory costs for Recipe / COGS Food Margin calculation
  const [inventory, setInventory] = useState([]);
  useEffect(() => {
    if (!restaurant?.id || restaurant?.localStorageOnly || restaurant?.privateSalesMode) return;
    const unsub = onSnapshot(collection(db, 'restaurants', restaurant.id, 'inventory'), snap => {
      setInventory(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, () => {});
    return () => { if (typeof unsub === 'function') unsub(); };
  }, [restaurant?.id, restaurant?.localStorageOnly, restaurant?.privateSalesMode]);

  // Active report date range (aligned to business-day cutoff)
  const activeDateRange = useMemo(() => {
    const todayRange = getBusinessDayRange(businessDayCutoffHour, 0);
    const yesterdayRange = getBusinessDayRange(businessDayCutoffHour, -1);

    if (period === 'custom') {
      const effectiveTo = customMode === 'day' ? customFrom : customTo;
      const fromKey = customFrom <= effectiveTo ? customFrom : effectiveTo;
      const toKey = customFrom <= effectiveTo ? effectiveTo : customFrom;
      const fromRange = getBusinessDayRangeForKey(fromKey, businessDayCutoffHour) || todayRange;
      const toRange = getBusinessDayRangeForKey(toKey, businessDayCutoffHour) || todayRange;
      const isSingleDay = fromKey === toKey;
      return {
        startMs: fromRange.startMs,
        endMs: toRange.endMs,
        fromKey,
        toKey,
        isSingleDay,
        label: isSingleDay ? fromKey : `${fromKey} to ${toKey}`,
      };
    }

    if (period === 'today') {
      return { startMs: todayRange.startMs, endMs: todayRange.endMs, isSingleDay: true, label: 'Today' };
    }
    if (period === 'yesterday') {
      return { startMs: yesterdayRange.startMs, endMs: yesterdayRange.endMs, isSingleDay: true, label: 'Yesterday' };
    }
    if (period === 'week') {
      return {
        startMs: getBusinessDayRange(businessDayCutoffHour, -6).startMs,
        endMs: todayRange.endMs,
        isSingleDay: false,
        label: 'Last 7 Days',
      };
    }
    return {
      startMs: getBusinessDayRange(businessDayCutoffHour, -29).startMs,
      endMs: todayRange.endMs,
      isSingleDay: false,
      label: 'Last 30 Days',
    };
  }, [period, customMode, customFrom, customTo, businessDayCutoffHour]);

  // Helper to trigger loading states when dependencies change
  useEffect(() => {
    const id = setTimeout(() => setLoading(true), 0);
    return () => clearTimeout(id);
  }, [restaurant?.id, period, customMode, customFrom, customTo]);

  useEffect(() => {
    const id = setTimeout(() => {
      if (activeTab === 'till_shifts') {
        if (shiftsSubTab === 'shifts') setLoadingShifts(true);
        if (shiftsSubTab === 'voids') setLoadingVoids(true);
      }
    }, 0);
    return () => clearTimeout(id);
  }, [restaurant?.id, activeTab, shiftsSubTab]);

  // 1. Fetch orders with enough lookback for business-day shifts, custom ranges, 2-day & weekly comparisons
  useEffect(() => {
    if (!restaurant?.id) return;
    if (sandboxEnabled) {
      setAllOrders(sandboxOrdersByRest[restaurant.id] || []);
      setLoading(false);
      return;
    }
    const isCustom = period === 'custom';
    const lookbackDays = period === 'month' ? 61 : 15;
    const { startMs: defaultStartMs } = getBusinessDayRange(businessDayCutoffHour, -lookbackDays);
    const start = new Date(isCustom ? activeDateRange.startMs : defaultStartMs);
    const end = isCustom ? new Date(activeDateRange.endMs) : null;
    const queryLimit = isCustom ? 5000 : period === 'month' ? 4000 : 1500;

    const constraints = [
      where('createdAt', '>=', start),
      ...(end ? [where('createdAt', '<=', end)] : []),
      orderBy('createdAt', 'desc'),
      limit(queryLimit)
    ];

    const q = query(
      collection(db, 'restaurants', restaurant.id, 'orders'),
      ...constraints
    );
    getDocs(q).then(snap => {
      const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));

      // Merge local buffered sales (essential in Local-Only mode and offline scenarios)
      const offlineOrders = (useOfflineQueueStore.getState().queue || []).filter(o => {
        const orderTime = getOrderTimestampMs(o);
        return orderTime &&
          orderTime >= start.getTime() &&
          (!end || orderTime <= end.getTime()) &&
          o.restaurantId === restaurant.id;
      });

      const existingIds = new Set(docs.map(d => d.id));
      const combined = [...docs, ...offlineOrders.filter(o => !existingIds.has(o.id))]
        .filter(d => isAfterTransactionReset(d, restaurant));
      setAllOrders(combined);
      setLoading(false);
    }).catch(err => {
      console.warn("Reports cloud query deferred, loading from local buffer:", err);
      const offlineOrders = (useOfflineQueueStore.getState().queue || []).filter(o => {
        const orderTime = getOrderTimestampMs(o);
        return orderTime &&
          orderTime >= start.getTime() &&
          (!end || orderTime <= end.getTime()) &&
          o.restaurantId === restaurant.id;
      });
      setAllOrders(offlineOrders);
      setLoading(false);
    });
  }, [restaurant?.id, period, businessDayCutoffHour, activeDateRange.startMs, activeDateRange.endMs, sandboxEnabled, sandboxOrdersByRest]);

  const isPaidSaleOrder = (d) =>
    d.status !== 'cancelled' &&
    d.status !== 'void' &&
    d.status !== 'refunded' &&
    d.status !== 'merged' &&
    (d.status === 'billed' || d.status === 'completed' || (d.paid !== false && d.paymentMethod && d.paymentMethod !== 'unpaid') || d.paid === true);

  const getEffectiveOrderMs = (d) =>
    getOrderTimestampMs(d.paidAt) || getOrderTimestampMs(d.updatedAt) || getOrderTimestampMs(d.createdAt);

  // Active period's settled sales orders using business-day cutoff
  const data = useMemo(() => {
    const { startMs: rangeStartMs, endMs: rangeEndMs } = activeDateRange;

    return allOrders.filter(d => {
      if (!isPaidSaleOrder(d)) return false;
      const ts = getEffectiveOrderMs(d);
      return ts && ts >= rangeStartMs && ts <= rangeEndMs;
    });
  }, [allOrders, activeDateRange]);

  // Voided / cancelled orders & discounts in the active period for Leakage Watch
  const leakageStats = useMemo(() => {
    const { startMs: rangeStartMs, endMs: rangeEndMs } = activeDateRange;

    const voided = allOrders.filter(d => {
      if (d.status !== 'cancelled' && d.status !== 'void') return false;
      const ts = getOrderTimestampMs(d.createdAt);
      return ts && ts >= rangeStartMs && ts <= rangeEndMs;
    });
    const voidAmount = voided.reduce((s, d) => s + (Number(d.total) || 0), 0);
    const discountsGiven = data.reduce((s, d) => {
      const rawDisc = Number(d.discountAmount) || 0;
      const ptsDisc = Number(d.pointsDiscount) || 0;
      if (d.isComplimentary) {
        return s + Math.max(rawDisc, Number(d.subtotal) || 0) + ptsDisc;
      }
      return s + rawDisc + ptsDisc;
    }, 0);
    return { voidCount: voided.length, voidAmount, discountsGiven };
  }, [allOrders, data, activeDateRange]);

  // 4. Fetch shifts (isolated in Sandbox mode)
  useEffect(() => {
    if (!restaurant?.id || activeTab !== 'till_shifts') return;
    if (sandboxEnabled) {
      setShifts([]);
      setLoadingShifts(false);
      return;
    }
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'shifts'),
      orderBy('openedAt', 'desc'),
      limit(100)
    );
    const unsub = onSnapshot(q, snap => {
      setShifts(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(s => isAfterTransactionReset(s, restaurant)));
      setLoadingShifts(false);
    }, () => setLoadingShifts(false));
    return unsub;
  }, [restaurant?.id, activeTab, sandboxEnabled]);

  // 5. Fetch void logs when viewing Void Log inside Shifts tab (isolated in Sandbox mode)
  useEffect(() => {
    if (!restaurant?.id || activeTab !== 'till_shifts') return;
    if (hasMode('till_shift') && shiftsSubTab !== 'voids') return;
    if (sandboxEnabled) {
      setVoidLogs([]);
      setLoadingVoids(false);
      return;
    }
    const q = query(
      collection(db, 'restaurants', restaurant.id, 'void_logs'),
      orderBy('timestamp', 'desc'),
      limit(100)
    );
    const unsub = onSnapshot(q, snap => {
      setVoidLogs(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(v => isAfterTransactionReset(v, restaurant)));
      setLoadingVoids(false);
    }, () => setLoadingVoids(false));
    return unsub;
  }, [restaurant?.id, activeTab, shiftsSubTab, hasMode, sandboxEnabled]);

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

  // Sales Summary Waterfall & Discount Breakdown
  const discountStats = useMemo(() => {
    let grossSales = 0;
    let promoDiscounts = 0;
    let manualDiscounts = 0;
    let pointsDiscounts = 0;
    let compAmount = 0;
    let compCount = 0;
    let taxCollected = 0;
    let tipsCollected = 0;
    let discountedOrderCount = 0;
    const sourceMap = {};
    const staffDiscMap = {};

    const addSource = (key, label, kind, amount) => {
      if (amount <= 0) return;
      if (!sourceMap[key]) sourceMap[key] = { label, kind, count: 0, amount: 0 };
      sourceMap[key].count += 1;
      sourceMap[key].amount += amount;
    };

    data.forEach(order => {
      const total = Number(order.total) || 0;
      const tax = Number(order.taxAmount ?? order.taxTotal) || 0;
      const tip = Number(order.tipAmount) || 0;
      const rawDiscount = Number(order.discountAmount) || 0;
      const promo = Number(order.appliedOffer?.discountAmount ?? order.promoDiscount) || 0;
      const points = Number(order.pointsDiscount) || 0;
      const isComp = Boolean(order.isComplimentary);
      const subtotal = Number(order.subtotal) || Math.max(0, total - tax - tip + rawDiscount + points);

      grossSales += subtotal;
      taxCollected += tax;
      tipsCollected += tip;

      let orderTotalDisc = 0;
      if (isComp) {
        const compAmt = Math.max(rawDiscount, subtotal);
        compCount += 1;
        compAmount += compAmt;
        const compLabel = order.complimentaryReason ? `Comp: ${order.complimentaryReason}` : 'Complimentary';
        addSource(`comp:${compLabel}`, compLabel, 'comp', compAmt);
        if (points > 0) {
          pointsDiscounts += points;
          addSource('loyalty:points', 'Loyalty Points', 'loyalty', points);
        }
        orderTotalDisc = compAmt + points;
      } else {
        const manual = Math.max(0, rawDiscount - promo);
        if (promo > 0) {
          promoDiscounts += promo;
          const offerName = order.appliedOffer?.name || 'Promo Offer';
          addSource(`promo:${offerName}`, offerName, 'promo', promo);
        }
        if (manual > 0) {
          manualDiscounts += manual;
          const manualLabel = order.discountType === 'percent' ? 'Manual Discount (%)' : 'Manual Discount';
          addSource(`manual:${manualLabel}`, manualLabel, 'manual', manual);
        }
        if (points > 0) {
          pointsDiscounts += points;
          addSource('loyalty:points', 'Loyalty Points', 'loyalty', points);
        }
        orderTotalDisc = rawDiscount + points;
      }

      if (orderTotalDisc > 0) {
        discountedOrderCount += 1;
        const sId = order.staffId ?? 'unknown';
        const sName = staffMap[sId] || order.staffName || (sId === 'unknown' ? 'Unassigned' : 'Staff');
        if (!staffDiscMap[sId]) staffDiscMap[sId] = { staffId: sId, name: sName, count: 0, amount: 0 };
        staffDiscMap[sId].count += 1;
        staffDiscMap[sId].amount += orderTotalDisc;
      }
    });

    const totalDiscounts = promoDiscounts + manualDiscounts + pointsDiscounts + compAmount;
    const netSales = Math.max(0, grossSales - totalDiscounts);
    const discountPctOfGross = grossSales > 0 ? Number(((totalDiscounts / grossSales) * 100).toFixed(1)) : 0;

    return {
      grossSales,
      promoDiscounts,
      manualDiscounts,
      pointsDiscounts,
      compAmount,
      compCount,
      totalDiscounts,
      discountedOrderCount,
      discountPctOfGross,
      netSales,
      taxCollected,
      tipsCollected,
      totalCollected: totalSales,
      bySource: Object.values(sourceMap).sort((a, b) => b.amount - a.amount),
      byStaff: Object.values(staffDiscMap).sort((a, b) => b.amount - a.amount),
    };
  }, [data, staffMap, totalSales]);

  // Filter expenses matching the active report period (aligned to business-day cutoff)
  const periodExpenses = useMemo(() => {
    const { startMs, endMs } = activeDateRange;

    return (expenses || []).filter(item => {
      const itemMs = new Date(item.date || item.createdAt).getTime();
      return Number.isFinite(itemMs) && itemMs >= startMs && itemMs <= endMs;
    });
  }, [expenses, activeDateRange]);

  const totalPeriodExpenses = useMemo(() => {
    return periodExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  }, [periodExpenses]);

  const netOperatingProfit = totalSales - totalPeriodExpenses;
  const profitMargin = totalSales > 0 ? Math.round((netOperatingProfit / totalSales) * 100) : 0;

  // Food Cost (COGS) & Gross Food Margin from Item Recipes + Direct Cost Price
  const foodCostSummary = useMemo(() => {
    const invMap = new Map((inventory || []).map(i => [i.id, i]));
    const menuById = new Map((menuItems || []).map(m => [m.id, m]));
    const menuByName = new Map((menuItems || []).map(m => [String(m.name || '').trim().toLowerCase(), m]));

    let totalFoodCost = 0;
    let trackedRevenue = 0;
    let trackedQty = 0;
    let totalQty = 0;
    const costByName = {};

    (data || []).forEach(order => {
      if (!Array.isArray(order.items)) return;
      order.items.forEach(item => {
        const qty = Number(item.qty) || 0;
        if (qty <= 0) return;
        totalQty += qty;
        const menu = menuById.get(item.id) || menuByName.get(String(item.name || '').trim().toLowerCase());
        const recipe = (menu?.recipe?.length ? menu.recipe : (Array.isArray(item.recipe) ? item.recipe : []));

        let unitCost = 0;
        let hasCost = false;
        if (recipe.length > 0) {
          recipe.forEach(ri => {
            const ing = invMap.get(ri.ingredientId);
            if (!ing) return;
            const stockAmt = convertRecipeAmount(ri.amount, ri.unit || ing.unit, ing.unit);
            unitCost += (Number(ing.cost) || 0) * stockAmt;
            hasCost = true;
          });
        }
        if (!hasCost) {
          const directCost = Number(menu?.costPrice ?? item.costPrice ?? 0);
          if (directCost > 0) {
            unitCost = directCost;
            hasCost = true;
          }
        }

        if (hasCost) {
          const lineCost = Math.round(unitCost * qty * 100) / 100;
          const lineRev = (Number(item.price) || 0) * qty;
          totalFoodCost += lineCost;
          trackedRevenue += lineRev;
          trackedQty += qty;
          const key = item.name;
          costByName[key] = (costByName[key] || 0) + lineCost;
        }
      });
    });

    totalFoodCost = Math.round(totalFoodCost * 100) / 100;
    const grossFoodProfit = Math.round((trackedRevenue - totalFoodCost) * 100) / 100;
    const foodMarginPct = trackedRevenue > 0 ? Math.round((grossFoodProfit / trackedRevenue) * 100) : null;
    const coveragePct = totalQty > 0 ? Math.round((trackedQty / totalQty) * 100) : 0;

    return { totalFoodCost, trackedRevenue, grossFoodProfit, foodMarginPct, trackedQty, totalQty, coveragePct, costByName };
  }, [data, menuItems, inventory]);

  // Auto-comparison summary derived directly from the active top-bar period
  const comparisonInfo = useMemo(() => {
    const now = new Date();
    const todayRange = getBusinessDayRange(businessDayCutoffHour, 0, now);
    const elapsedMs = Math.max(0, now.getTime() - todayRange.startMs);

    const summarizeRange = (startMs, endMs, paceLimitMs = null) => {
      const matched = allOrders.filter(d => {
        if (!isPaidSaleOrder(d)) return false;
        const ts = getEffectiveOrderMs(d);
        if (!ts || ts < startMs || ts > endMs) return false;
        if (paceLimitMs !== null && ts > paceLimitMs) return false;
        return true;
      });
      const revenue = Math.round(matched.reduce((s, d) => s + (Number(d.total) || 0), 0) * 100) / 100;
      const orders = matched.length;
      const avgBill = orders > 0 ? Math.round((revenue / orders) * 100) / 100 : 0;
      return { revenue, orders, avgBill };
    };

    const pctDelta = (cur, prev) => {
      if (!prev || prev <= 0) return null;
      return Number((((cur - prev) / prev) * 100).toFixed(1));
    };

    const subNote = `Shift cutoff: ${formatCutoffHourLabel(businessDayCutoffHour)}`;
    let hasComparison = true;
    let labelA;
    let labelB;
    let statsA = { revenue: totalSales, orders: totalOrders, avgBill: avgOrder };
    let statsB = { revenue: 0, orders: 0, avgBill: 0 };

    if (period === 'today') {
      const yRange = getBusinessDayRange(businessDayCutoffHour, -1, now);
      statsA = summarizeRange(todayRange.startMs, todayRange.endMs);
      const yPace = summarizeRange(yRange.startMs, yRange.endMs, yRange.startMs + elapsedMs);
      const yFull = summarizeRange(yRange.startMs, yRange.endMs);
      statsB = yPace.revenue > 0 ? yPace : yFull;
      labelA = 'Today (Shift)';
      labelB = yPace.revenue > 0 ? 'Yesterday (Same Pace)' : 'Yesterday (Full)';
    } else if (period === 'yesterday') {
      const yRange = getBusinessDayRange(businessDayCutoffHour, -1, now);
      const lwRange = getBusinessDayRange(businessDayCutoffHour, -8, now);
      const weekday = new Date(yRange.startMs).toLocaleDateString(undefined, { weekday: 'short' });
      statsA = summarizeRange(yRange.startMs, yRange.endMs);
      statsB = summarizeRange(lwRange.startMs, lwRange.endMs);
      labelA = `Yesterday (${weekday})`;
      labelB = `Last ${weekday}`;
    } else if (period === 'week') {
      const thisWeekStart = getBusinessDayRange(businessDayCutoffHour, -6, now).startMs;
      const lastWeekStart = getBusinessDayRange(businessDayCutoffHour, -13, now).startMs;
      const lastWeekEnd = getBusinessDayRange(businessDayCutoffHour, -7, now).endMs;
      statsA = summarizeRange(thisWeekStart, todayRange.endMs);
      statsB = summarizeRange(lastWeekStart, lastWeekEnd);
      labelA = 'Last 7 Shifts';
      labelB = 'Prior 7 Shifts';
    } else if (period === 'month') {
      const thisMonthStart = getBusinessDayRange(businessDayCutoffHour, -29, now).startMs;
      const prevMonthStart = getBusinessDayRange(businessDayCutoffHour, -59, now).startMs;
      const prevMonthEnd = getBusinessDayRange(businessDayCutoffHour, -30, now).endMs;
      statsA = summarizeRange(thisMonthStart, todayRange.endMs);
      statsB = summarizeRange(prevMonthStart, prevMonthEnd);
      labelA = 'Last 30 Shifts';
      labelB = 'Prior 30 Shifts';
    } else {
      hasComparison = false;
      labelA = activeDateRange.label;
      labelB = '';
    }

    return {
      hasComparison,
      labelA,
      labelB,
      subNote,
      statsA,
      statsB,
      revDelta: hasComparison ? pctDelta(statsA.revenue, statsB.revenue) : null,
      ordersDelta: hasComparison ? pctDelta(statsA.orders, statsB.orders) : null,
      avgBillDelta: hasComparison ? pctDelta(statsA.avgBill, statsB.avgBill) : null,
    };
  }, [allOrders, period, businessDayCutoffHour, activeDateRange.label, totalSales, totalOrders, avgOrder]);

  // Chart Aggregation Helper (Sales Trend ordered by shift hours & business days)
  const trendDataInfo = useMemo(() => {
    const formatHourLabel = (h) => {
      if (h === 0) return '12 AM';
      if (h === 12) return '12 PM';
      return h > 12 ? `${h - 12} PM` : `${h} AM`;
    };

    const getTodayTrend = () => {
      const orderedHours = getShiftOrderedHours(businessDayCutoffHour);
      const buckets = orderedHours.map(h => ({ hour: h, label: formatHourLabel(h), sales: 0 }));
      const byHour = new Map(buckets.map(b => [b.hour, b]));
      data.forEach(order => {
        const ts = getEffectiveOrderMs(order);
        if (!ts) return;
        const h = new Date(ts).getHours();
        const bucket = byHour.get(h);
        if (bucket) bucket.sales += order.total ?? 0;
      });
      // Trim leading/trailing empty morning hours when restaurant operates evening/late-night, keeping full active span
      const firstActive = buckets.findIndex(b => b.sales > 0);
      const lastActive = buckets.length - 1 - [...buckets].reverse().findIndex(b => b.sales > 0);
      if (firstActive !== -1 && lastActive >= firstActive) {
        return buckets.slice(Math.max(0, firstActive - 1), Math.min(buckets.length, lastActive + 2));
      }
      return buckets;
    };

    const getWeekTrend = () => {
      const days = [];
      const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      for (let i = 6; i >= 0; i--) {
        const range = getBusinessDayRange(businessDayCutoffHour, -i);
        const d = new Date(range.startMs);
        days.push({ dateKey: range.dateKey, label: dayNames[d.getDay()], sales: 0 });
      }
      data.forEach(order => {
        const ts = getEffectiveOrderMs(order);
        if (!ts) return;
        const key = getBusinessDayKey(ts, businessDayCutoffHour);
        const found = days.find(day => day.dateKey === key);
        if (found) found.sales += order.total ?? 0;
      });
      return days;
    };

    const getMonthTrend = () => {
      const days = [];
      for (let i = 29; i >= 0; i--) {
        const range = getBusinessDayRange(businessDayCutoffHour, -i);
        const d = new Date(range.startMs);
        const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        days.push({ dateKey: range.dateKey, label, sales: 0 });
      }
      data.forEach(order => {
        const ts = getEffectiveOrderMs(order);
        if (!ts) return;
        const key = getBusinessDayKey(ts, businessDayCutoffHour);
        const found = days.find(day => day.dateKey === key);
        if (found) found.sales += order.total ?? 0;
      });
      return days;
    };

    const getCustomTrend = () => {
      if (activeDateRange.isSingleDay) return getTodayTrend();
      const days = [];
      const [fy, fm, fd] = activeDateRange.fromKey.split('-').map(Number);
      const [ty, tm, td] = activeDateRange.toKey.split('-').map(Number);
      const cursor = new Date(fy, fm - 1, fd);
      const end = new Date(ty, tm - 1, td);
      let guard = 0;
      while (cursor <= end && guard < 366) {
        const y = cursor.getFullYear();
        const m = String(cursor.getMonth() + 1).padStart(2, '0');
        const d = String(cursor.getDate()).padStart(2, '0');
        const dateKey = `${y}-${m}-${d}`;
        const label = cursor.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        days.push({ dateKey, label, sales: 0 });
        cursor.setDate(cursor.getDate() + 1);
        guard++;
      }
      data.forEach(order => {
        const ts = getEffectiveOrderMs(order);
        if (!ts) return;
        const key = getBusinessDayKey(ts, businessDayCutoffHour);
        const found = days.find(day => day.dateKey === key);
        if (found) found.sales += order.total ?? 0;
      });
      return days;
    };

    const trend = period === 'custom'
      ? getCustomTrend()
      : (period === 'today' || period === 'yesterday')
        ? getTodayTrend()
        : period === 'week'
          ? getWeekTrend()
          : getMonthTrend();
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
  }, [data, period, businessDayCutoffHour, activeDateRange]);

  const { trendData } = trendDataInfo;

  // Full-Shift Hourly Heatmap (includes late-night 11 PM – 3 AM hours, ordered by shift)
  const heatmapInfo = useMemo(() => {
    const hourlyCounts = Array.from({ length: 24 }).fill(0);
    const hourlyRevenue = Array.from({ length: 24 }).fill(0);
    data.forEach(order => {
      const ts = getEffectiveOrderMs(order);
      if (!ts) return;
      const h = new Date(ts).getHours();
      hourlyCounts[h]++;
      hourlyRevenue[h] += Number(order.total) || 0;
    });

    const ordered = getShiftOrderedHours(businessDayCutoffHour);
    const allShiftHours = ordered.map(h => ({
      hour: h,
      label: `${h % 12 === 0 ? 12 : h % 12} ${h >= 12 ? 'PM' : 'AM'}`,
      count: hourlyCounts[h],
      revenue: hourlyRevenue[h],
    }));

    const firstActive = allShiftHours.findIndex(h => h.count > 0);
    const lastActive = allShiftHours.length - 1 - [...allShiftHours].reverse().findIndex(h => h.count > 0);
    const activeHours = firstActive !== -1
      ? allShiftHours.slice(Math.max(0, firstActive), Math.min(allShiftHours.length, lastActive + 1))
      : allShiftHours.filter(h => h.hour >= 17 || h.hour < businessDayCutoffHour);

    const maxCount = Math.max(...activeHours.map(h => h.count), 1);
    const peakHour = [...activeHours].sort((a, b) => b.count - a.count)[0] || null;
    const nonZeroHours = activeHours.filter(h => h.count > 0);
    const slowHour = nonZeroHours.length > 1 ? [...nonZeroHours].sort((a, b) => a.count - b.count)[0] : null;
    return { hourlyData: activeHours, maxHourlyCount: maxCount, peakHour, slowHour };
  }, [data, businessDayCutoffHour]);

  const { peakHour } = heatmapInfo;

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
    return Object.values(counts).map(entry => {
      const cost = foodCostSummary.costByName[entry.name] || 0;
      const marginPct = cost > 0 && entry.revenue > 0
        ? Math.round(((entry.revenue - cost) / entry.revenue) * 100)
        : null;
      return { ...entry, cost, marginPct };
    }).sort((a, b) => b.qty - a.qty);
  }, [data, foodCostSummary.costByName]);

  // Restaurant Growth Insights derived from the active period
  const growthInsights = useMemo(() => {
    const singleItemOrders = data.filter(o => {
      const totalQty = (o.items || []).reduce((sum, it) => sum + (Number(it.qty) || 1), 0);
      return totalQty <= 1;
    }).length;
    const singleItemPct = totalOrders > 0 ? Math.round((singleItemOrders / totalOrders) * 100) : 0;

    const totalLeakage = leakageStats.voidAmount + leakageStats.discountsGiven;
    const grossPotential = totalSales + totalLeakage;
    const leakagePct = grossPotential > 0 ? Number(((totalLeakage / grossPotential) * 100).toFixed(1)) : 0;

    const topSeller = bestSellers[0] || null;
    const topChannelEntry = Object.entries(byType).sort((a, b) => b[1] - a[1])[0] || null;
    const topChannelPct = topChannelEntry && totalSales > 0 ? Math.round((topChannelEntry[1] / totalSales) * 100) : 0;

    return {
      singleItemPct,
      totalLeakage,
      leakagePct,
      topSeller,
      topChannel: topChannelEntry ? { name: topChannelEntry[0], pct: topChannelPct } : null,
    };
  }, [data, totalOrders, totalSales, leakageStats, bestSellers, byType]);
  // Menu Aggregators (Slow Movers)
  const slowMovers = useMemo(() => {
    const soldNames = new Set(bestSellers.map(b => b.name));
    return menuItems
      .filter(item => !soldNames.has(item.name))
      .map(item => ({ name: item.name, emoji: item.emoji ?? '🍽️', price: item.price }));
  }, [menuItems, bestSellers]);

  // Staff Leaderboard Aggregator (includes Tips earned per staff member)
  const staffLeaderboard = useMemo(() => {
    const staffStats = {};
    data.forEach(order => {
      const sId = order.staffId ?? 'unknown';
      if (!staffStats[sId]) {
        staffStats[sId] = { id: sId, name: staffMap[sId] || (sId === 'unknown' ? 'Self-ordered' : 'Staff ' + sId.slice(-4)), role: '', revenue: 0, count: 0, tips: 0 };
      }
      staffStats[sId].revenue += order.total ?? 0;
      staffStats[sId].tips += Number(order.tipAmount) || 0;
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
    <div class="subtitle">Period: ${activeDateRange.label.toUpperCase()} | Generated: ${new Date().toLocaleString()}</div>
  </div>
  
  <div class="divider"></div>
  
  <div class="grid">
    <div class="card">
      <div class="card-title">Sales Summary</div>
      <div class="stat-row"><span>Gross Sales:</span> <strong>${formatCurrency(discountStats.grossSales, currency)}</strong></div>
      <div class="stat-row"><span>Discounts &amp; Comps (${discountStats.discountPctOfGross}%):</span> <strong style="color:#dc2626;">-${formatCurrency(discountStats.totalDiscounts, currency)}</strong></div>
      <div class="stat-row"><span>Net Sales (Pre-Tax):</span> <strong>${formatCurrency(discountStats.netSales, currency)}</strong></div>
      <div class="stat-row"><span>Tax Collected:</span> <span>${formatCurrency(discountStats.taxCollected, currency)}</span></div>
      <div class="stat-row"><span>Tips Collected:</span> <span>${formatCurrency(discountStats.tipsCollected, currency)}</span></div>
      <div class="stat-row" style="border-top:1px dashed #000;padding-top:4px;margin-top:4px;"><span><strong>Total Collected:</strong></span> <strong>${formatCurrency(discountStats.totalCollected, currency)}</strong></div>
      <div class="stat-row" style="margin-top:6px;"><span>Total Orders:</span> <strong>${totalOrders}</strong></div>
      <div class="stat-row"><span>Average Ticket:</span> <strong>${formatCurrency(avgOrder, currency)}</strong></div>
      <div class="stat-row"><span>Average Prep Time:</span> <strong>${avgPrepTime > 0 ? `${avgPrepTime} mins` : 'N/A'}</strong></div>
    </div>
    
    <div class="card">
      <div class="card-title">Revenue by Method</div>
      ${Object.entries(byPayment).map(([method, amt]) => `
        <div class="stat-row"><span style="text-transform: capitalize;">${method}:</span> <span>${formatCurrency(amt, currency)}</span></div>
      `).join('')}
      ${discountStats.totalDiscounts > 0 ? `
      <div class="card-title" style="margin-top:14px;">Discounts Breakdown</div>
      ${discountStats.bySource.map(s => `
        <div class="stat-row"><span>${s.label} (${s.count})</span> <span>-${formatCurrency(s.amount, currency)}</span></div>
      `).join('')}
      ` : ''}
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

  // Thermal Day Sales Summary Print Handler
  const handlePrintDaySummary = () => {
    const res = printDaySummaryReport({
      restaurant,
      orders: data,
      dateLabel: activeDateRange.label,
      staffName: 'Admin',
    });
    if (!res?.ok) {
      toast.error('Please allow pop-ups to print the day summary.');
    }
  };

  // CSV Export Handler
  const handleExportCSV = () => {
    if (!data.length) {
      toast.error('No orders available to export for this period.');
      return;
    }
    const headers = [
      'Order ID', 'Date', 'Type', 'Table', 'Payment Method',
      'Subtotal', 'Promo Discount', 'Manual Discount', 'Loyalty Discount',
      'Total Discount', 'Complimentary', 'Tax', 'Tip', 'Total', 'Status'
    ];
    const rows = data.map(o => {
      const rawDiscount = Number(o.discountAmount) || 0;
      const promoDiscount = Number(o.appliedOffer?.discountAmount ?? o.promoDiscount) || 0;
      const pointsDiscount = Number(o.pointsDiscount) || 0;
      const isComp = Boolean(o.isComplimentary);
      const manualDiscount = isComp ? 0 : Math.max(0, rawDiscount - promoDiscount);
      const totalDiscount = isComp
        ? Math.max(rawDiscount, Number(o.subtotal) || 0) + pointsDiscount
        : rawDiscount + pointsDiscount;

      return [
        o.id,
        o.createdAt?.seconds ? new Date(o.createdAt.seconds * 1000).toISOString() : new Date().toISOString(),
        o.type || 'dine-in',
        o.tableName || 'N/A',
        o.paymentMethod || 'cash',
        (Number(o.subtotal) || 0).toFixed(2),
        (isComp ? 0 : promoDiscount).toFixed(2),
        manualDiscount.toFixed(2),
        pointsDiscount.toFixed(2),
        totalDiscount.toFixed(2),
        isComp ? 'Yes' : 'No',
        (Number(o.taxAmount || o.taxTotal) || 0).toFixed(2),
        (Number(o.tipAmount) || 0).toFixed(2),
        (Number(o.total) || 0).toFixed(2),
        o.status || 'completed'
      ];
    });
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
      {/* ── Single Clean Controls Toolbar ── */}
      <div className="reports-controls-bar">
        {/* Left Side: Short Report Tabs */}
        <div className="reports-controls-left">
          <div className="reports-nav-tabs" role="tablist" aria-label="Report sections">
            {[
              { key: 'overview', label: 'Overview', enabled: true },
              { key: 'menu', label: 'Menu', enabled: true },
              { key: 'staff', label: 'Staff', enabled: true },
              { key: 'till_shifts', label: 'Shifts', enabled: hasMode('till_shift') || hasMode('audit_shield') }
            ].filter(t => t.enabled).map(t => {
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
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Period Switcher */}
        <div className="reports-controls-period">
          <div className="reports-period-control" role="radiogroup" aria-label="Time period">
            {['today', 'yesterday', 'week', 'month', 'custom'].map(p => {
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
                  {p === 'custom' ? 'Custom' : p.charAt(0).toUpperCase() + p.slice(1)}
                </button>
              );
            })}
          </div>
        </div>

        <div className="reports-toolbar-divider" />

        {/* Compact Actions: AI, Thermal Print, Export */}
        <div className="reports-actions-group">
          <button
            type="button"
            className="reports-advisor-btn"
            onClick={() => setShowAiAdvisor(true)}
            title="Analyze business with AI Advisor"
            aria-label="AI Advisor"
          >
            <Bot size={14} />
            <span>AI</span>
          </button>
          <button
            type="button"
            id="reports-thermal-print-btn"
            className="reports-action-btn reports-print-btn"
            onClick={handlePrintDaySummary}
            title="Print thermal day summary receipt (80mm / 58mm)"
            aria-label="Thermal Print"
          >
            <Printer size={14} />
            <span>Print</span>
          </button>
          <div className="reports-export-wrap">
            <button
              type="button"
              className="reports-action-btn"
              onClick={() => setShowExportMenu(v => !v)}
              aria-expanded={showExportMenu}
              aria-haspopup="menu"
            >
              <Download size={14} />
              <span>Export</span>
              <ChevronDown size={13} className={`reports-export-chevron ${showExportMenu ? 'is-open' : ''}`} />
            </button>
            {showExportMenu && (
              <>
                <div
                  onClick={() => setShowExportMenu(false)}
                  style={{ position: 'fixed', inset: 0, zIndex: 49 }}
                />
                <div
                  role="menu"
                  className="reports-export-dropdown"
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="reports-export-item"
                    onClick={() => { setShowExportMenu(false); handlePrintDaySummary(); }}
                  >
                    <Printer size={14} />
                    <span>Thermal Day Receipt</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="reports-export-item"
                    onClick={() => { setShowExportMenu(false); handleExportPDF(); }}
                  >
                    <FileText size={14} />
                    <span>PDF Report</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="reports-export-item"
                    onClick={() => { setShowExportMenu(false); handleExportCSV(); }}
                  >
                    <FileSpreadsheet size={14} />
                    <span>CSV Spreadsheet</span>
                  </button>
                  {hasMode('tax_reconcile') && (
                    <>
                      <div style={{ height: 1, background: 'var(--color-separator)', margin: '4px 0' }} />
                      <button
                        type="button"
                        role="menuitem"
                        className="reports-export-item"
                        onClick={() => { setShowExportMenu(false); handleExportTally(); }}
                      >
                        <FileCode size={14} />
                        <span>Tally XML</span>
                      </button>
                      <button
                        type="button"
                        id="reports-export-gstr1-btn"
                        role="menuitem"
                        className="reports-export-item"
                        onClick={() => { setShowExportMenu(false); handleExportGstr1(); }}
                      >
                        <FileSpreadsheet size={14} />
                        <span>GSTR-1 Summary</span>
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {period === 'custom' && (() => {
        const shiftDateKey = (dateKey, deltaDays) => {
          const [y, m, d] = String(dateKey || '').split('-').map(Number);
          if (!y || !m || !d) return dateKey;
          const dt = new Date(y, m - 1, d + deltaDays);
          return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        };
        const dayCount = Math.max(1, Math.round((activeDateRange.endMs - activeDateRange.startMs + 1) / 86400000));
        return (
          <div className="card reports-custom-range-bar">
            <div className="reports-custom-mode-switch" role="tablist" aria-label="Custom date mode">
              <button
                type="button"
                role="tab"
                aria-selected={customMode === 'day'}
                className={`reports-custom-mode-btn ${customMode === 'day' ? 'active' : ''}`}
                onClick={() => {
                  setCustomMode('day');
                  setCustomTo(customFrom);
                }}
              >
                Single Day
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={customMode === 'range'}
                className={`reports-custom-mode-btn ${customMode === 'range' ? 'active' : ''}`}
                onClick={() => {
                  setCustomMode('range');
                  if (customTo < customFrom) setCustomTo(customFrom);
                }}
              >
                From – To
              </button>
            </div>

            {customMode === 'day' ? (
              <div className="reports-custom-day-controls">
                <button
                  type="button"
                  className="btn btn-secondary reports-day-step-btn"
                  onClick={() => {
                    const prev = shiftDateKey(customFrom, -1);
                    setCustomFrom(prev);
                    setCustomTo(prev);
                  }}
                  title="Previous day"
                  aria-label="Previous day"
                >
                  ‹
                </button>
                <label className="reports-custom-date-field">
                  <span>Day</span>
                  <input
                    type="date"
                    className="form-input"
                    value={customFrom}
                    onChange={e => {
                      const val = e.target.value;
                      if (!val) return;
                      setCustomFrom(val);
                      setCustomTo(val);
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-secondary reports-day-step-btn"
                  onClick={() => {
                    const next = shiftDateKey(customFrom, 1);
                    setCustomFrom(next);
                    setCustomTo(next);
                  }}
                  title="Next day"
                  aria-label="Next day"
                >
                  ›
                </button>
              </div>
            ) : (
              <div className="reports-custom-range-inputs">
                <label className="reports-custom-date-field">
                  <span>From</span>
                  <input
                    type="date"
                    className="form-input"
                    value={customFrom}
                    onChange={e => {
                      const val = e.target.value;
                      if (!val) return;
                      setCustomFrom(val);
                      if (val > customTo) setCustomTo(val);
                    }}
                  />
                </label>
                <label className="reports-custom-date-field">
                  <span>To</span>
                  <input
                    type="date"
                    className="form-input"
                    value={customTo}
                    min={customFrom}
                    onChange={e => {
                      const val = e.target.value;
                      if (!val) return;
                      setCustomTo(val);
                    }}
                  />
                </label>
                <span className="reports-custom-days-pill">
                  {dayCount} {dayCount === 1 ? 'day' : 'days'}
                </span>
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB CONTENTS WITH SMOOTH CROSSFADE */}
      <div key={activeTab} className="reports-tab-pane">
        {/* TAB 1: OVERVIEW (Simple 3-Section Layout) */}
        {activeTab === 'overview' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            {/* Section 1: Single Plain-English Summary & Comparison Card */}
            <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div className="reports-summary-header">
                <div className="reports-summary-heading">
                  <h3 className="text-title3" style={{ margin: 0 }}>
                    {period === 'today'
                      ? "Today's Summary"
                      : period === 'yesterday'
                        ? "Yesterday's Summary"
                        : period === 'week'
                          ? "This Week's Summary"
                          : period === 'custom'
                            ? `Summary · ${activeDateRange.label}`
                            : "This Month's Summary"}
                  </h3>
                  <span className="reports-summary-subtitle">
                    {comparisonInfo.hasComparison
                      ? `Comparing ${comparisonInfo.labelA} vs ${comparisonInfo.labelB}`
                      : comparisonInfo.subNote}
                  </span>
                </div>

                <Link
                  to="/admin/expenses"
                  className="reports-summary-expenses-link"
                >
                  <span>Expenses</span>
                  <span aria-hidden="true">→</span>
                </Link>
              </div>

              {(() => {
                const displaySales = totalSales;
                const displayOrders = totalOrders;
                const displayAvgBill = avgOrder;
                const revDiffAmt = Math.round((comparisonInfo.statsA.revenue - comparisonInfo.statsB.revenue) * 100) / 100;
                const hasBaseline = comparisonInfo.hasComparison && comparisonInfo.statsB.revenue > 0;

                return (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: 'var(--space-3)' }}>
                    <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Total Sales</span>
                      <div className="text-title1" style={{ color: 'var(--color-green)', marginTop: 4 }}>{formatCurrency(displaySales, currency)}</div>
                      {comparisonInfo.hasComparison && (
                        <div style={{ fontSize: 11.5, marginTop: 4, fontWeight: 600, color: !hasBaseline ? 'var(--color-label-tertiary)' : (revDiffAmt >= 0 ? 'var(--color-green)' : 'var(--color-red)') }}>
                          {!hasBaseline
                            ? `No sales in ${comparisonInfo.labelB}`
                            : `${revDiffAmt >= 0 ? '▲' : '▼'} ${formatCurrency(Math.abs(revDiffAmt), currency)} ${revDiffAmt >= 0 ? 'more' : 'less'} (${comparisonInfo.revDelta >= 0 ? '+' : ''}${comparisonInfo.revDelta}%)`}
                        </div>
                      )}
                    </div>

                    <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Orders</span>
                      <div className="text-title1" style={{ marginTop: 4 }}>{displayOrders}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 4 }}>
                        Avg bill: <strong>{formatCurrency(displayAvgBill, currency)}</strong>
                        {avgPrepTime > 0 ? ` · ${avgPrepTime}m prep` : ''}
                      </div>
                    </div>

                    <div style={{
                      padding: 'var(--space-3)',
                      background: netOperatingProfit >= 0 ? 'rgba(16, 185, 129, 0.06)' : 'rgba(239, 68, 68, 0.06)',
                      borderRadius: 'var(--radius-md)',
                      border: netOperatingProfit >= 0 ? '1px solid rgba(16, 185, 129, 0.2)' : '1px solid rgba(239, 68, 68, 0.2)'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Money Left</span>
                        <span style={{ fontSize: 10.5, fontWeight: 700, color: netOperatingProfit >= 0 ? 'var(--color-green)' : 'var(--color-red)' }}>
                          {profitMargin}%
                        </span>
                      </div>
                      <div className="text-title1" style={{ color: netOperatingProfit >= 0 ? 'var(--color-green)' : 'var(--color-red)', marginTop: 4 }}>
                        {formatCurrency(netOperatingProfit, currency)}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 4 }}>
                        After {formatCurrency(totalPeriodExpenses, currency)} expenses
                      </div>
                    </div>

                    <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Food Margin (COGS)</span>
                        {foodCostSummary.foodMarginPct !== null && (
                          <span style={{ fontSize: 10.5, fontWeight: 700, color: foodCostSummary.foodMarginPct >= 50 ? 'var(--color-green)' : 'var(--color-orange)' }}>
                            {foodCostSummary.foodMarginPct}%
                          </span>
                        )}
                      </div>
                      <div className="text-title1" style={{ color: foodCostSummary.foodMarginPct !== null ? 'var(--color-accent)' : 'var(--color-label-tertiary)', marginTop: 4 }}>
                        {foodCostSummary.foodMarginPct !== null
                          ? formatCurrency(foodCostSummary.grossFoodProfit, currency)
                          : 'Not Set'}
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 4 }}>
                        {foodCostSummary.foodMarginPct !== null
                          ? `Cost: ${formatCurrency(foodCostSummary.totalFoodCost, currency)} (${foodCostSummary.coveragePct}% items tracked)`
                          : 'Add Recipes or Direct Cost in Menu Editor'}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Sales Summary Waterfall (Gross → Discounts → Net → Tax → Tips → Collected) */}
              <div style={{
                marginTop: 'var(--space-3)',
                padding: 'var(--space-3)',
                background: 'var(--color-bg)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-separator)',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                gap: 'var(--space-3)',
              }}>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Gross Sales</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>{formatCurrency(discountStats.grossSales, currency)}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-orange)', textTransform: 'uppercase' }}>
                    Discounts{discountStats.discountPctOfGross > 0 ? ` (${discountStats.discountPctOfGross}%)` : ''}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2, color: discountStats.totalDiscounts > 0 ? 'var(--color-red)' : 'var(--color-label-tertiary)' }}>
                    {discountStats.totalDiscounts > 0 ? `-${formatCurrency(discountStats.totalDiscounts, currency)}` : formatCurrency(0, currency)}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Net Sales</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>{formatCurrency(discountStats.netSales, currency)}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Tax Collected</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>{formatCurrency(discountStats.taxCollected, currency)}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase' }}>Tips</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>{formatCurrency(discountStats.tipsCollected, currency)}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--color-green)', textTransform: 'uppercase' }}>Total Collected</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 2, color: 'var(--color-green)' }}>{formatCurrency(discountStats.totalCollected, currency)}</div>
                </div>
              </div>
            </div>

            {/* Section 2: Sales Chart + How Customers Paid & Ordered */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 'var(--space-4)' }}>
              {/* Sales Trend Chart */}
              <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <h3 className="text-title3" style={{ margin: 0 }}>
                  {activeDateRange.isSingleDay ? 'Sales by Hour' : 'Daily Sales'}
                </h3>
                <div style={{ height: 220, position: 'relative', width: '100%', marginTop: 'var(--space-2)' }}>
                  {loading ? (
                    <div className="skeleton" style={{ height: '100%', borderRadius: 'var(--radius-lg)' }} />
                  ) : trendData.length === 0 ? (
                    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-label-tertiary)' }}>
                      No sales yet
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
                                padding: '8px 12px',
                                borderRadius: 'var(--radius-md)',
                                boxShadow: 'var(--shadow-lg)'
                              }}>
                                <p style={{ margin: 0, fontWeight: 700, fontSize: '12px' }}>{payload[0].payload.label || 'Details'}</p>
                                <p style={{ margin: '2px 0 0 0', color: 'var(--color-accent)', fontWeight: 700, fontSize: '13px' }}>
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

              {/* Combined Payment Method & Order Type */}
              <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                <h3 className="text-title3" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CreditCard size={17} /> How Customers Paid
                </h3>
                <div>
                  {Object.entries(byPayment).map(([method, amt]) => (
                    <div key={method} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--color-separator)' }}>
                      <span style={{ textTransform: 'capitalize', fontSize: 'var(--text-subhead)', fontWeight: 'var(--weight-medium)' }}>
                        {method === 'cash' ? '💵 Cash' : method === 'card' ? '💳 Card' : method === 'terminal' ? '📟 Terminal' : method === 'upi' ? '📱 UPI' : method === 'split' ? '🔄 Split' : method === 'zomato' ? '🍕 Zomato' : method === 'swiggy' ? '🟠 Swiggy' : method === 'ubereats' ? '🚗 Uber Eats' : method}
                      </span>
                      <span style={{ fontWeight: 'var(--weight-bold)', color: 'var(--color-label)' }}>{formatCurrency(amt, currency)}</span>
                    </div>
                  ))}
                  {Object.keys(byPayment).length === 0 && !loading && (
                    <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', fontSize: 'var(--text-footnote)', padding: 'var(--space-3)' }}>No payments yet</div>
                  )}
                </div>

                <div style={{ paddingTop: 4 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase', marginBottom: 8 }}>
                    Order Types
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {Object.entries(byType).map(([type, count]) => (
                      <span key={type} style={{
                        padding: '6px 12px',
                        borderRadius: 99,
                        background: 'var(--color-bg)',
                        border: '1px solid var(--color-separator)',
                        fontSize: 12.5,
                        fontWeight: 700,
                      }}>
                        {type === 'dine-in' ? '🍽️ Dine-In' : type === 'online' ? '📱 Online' : '🛍️ Takeaway'}: {count}
                      </span>
                    ))}
                    {Object.keys(byType).length === 0 && !loading && (
                      <span style={{ fontSize: 12, color: 'var(--color-label-tertiary)' }}>No orders yet</span>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Section 3: Restaurant Growth Insights (High-Signal Actionable Cards) */}
            <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h3 className="text-title3" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Lightbulb size={17} color="var(--color-orange)" />
                  Growth &amp; Profit Opportunities
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  {peakHour && peakHour.count > 0 && (
                    <span style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', fontWeight: 600 }}>
                      Busiest Hour: <strong style={{ color: 'var(--color-label)' }}>{peakHour.label}</strong> ({peakHour.count})
                    </span>
                  )}
                  <Link
                    to="/admin/transactions"
                    style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-accent)', textDecoration: 'none' }}
                  >
                    View {data.length} Bills →
                  </Link>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 'var(--space-3)' }}>
                <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-accent)', textTransform: 'uppercase' }}>Upsell &amp; Combo Potential</div>
                  <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>{growthInsights.singleItemPct}% single-item orders</div>
                  <p style={{ fontSize: 12, color: 'var(--color-label-secondary)', margin: '4px 0 0' }}>
                    {growthInsights.singleItemPct >= 40
                      ? 'High upside: suggest a drink, side, or dessert combo at checkout to lift avg bill.'
                      : 'Strong multi-item baskets! Keep featuring add-on modifiers.'}
                  </p>
                </div>

                <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-green)', textTransform: 'uppercase' }}>Menu Star vs Slow Movers</div>
                  <div style={{ fontSize: 15, fontWeight: 800, marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {growthInsights.topSeller ? `${growthInsights.topSeller.emoji} ${growthInsights.topSeller.name}` : 'No item sales yet'}
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--color-label-secondary)', margin: '4px 0 0' }}>
                    {slowMovers.length > 0
                      ? `${slowMovers.length} menu item${slowMovers.length === 1 ? '' : 's'} had 0 sales — consider a special or trimming.`
                      : 'Every active menu item sold in this period.'}
                  </p>
                </div>

                <div style={{ padding: 'var(--space-3)', background: 'var(--color-bg)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-separator)' }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: growthInsights.leakagePct > 5 ? 'var(--color-red)' : 'var(--color-orange)', textTransform: 'uppercase' }}>
                    Discounts vs Voids
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>
                    {formatCurrency(discountStats.totalDiscounts, currency)} <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-label-secondary)' }}>({discountStats.discountPctOfGross}% gross)</span>
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--color-label-secondary)', margin: '4px 0 0' }}>
                    {discountStats.discountedOrderCount} discounted · {leakageStats.voidCount} void/cancelled ({formatCurrency(leakageStats.voidAmount, currency)}).
                  </p>
                </div>
              </div>
            </div>

            {/* Discount Breakdown (By Source & By Staff) */}
            {discountStats.totalDiscounts > 0 && (
              <div className="card card-padded">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 'var(--space-3)' }}>
                  <h3 className="text-title3" style={{ margin: 0 }}>Discounts &amp; Comps Breakdown</h3>
                  <span style={{ fontSize: 12, color: 'var(--color-label-secondary)', fontWeight: 600 }}>
                    {discountStats.discountedOrderCount} order{discountStats.discountedOrderCount === 1 ? '' : 's'} · {formatCurrency(discountStats.totalDiscounts, currency)} ({discountStats.discountPctOfGross}% of gross)
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 'var(--space-4)' }}>
                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase', marginBottom: 6 }}>By Source / Offer</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--color-separator)', textAlign: 'left', color: 'var(--color-label-secondary)', fontSize: 11 }}>
                          <th style={{ padding: '6px 0' }}>Source</th>
                          <th style={{ padding: '6px 0', textAlign: 'center', width: 64 }}>Orders</th>
                          <th style={{ padding: '6px 0', textAlign: 'right', width: 100 }}>Amount</th>
                          <th style={{ padding: '6px 0', textAlign: 'right', width: 58 }}>% Gross</th>
                        </tr>
                      </thead>
                      <tbody>
                        {discountStats.bySource.map(row => (
                          <tr key={`${row.kind}-${row.label}`} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                            <td style={{ padding: '7px 0', fontWeight: 600 }}>{row.label}</td>
                            <td style={{ padding: '7px 0', textAlign: 'center', color: 'var(--color-label-secondary)' }}>{row.count}</td>
                            <td style={{ padding: '7px 0', textAlign: 'right', fontWeight: 700, color: 'var(--color-red)' }}>-{formatCurrency(row.amount, currency)}</td>
                            <td style={{ padding: '7px 0', textAlign: 'right', color: 'var(--color-label-secondary)' }}>
                              {discountStats.grossSales > 0 ? `${((row.amount / discountStats.grossSales) * 100).toFixed(1)}%` : '0%'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-label-secondary)', textTransform: 'uppercase', marginBottom: 6 }}>By Staff Member</div>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--color-separator)', textAlign: 'left', color: 'var(--color-label-secondary)', fontSize: 11 }}>
                          <th style={{ padding: '6px 0' }}>Staff</th>
                          <th style={{ padding: '6px 0', textAlign: 'center', width: 64 }}>Orders</th>
                          <th style={{ padding: '6px 0', textAlign: 'right', width: 100 }}>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {discountStats.byStaff.map(row => (
                          <tr key={row.staffId} style={{ borderBottom: '1px solid var(--color-separator)' }}>
                            <td style={{ padding: '7px 0', fontWeight: 600 }}>{row.name}</td>
                            <td style={{ padding: '7px 0', textAlign: 'center', color: 'var(--color-label-secondary)' }}>{row.count}</td>
                            <td style={{ padding: '7px 0', textAlign: 'right', fontWeight: 700, color: 'var(--color-red)' }}>-{formatCurrency(row.amount, currency)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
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
                      {foodCostSummary.trackedQty > 0 && (
                        <>
                          <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'right' }}>Food Cost</th>
                          <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'right' }}>Margin</th>
                        </>
                      )}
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
                        {foodCostSummary.trackedQty > 0 && (
                          <>
                            <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', color: 'var(--color-label-secondary)' }}>
                              {item.cost > 0 ? formatCurrency(item.cost, currency) : '—'}
                            </td>
                            <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', fontWeight: 700, color: item.marginPct === null ? 'var(--color-label-tertiary)' : (item.marginPct >= 60 ? 'var(--color-green)' : (item.marginPct >= 35 ? 'var(--color-orange)' : 'var(--color-red)')) }}>
                              {item.marginPct !== null ? `${item.marginPct}%` : '—'}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                    {bestSellers.length === 0 && (
                      <tr>
                        <td colSpan={foodCostSummary.trackedQty > 0 ? 6 : 4} style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                          No items sold in this period
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Slow Movers */}
            <div className="card card-padded" style={{ alignSelf: 'start' }}>
              <h3 className="text-title3" style={{ marginBottom: 'var(--space-2)', display: 'flex', alignItems: 'center', gap: 6, color: 'var(--color-red)' }}>
                ❄️ Slow Movers (0 Sales)
              </h3>
              <p style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginBottom: 'var(--space-3)' }}>
                Items currently in the menu with zero sales in the selected period.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', maxHeight: 360, overflowY: 'auto' }}>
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
        )}

        {/* TAB 3: STAFF PERFORMANCE & TIPS */}
        {activeTab === 'staff' && (
          <div className="card card-padded">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 'var(--space-4)' }}>
              <h3 className="text-title3" style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Award size={18} color="var(--color-accent)" /> Staff Performance &amp; Tips
              </h3>
              {totalTips > 0 && (
                <span style={{
                  fontSize: 12, fontWeight: 700, padding: '4px 10px', borderRadius: 6,
                  background: 'rgba(245, 158, 11, 0.12)', color: 'var(--color-orange)'
                }}>
                  Total Tips: {formatCurrency(totalTips, currency)} ({tipRate.toFixed(0)}% of orders)
                </span>
              )}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--color-separator)' }}>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Rank</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Staff Member</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'left' }}>Role</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'center' }}>Orders</th>
                    <th style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-caption1)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', textAlign: 'right' }}>Tips</th>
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
                      <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', fontWeight: 'var(--weight-semibold)', color: staffMember.tips > 0 ? 'var(--color-orange)' : 'var(--color-label-tertiary)' }}>
                        {staffMember.tips > 0 ? formatCurrency(staffMember.tips, currency) : '—'}
                      </td>
                      <td style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'right', fontWeight: 'var(--weight-bold)', color: 'var(--color-green)' }}>
                        {formatCurrency(staffMember.revenue, currency)}
                      </td>
                    </tr>
                  ))}
                  {staffLeaderboard.length === 0 && (
                    <tr>
                      <td colSpan="6" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                        No staff sales recorded
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: TILL SHIFTS & VOID LOG */}
        {activeTab === 'till_shifts' && (() => {
          const effectiveSubTab = hasMode('till_shift') ? shiftsSubTab : 'voids';
          const todayRange = getBusinessDayRange(businessDayCutoffHour, 0);
          const todayShifts = shifts.filter(s => {
            const openedMs = getOrderTimestampMs(s.openedAt);
            return openedMs && openedMs >= todayRange.startMs && openedMs <= todayRange.endMs;
          });
          const consolidated = todayShifts.reduce((acc, s) => {
            const cash = Number(s.cashSalesAmount) || 0;
            const card = Number(s.cardSalesAmount) || 0;
            const upi = Number(s.upiSalesAmount) || 0;
            const midDrops = (s.cashDrops || []).reduce((sum, d) => sum + (Number(d.amount) || 0), 0);
            acc.cash += cash;
            acc.card += card;
            acc.upi += upi;
            acc.sales += cash + card + upi;
            acc.discounts += Number(s.discountTotal) || 0;
            acc.safeDrops += midDrops + (Number(s.removedForDeposit) || 0);
            acc.variance += s.status === 'closed' ? (Number(s.variance) || 0) : 0;
            return acc;
          }, { cash: 0, card: 0, upi: 0, sales: 0, discounts: 0, safeDrops: 0, variance: 0 });

          return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            {hasMode('till_shift') && hasMode('audit_shield') && (
              <div className="reports-custom-mode-switch" style={{ alignSelf: 'flex-start' }} role="tablist" aria-label="Shift view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveSubTab === 'shifts'}
                  className={`reports-custom-mode-btn ${effectiveSubTab === 'shifts' ? 'active' : ''}`}
                  onClick={() => setShiftsSubTab('shifts')}
                >
                  Cash Shifts
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveSubTab === 'voids'}
                  className={`reports-custom-mode-btn ${effectiveSubTab === 'voids' ? 'active' : ''}`}
                  onClick={() => setShiftsSubTab('voids')}
                >
                  Void Log
                </button>
              </div>
            )}

            {effectiveSubTab === 'shifts' && todayShifts.length > 0 && (
              <div className="card card-padded">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 'var(--space-3)' }}>
                  <div>
                    <span className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      Today&apos;s Consolidated Shifts ({todayShifts.length} {todayShifts.length === 1 ? 'Shift' : 'Shifts'})
                    </span>
                    <span className="text-secondary text-caption1">
                      Business Day: {formatCutoffHourLabel(businessDayCutoffHour)} – Present · Combines all cashiers &amp; shifts today
                    </span>
                  </div>
                  <strong style={{ fontSize: 18, color: 'var(--color-label)' }}>
                    {formatCurrency(consolidated.sales, currency)}
                  </strong>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 'var(--space-3)' }}>
                  <div>
                    <div className="text-secondary text-caption2" style={{ textTransform: 'uppercase', fontWeight: 600 }}>Cash Sales</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-green)' }}>{formatCurrency(consolidated.cash, currency)}</div>
                  </div>
                  <div>
                    <div className="text-secondary text-caption2" style={{ textTransform: 'uppercase', fontWeight: 600 }}>Card Sales</div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{formatCurrency(consolidated.card, currency)}</div>
                  </div>
                  <div>
                    <div className="text-secondary text-caption2" style={{ textTransform: 'uppercase', fontWeight: 600 }}>UPI Sales</div>
                    <div style={{ fontSize: 15, fontWeight: 700 }}>{formatCurrency(consolidated.upi, currency)}</div>
                  </div>
                  {consolidated.discounts > 0 && (
                    <div>
                      <div className="text-secondary text-caption2" style={{ textTransform: 'uppercase', fontWeight: 600 }}>Discounts &amp; Comps</div>
                      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-red)' }}>-{formatCurrency(consolidated.discounts, currency)}</div>
                    </div>
                  )}
                  <div>
                    <div className="text-secondary text-caption2" style={{ textTransform: 'uppercase', fontWeight: 600 }}>Total Safe / Bank</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--color-accent)' }}>{formatCurrency(consolidated.safeDrops, currency)}</div>
                  </div>
                  <div>
                    <div className="text-secondary text-caption2" style={{ textTransform: 'uppercase', fontWeight: 600 }}>Combined Diff</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: consolidated.variance === 0 ? 'var(--color-green)' : 'var(--color-red)' }}>
                      {formatCurrency(consolidated.variance, currency)}
                    </div>
                  </div>
                </div>
              </div>
            )}

          {effectiveSubTab === 'shifts' && (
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
                    {['Opened At', 'Closed At', 'Cashier', 'Status', 'Start Cash', 'Expected', 'Counted', 'Discounts', 'Safe / Bank', 'Kept', 'Difference', 'Actions'].map(h => (
                      <th key={h} style={{ padding: 'var(--space-3) var(--space-4)', textAlign: 'left', fontSize: 'var(--text-caption1)', fontWeight: 'var(--weight-semibold)', color: 'var(--color-label-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>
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
                    const midDrops = (s.cashDrops || []).reduce((sum, d) => sum + (Number(d.amount) || 0), 0);
                    const totalMovedSafeBank = Math.round((midDrops + (Number(s.removedForDeposit) || 0)) * 100) / 100;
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
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', fontWeight: (Number(s.discountTotal) || 0) > 0 ? 600 : 400, color: (Number(s.discountTotal) || 0) > 0 ? 'var(--color-red)' : 'var(--color-label-secondary)' }}>
                          {(Number(s.discountTotal) || 0) > 0 ? `-${formatCurrency(s.discountTotal, currency)}` : '—'}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)', fontWeight: 600, color: totalMovedSafeBank > 0 ? 'var(--color-accent)' : 'var(--color-label-secondary)' }}>
                          {s.status === 'closed' || midDrops > 0 ? formatCurrency(totalMovedSafeBank, currency) : '—'}
                        </td>
                        <td style={{ padding: 'var(--space-3) var(--space-4)', fontSize: 'var(--text-footnote)' }}>
                          {s.status === 'closed' ? formatCurrency(s.keptFloat || 0, currency) : '—'}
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
                      <td colSpan="12" style={{ textAlign: 'center', padding: 'var(--space-8)', color: 'var(--color-label-tertiary)' }}>
                        No shifts recorded.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}

          {/* Void Log inside Shifts tab when audit_shield is active */}
          {effectiveSubTab === 'voids' && (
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
          </div>
          );
        })()}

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
                  report += formatShiftDiscountLines(z, currency);
                  report += `--------------------------------------\n`;
                  const cashInsAmt = (z.cashIns ?? []).reduce((sum, c) => sum + c.amount, 0);
                  const dropsAmt = (z.cashDrops ?? []).reduce((sum, d) => sum + d.amount, 0);
                  const paidOutsAmt = (z.paidOuts ?? []).reduce((sum, p) => sum + p.amount, 0);
                  report += formatMonospace('CASH ADDED (IN)', `+${formatCurrency(cashInsAmt, currency)}`);
                  report += formatMonospace('TOTAL CASH DROPS', `-${formatCurrency(dropsAmt, currency)}`);
                  report += formatMonospace('TOTAL PAID-OUTS', `-${formatCurrency(paidOutsAmt, currency)}`);
                  report += `--------------------------------------\n`;
                  report += formatMonospace('EXPECTED CASH', formatCurrency(z.expectedCash || 0, currency));
                  if (z.status === 'closed') {
                    report += formatMonospace('COUNTED CASH', formatCurrency(z.actualCash || 0, currency));
                    report += formatMonospace('DRAWER VARIANCE', formatCurrency(z.variance || 0, currency));
                    if (z.keptFloat != null || z.removedForDeposit != null) {
                      const totalMovedSafeBank = Math.round((dropsAmt + (Number(z.removedForDeposit) || 0)) * 100) / 100;
                      report += `--------------------------------------\n`;
                      report += formatMonospace('KEPT IN DRAWER', formatCurrency(z.keptFloat || 0, currency));
                      report += formatMonospace('MOVED AT CLOSE', formatCurrency(z.removedForDeposit || 0, currency));
                      if (dropsAmt > 0) {
                        report += formatMonospace('TOTAL TO SAFE/BANK', formatCurrency(totalMovedSafeBank, currency));
                      }
                    }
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
                    report += formatShiftDiscountLines(z, currency);
                    report += `--------------------------------------\n`;
                    const cashInsAmt = (z.cashIns ?? []).reduce((sum, c) => sum + c.amount, 0);
                    const dropsAmt = (z.cashDrops ?? []).reduce((sum, d) => sum + d.amount, 0);
                    const paidOutsAmt = (z.paidOuts ?? []).reduce((sum, p) => sum + p.amount, 0);
                    report += formatMonospace('CASH ADDED (IN)', `+${formatCurrency(cashInsAmt, currency)}`);
                    report += formatMonospace('TOTAL CASH DROPS', `-${formatCurrency(dropsAmt, currency)}`);
                    report += formatMonospace('TOTAL PAID-OUTS', `-${formatCurrency(paidOutsAmt, currency)}`);
                    report += `--------------------------------------\n`;
                    report += formatMonospace('EXPECTED CASH', formatCurrency(z.expectedCash || 0, currency));
                    if (z.status === 'closed') {
                      report += formatMonospace('COUNTED CASH', formatCurrency(z.actualCash || 0, currency));
                      report += formatMonospace('DRAWER VARIANCE', formatCurrency(z.variance || 0, currency));
                      if (z.keptFloat != null || z.removedForDeposit != null) {
                        report += `--------------------------------------\n`;
                        report += formatMonospace('KEPT FOR NEXT SHIFT', formatCurrency(z.keptFloat || 0, currency));
                        report += formatMonospace('DEPOSIT / REMOVED', formatCurrency(z.removedForDeposit || 0, currency));
                      }
                    }
                    report += `======================================\n\n`;

                    printTextReport('Historic Z-Report', report);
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
