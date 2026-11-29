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
export function computePosOrdersSummary(activeOrders) {
  const runningOrders = (activeOrders || []).filter(o => {
    if (['billed', 'cancelled', 'void'].includes(o.status)) return false;
    const pm = String(o.paymentMethod || '').toLowerCase().trim();
    const isPaid =
      o.paid === true ||
      o.isComplimentary === true ||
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

  let defaultFilter = 'all';
  if (readyOrdersCount > 0) defaultFilter = 'ready';
  else if (pendingOnlineOrdersCount > 0) defaultFilter = 'online';
  else if (onlineOrdersCount > 0 && onlineOrdersCount === runningOrders.length) defaultFilter = 'online';
  else if (takeawayOrdersCount > 0 && takeawayOrdersCount === runningOrders.length) defaultFilter = 'takeaway';

  return {
    runningOrders,
    readyOrdersCount,
    onlineOrdersCount,
    pendingOnlineOrdersCount,
    takeawayOrdersCount,
    defaultFilter,
  };
}
