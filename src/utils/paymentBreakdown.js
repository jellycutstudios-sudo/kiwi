import { formatCurrency } from './formatCurrency';

const METHOD_META = {
  cash: { label: 'Cash', color: '#10b981', bg: 'rgba(16, 185, 129, 0.14)' },
  upi: { label: 'UPI', color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.14)' },
  card: { label: 'Card', color: '#0284c7', bg: 'rgba(2, 132, 199, 0.14)' },
  terminal: { label: 'Terminal', color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.14)' },
  voucher: { label: 'Voucher', color: '#d97706', bg: 'rgba(217, 119, 6, 0.14)' },
  gift_card: { label: 'Gift Card', color: '#d97706', bg: 'rgba(217, 119, 6, 0.14)' },
  khata: { label: 'Khata', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)' },
  online: { label: 'Online', color: '#6366f1', bg: 'rgba(99, 102, 241, 0.14)' },
  split: { label: 'Split', color: '#0284c7', bg: 'rgba(2, 132, 199, 0.14)' },
};

/**
 * Normalizes a payment method key into a display label and badge palette.
 */
export function getPaymentMethodMeta(method) {
  const key = String(method || 'cash').trim().toLowerCase();
  if (METHOD_META[key]) return { key, ...METHOD_META[key] };
  const label = key ? key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ') : 'Cash';
  return { key, label, color: '#64748b', bg: 'rgba(100, 116, 139, 0.14)' };
}

/**
 * Extracts normalized split payment legs and a compact summary string for an order.
 * Returns null when the order has no split legs.
 */
export function getOrderSplitBreakdown(order, currency = '₹') {
  const rawLegs = Array.isArray(order?.splitPayments) ? order.splitPayments : [];
  const validLegs = rawLegs.filter(leg => Number(leg?.amount) > 0);
  if (validLegs.length === 0) return null;

  const methodCounts = {};
  for (const leg of validLegs) {
    const key = getPaymentMethodMeta(leg.method).key;
    methodCounts[key] = (methodCounts[key] || 0) + 1;
  }
  const hasDuplicateMethods = Object.values(methodCounts).some(c => c > 1);

  const legs = validLegs.map((leg, idx) => {
    const meta = getPaymentMethodMeta(leg.method);
    const amount = Math.round((Number(leg.amount) || 0) * 100) / 100;
    return {
      ...meta,
      index: idx + 1,
      amount,
      displayLabel: hasDuplicateMethods ? `Share ${idx + 1} · ${meta.label}` : meta.label,
    };
  });

  // Aggregate by method for compact list previews (e.g. "Cash ₹664 + UPI ₹331")
  const aggregatedMap = new Map();
  for (const leg of legs) {
    const existing = aggregatedMap.get(leg.key);
    if (existing) {
      existing.amount = Math.round((existing.amount + leg.amount) * 100) / 100;
    } else {
      aggregatedMap.set(leg.key, { ...leg });
    }
  }
  const aggregated = Array.from(aggregatedMap.values());

  const compactPrice = (amt) => formatCurrency(amt, currency).replace(/\.00$/, '');
  const inlineSummary = aggregated
    .map(part => `${part.label} ${compactPrice(part.amount)}`)
    .join(' + ');

  return {
    legs,
    aggregated,
    hasDuplicateMethods,
    inlineSummary,
  };
}
