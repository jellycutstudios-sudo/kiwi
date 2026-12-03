/**
 * Shared summary of active kitchen/counter orders for POS navigation indicators.
 * @param {Array} activeOrders
 * @returns {{
 *   runningOrders: Array,
 *   readyOrdersCount: number,
 *   onlineOrdersCount: number,
 *   pendingOnlineOrdersCount: number,
 *   takeawayOrdersCount: number,
 *   defaultFilter: string,
 * }}
 */
export function computePosOrdersSummary(activeOrders, settledOrderOverrides = {}) {
  const overrides = settledOrderOverrides || {};
  const runningOrders = (activeOrders || [])
    .map(o => (o && overrides[o.id] ? { ...o, ...overrides[o.id] } : o))
    .filter(o => {
      if (!o) return false;
      if (['billed', 'cancelled', 'void', 'merged'].includes(o.status)) return false;
      const pm = String(o.paymentMethod || '').toLowerCase().trim();
      const isPaid =
        o.paid === true ||
        o.isComplimentary === true ||
        o.isPrivateSale === true ||
        Boolean(pm && pm !== 'unpaid' && !pm.includes('unpaid'));
      if (o.status === 'completed' && isPaid) return false;
      if (isPaid && o.type !== 'dine-in' && ['pending', 'preparing'].includes(o.status)) return false;
      return true;
    });

  const readyOrdersCount = runningOrders.filter(o => o.status === 'ready').length;
  const onlineOrdersCount = runningOrders.filter(
    o => o.type === 'online' || Boolean(o.source) || o.orderType === 'delivery'
  ).length;
  const pendingOnlineOrdersCount = runningOrders.filter(
    o => (o.type === 'online' || Boolean(o.source) || o.orderType === 'delivery') && o.status === 'pending'
  ).length;
  const takeawayOrdersCount = runningOrders.filter(
    o =>
      o.type === 'takeaway' ||
      o.type === 'pickup' ||
      (o.type === 'online' && o.orderType === 'takeaway')
  ).length;

  const defaultFilter = 'all';

  return {
    runningOrders,
    readyOrdersCount,
    onlineOrdersCount,
    pendingOnlineOrdersCount,
    takeawayOrdersCount,
    defaultFilter,
  };
}
