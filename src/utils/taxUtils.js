/**
 * Universal Inherited Tax Engine (Shopify / Stripe architecture)
 * Supports:
 *  1. 3-Tier Fallback Inheritance: Item Override -> Category Override -> Store taxConfig Default
 *  2. 1-Pass Universal Calculation with Penny-Accurate Rounding
 *  3. India GST (CGST + SGST), Middle East / UK VAT, Flat Tax, or Tax-Exempt / Zero-Rated (0%)
 *  4. Tax Inclusive vs Exclusive per rate or global
 *  5. Contextual Service-Type Tax (e.g. Dine-In vs Takeaway vs Delivery)
 *  6. 100% backward compatible with legacy computeTax(subtotal, taxConfig)
 */

/**
 * Resolves the effective tax rate, type, and mode for a given item using 3-tier inheritance:
 * 1. Item Level Override
 * 2. Category Level Override
 * 3. Contextual Rule (e.g. reduced rate for takeaway in UK/Germany)
 * 4. Store Default Fallback
 */
export function resolveItemTaxRule(item = {}, category = {}, taxConfig = {}, orderType = 'dine-in') {
  // 1. Item Level Override
  if (item?.taxRate != null && item.taxRate !== '') {
    const rate = Number(item.taxRate);
    return {
      rate,
      type: item.taxType || taxConfig?.type || 'vat',
      mode: item.taxMode || taxConfig?.mode || 'exclusive',
      label: item.taxLabel || (rate === 0 ? 'Zero-Rated (0%)' : (taxConfig?.type === 'vat' ? `VAT (${rate}%)` : `Tax (${rate}%)`))
    };
  }

  // 2. Category Level Override
  if (category?.taxRate != null && category.taxRate !== '') {
    const rate = Number(category.taxRate);
    return {
      rate,
      type: category.taxType || taxConfig?.type || 'vat',
      mode: category.taxMode || taxConfig?.mode || 'exclusive',
      label: category.taxLabel || (rate === 0 ? 'Zero-Rated (0%)' : (taxConfig?.type === 'vat' ? `VAT (${rate}%)` : `Tax (${rate}%)`))
    };
  }

  // 3. Service-mode contextual rule (e.g. reduced rate for takeaway in UK/Germany)
  if (orderType === 'takeaway' && taxConfig?.takeawayRate != null && taxConfig.takeawayRate !== '') {
    const takeawayRate = Number(taxConfig.takeawayRate);
    return {
      rate: takeawayRate,
      type: taxConfig.type || 'vat',
      mode: taxConfig.mode || 'exclusive',
      label: taxConfig.takeawayLabel || (taxConfig.type === 'vat' ? `VAT (${takeawayRate}%)` : `Tax (${takeawayRate}%)`)
    };
  }

  // 4. Store Default Fallback
  const defaultRate = taxConfig?.type === 'gst'
    ? ((taxConfig?.cgst != null && taxConfig?.sgst != null) ? (Number(taxConfig.cgst) + Number(taxConfig.sgst)) : (Number(taxConfig?.rate) || 0))
    : (Number(taxConfig?.rate) || 0);

  return {
    rate: Number(defaultRate) || 0,
    type: taxConfig?.type || 'none',
    mode: taxConfig?.mode || 'exclusive',
    cgst: taxConfig?.cgst != null ? Number(taxConfig.cgst) : undefined,
    sgst: taxConfig?.sgst != null ? Number(taxConfig.sgst) : undefined,
    label: taxConfig?.type === 'vat' ? `VAT (${defaultRate}%)` : `Tax (${defaultRate}%)`
  };
}

export function computePackagingCharge({
  items = [],
  orderType = 'dine-in',
  baseSubtotal = 0,
  packagingConfig = null,
  waived = false
} = {}) {
  if (waived || !items || items.length === 0 || !packagingConfig) return 0;
  const mode = packagingConfig.mode || 'none';
  if (mode === 'none') return 0;

  const allowedTypes = Array.isArray(packagingConfig.applyTo)
    ? packagingConfig.applyTo
    : ['takeaway', 'delivery'];
  const appliesToOrder = allowedTypes.includes(orderType);
  const packedItems = items.filter(item => Boolean(item?.isTakeaway));
  const appliesToPackedDineIn = orderType === 'dine-in' && allowedTypes.includes('takeaway') && packedItems.length > 0;
  if (!appliesToOrder && !appliesToPackedDineIn) return 0;

  const targetItems = appliesToOrder ? items : packedItems;
  const targetSubtotal = appliesToOrder
    ? baseSubtotal
    : packedItems.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity ?? item.qty) || 1), 0);

  const configAmt = Number(packagingConfig.amount) || 0;
  if (mode === 'flat') {
    return configAmt > 0 ? Math.round(configAmt * 100) / 100 : 0;
  }
  if (mode === 'percent') {
    return configAmt > 0 && targetSubtotal > 0
      ? Math.round(((targetSubtotal * configAmt) / 100) * 100) / 100
      : 0;
  }
  if (mode === 'per_item') {
    const total = targetItems.reduce((sum, item) => {
      const qty = Number(item.quantity ?? item.qty) || 1;
      const itemFee = (item.packagingCharge != null && item.packagingCharge !== '')
        ? Number(item.packagingCharge) || 0
        : configAmt;
      return sum + itemFee * qty;
    }, 0);
    return Math.round(total * 100) / 100;
  }
  return 0;
}

export function computeRoundOff(rawTotal, cashRounding = 'exact') {
  const cleanRaw = Math.max(0, Math.round((Number(rawTotal) || 0) * 100) / 100);
  if (!cashRounding || cashRounding === 'exact' || cleanRaw <= 0) {
    return { rawTotal: cleanRaw, roundOffAmount: 0, roundedTotal: cleanRaw };
  }
  let roundedTotal = cleanRaw;
  if (cashRounding === 'nearest_integer') {
    roundedTotal = Math.round(cleanRaw);
  } else if (cashRounding === 'nearest_half') {
    roundedTotal = Math.round(cleanRaw * 2) / 2;
  }
  const roundOffAmount = Math.round((roundedTotal - cleanRaw) * 100) / 100;
  return { rawTotal: cleanRaw, roundOffAmount, roundedTotal };
}

/**
 * 1-Pass Universal Line-Item Tax Calculation
 */
export function computeOrderTaxes(items = [], categoriesMap = {}, taxConfig = {}, options = {}) {
  const {
    discountAmount = 0,
    pointsDiscount = 0,
    serviceChargeAmount = 0,
    serviceChargeTaxable = false,
    packagingAmount = 0,
    packagingTaxable = false,
    orderType = 'dine-in'
  } = options;

  if (!items || items.length === 0) {
    return {
      type: taxConfig?.type || 'none',
      mode: taxConfig?.mode || 'exclusive',
      baseSubtotal: 0,
      lines: [],
      inclusiveTaxTotal: 0,
      exclusiveTaxTotal: 0,
      taxTotal: 0,
      total: 0
    };
  }

  const taxLinesMap = {};
  let grossSubtotal = 0;
  let computedBaseSubtotal = 0;
  let totalCalculatedTax = 0;
  let totalInclusiveTax = 0;
  let totalExclusiveTax = 0;

  // Total discounts to distribute proportionally across line items
  const totalItemSubtotal = items.reduce((sum, i) => sum + (Number(i.price) || 0) * (Number(i.quantity ?? i.qty) || 1), 0);
  const totalNetDiscount = Math.min(totalItemSubtotal, (Number(discountAmount) || 0) + (Number(pointsDiscount) || 0));
  const discountRatio = totalItemSubtotal > 0 ? (1 - totalNetDiscount / totalItemSubtotal) : 1;

  for (const item of items) {
    const qty = Number(item.quantity ?? item.qty) || 1;
    const price = Number(item.price) || 0;
    const rawLineTotal = Math.round(price * qty * 100) / 100;
    grossSubtotal += rawLineTotal;

    // Apply proportional discount to line item base
    const lineNetTotal = Math.round(rawLineTotal * discountRatio * 100) / 100;

    // Resolve category (direct categoryId or scan categoriesMap)
    let category = (item.categoryId && categoriesMap?.[item.categoryId]) ? categoriesMap[item.categoryId] : null;
    if (!category && categoriesMap) {
      const targetId = item.menuItemId || item.id;
      for (const cat of Object.values(categoriesMap)) {
        if (Array.isArray(cat?.items) && cat.items.some(i => i.id === targetId || i.id === item.id)) {
          category = cat;
          break;
        }
      }
    }
    category = category || {};

    const itemTaxRule = resolveItemTaxRule(item, category, taxConfig, orderType);

    if (itemTaxRule.type === 'none' || itemTaxRule.rate === 0) {
      computedBaseSubtotal += lineNetTotal;
      if (itemTaxRule.rate === 0 && (item.taxRate === 0 || category.taxRate === 0)) {
        const zeroLabel = itemTaxRule.label || 'Zero-Rated (0%)';
        if (!taxLinesMap[zeroLabel]) {
          taxLinesMap[zeroLabel] = { label: zeroLabel, amount: 0 };
        }
      }
      continue;
    }

    const rate = itemTaxRule.rate;
    const isInclusive = itemTaxRule.mode === 'inclusive';

    if (itemTaxRule.type === 'gst') {
      const cgstRate = itemTaxRule.cgst ?? (rate / 2);
      const sgstRate = itemTaxRule.sgst ?? (rate / 2);
      const cgstLabel = `CGST (${cgstRate}%)`;
      const sgstLabel = `SGST (${sgstRate}%)`;

      if (isInclusive) {
        const base = Math.round((lineNetTotal / (1 + rate / 100)) * 100) / 100;
        const lineTax = Math.round((lineNetTotal - base) * 100) / 100;
        const cgstAmt = Math.round((lineTax * (cgstRate / (rate || 1))) * 100) / 100;
        const sgstAmt = Math.round((lineTax - cgstAmt) * 100) / 100;

        computedBaseSubtotal += base;
        totalCalculatedTax += lineTax;
        totalInclusiveTax += lineTax;

        taxLinesMap[cgstLabel] = { label: cgstLabel, amount: (taxLinesMap[cgstLabel]?.amount || 0) + cgstAmt };
        taxLinesMap[sgstLabel] = { label: sgstLabel, amount: (taxLinesMap[sgstLabel]?.amount || 0) + sgstAmt };
      } else {
        const cgstAmt = Math.round(((lineNetTotal * cgstRate) / 100) * 100) / 100;
        const sgstAmt = Math.round(((lineNetTotal * sgstRate) / 100) * 100) / 100;
        const lineTax = Math.round((cgstAmt + sgstAmt) * 100) / 100;

        computedBaseSubtotal += lineNetTotal;
        totalCalculatedTax += lineTax;
        totalExclusiveTax += lineTax;

        taxLinesMap[cgstLabel] = { label: cgstLabel, amount: (taxLinesMap[cgstLabel]?.amount || 0) + cgstAmt };
        taxLinesMap[sgstLabel] = { label: sgstLabel, amount: (taxLinesMap[sgstLabel]?.amount || 0) + sgstAmt };
      }
    } else {
      // VAT / Flat rate
      const taxLabel = itemTaxRule.label;
      if (isInclusive) {
        const base = Math.round((lineNetTotal / (1 + rate / 100)) * 100) / 100;
        const lineTax = Math.round((lineNetTotal - base) * 100) / 100;

        computedBaseSubtotal += base;
        totalCalculatedTax += lineTax;
        totalInclusiveTax += lineTax;

        taxLinesMap[taxLabel] = { label: taxLabel, amount: (taxLinesMap[taxLabel]?.amount || 0) + lineTax };
      } else {
        const lineTax = Math.round(((lineNetTotal * rate) / 100) * 100) / 100;

        computedBaseSubtotal += lineNetTotal;
        totalCalculatedTax += lineTax;
        totalExclusiveTax += lineTax;

        taxLinesMap[taxLabel] = { label: taxLabel, amount: (taxLinesMap[taxLabel]?.amount || 0) + lineTax };
      }
    }
  }

  // Service charge tax calculation if taxable
  if (serviceChargeTaxable && serviceChargeAmount > 0) {
    const scDefaultRate = taxConfig?.type === 'gst' ? ((taxConfig.cgst ?? 9) + (taxConfig.sgst ?? 9)) : (taxConfig?.rate ?? 0);
    if (scDefaultRate > 0) {
      const scTax = Math.round(((serviceChargeAmount * scDefaultRate) / 100) * 100) / 100;
      totalCalculatedTax += scTax;
      totalExclusiveTax += scTax;
      const scLabel = `Tax on Service Charge (${scDefaultRate}%)`;
      taxLinesMap[scLabel] = { label: scLabel, amount: scTax };
    }
  }

  // Packaging / parcel charge tax calculation if taxable
  if (packagingTaxable && packagingAmount > 0 && taxConfig?.type && taxConfig.type !== 'none') {
    if (taxConfig.type === 'gst') {
      const cgstRate = taxConfig.cgst ?? (Number(taxConfig.rate || 5) / 2);
      const sgstRate = taxConfig.sgst ?? (Number(taxConfig.rate || 5) / 2);
      const totalPkgGstRate = cgstRate + sgstRate;
      if (totalPkgGstRate > 0) {
        const cgstAmt = Math.round(((packagingAmount * cgstRate) / 100) * 100) / 100;
        const sgstAmt = Math.round(((packagingAmount * sgstRate) / 100) * 100) / 100;
        totalCalculatedTax += cgstAmt + sgstAmt;
        totalExclusiveTax += cgstAmt + sgstAmt;
        const cgstLabel = `CGST (${cgstRate}%)`;
        const sgstLabel = `SGST (${sgstRate}%)`;
        taxLinesMap[cgstLabel] = { label: cgstLabel, amount: (taxLinesMap[cgstLabel]?.amount || 0) + cgstAmt };
        taxLinesMap[sgstLabel] = { label: sgstLabel, amount: (taxLinesMap[sgstLabel]?.amount || 0) + sgstAmt };
      }
    } else {
      const pkgRate = Number(taxConfig.rate) || 0;
      if (pkgRate > 0) {
        const pkgTax = Math.round(((packagingAmount * pkgRate) / 100) * 100) / 100;
        totalCalculatedTax += pkgTax;
        totalExclusiveTax += pkgTax;
        const pkgLabel = taxConfig.type === 'vat' ? `VAT (${pkgRate}%)` : `Tax (${pkgRate}%)`;
        taxLinesMap[pkgLabel] = { label: pkgLabel, amount: (taxLinesMap[pkgLabel]?.amount || 0) + pkgTax };
      }
    }
  }

  // Format lines array with rounding
  const lines = Object.values(taxLinesMap).map(l => ({
    label: l.label,
    amount: Math.round(l.amount * 100) / 100
  }));

  const finalTaxTotal = Math.round(totalCalculatedTax * 100) / 100;
  const inclusiveTaxTotal = Math.round(totalInclusiveTax * 100) / 100;
  const exclusiveTaxTotal = Math.round(totalExclusiveTax * 100) / 100;

  return {
    type: taxConfig?.type || 'none',
    mode: taxConfig?.mode || 'exclusive',
    baseSubtotal: Math.round(computedBaseSubtotal * 100) / 100,
    lines,
    inclusiveTaxTotal,
    exclusiveTaxTotal,
    taxTotal: finalTaxTotal,
    total: Math.round((computedBaseSubtotal + finalTaxTotal) * 100) / 100
  };
}

/**
 * Single Source of Truth Bill Calculator.
 * Used across cart totals, table merges, split checks, and receipts so all numbers stay identical.
 */
export function calculateBillSummary({
  items = [],
  categoriesMap = {},
  restaurant = {},
  orderType = 'dine-in',
  discount = 0,
  discountType = 'fixed',
  promoDiscount = 0,
  pointsDiscount = 0,
  isComplimentary = false,
  packagingWaived = false,
  tipAmount = 0,
  giftCardDeduction = 0,
} = {}) {
  const subtotal = Math.round(
    (items || []).reduce((sum, i) => sum + (Number(i.price) || 0) * (Number(i.quantity ?? i.qty) || 0), 0) * 100
  ) / 100;

  let manualDiscountAmount = 0;
  if (!isComplimentary && discount > 0) {
    if (discountType === 'percent') {
      const effectiveRate = Math.min(Math.max(0, Number(discount) || 0), 100);
      manualDiscountAmount = Math.round(((subtotal * effectiveRate) / 100) * 100) / 100;
    } else {
      manualDiscountAmount = Math.min(Math.max(0, Number(discount) || 0), subtotal);
    }
  }

  const promoDiscountAmount = isComplimentary ? 0 : Math.max(0, Number(promoDiscount) || 0);
  const discountAmount = isComplimentary
    ? subtotal
    : Math.min(subtotal, Math.round((manualDiscountAmount + promoDiscountAmount) * 100) / 100);

  const effectivePointsDiscount = isComplimentary
    ? 0
    : Math.min(Math.max(0, Number(pointsDiscount) || 0), Math.max(0, subtotal - discountAmount));

  const baseTaxable = Math.max(0, Math.round((subtotal - discountAmount - effectivePointsDiscount) * 100) / 100);

  const serviceChargeRate = Number(restaurant?.serviceChargeRate) || 0;
  const serviceChargeAmount = (!isComplimentary && serviceChargeRate > 0)
    ? Math.round(((baseTaxable * serviceChargeRate) / 100) * 100) / 100
    : 0;
  const serviceChargeTaxable = restaurant?.serviceChargeTaxable === 'yes';

  const packagingAmount = isComplimentary
    ? 0
    : computePackagingCharge({
        items,
        orderType,
        baseSubtotal: baseTaxable,
        packagingConfig: restaurant?.workflowConfig?.packagingConfig,
        waived: Boolean(packagingWaived),
      });
  const packagingTaxable = restaurant?.workflowConfig?.packagingConfig?.taxable !== false;

  const taxConfig = restaurant?.taxConfig ?? { type: 'none', rate: 0 };
  const taxInfo = computeOrderTaxes(items, categoriesMap, taxConfig, {
    discountAmount,
    pointsDiscount: effectivePointsDiscount,
    serviceChargeAmount,
    serviceChargeTaxable,
    packagingAmount,
    packagingTaxable,
    orderType,
  });

  const exclusiveTaxToAdd = taxInfo?.exclusiveTaxTotal != null
    ? Number(taxInfo.exclusiveTaxTotal) || 0
    : (taxInfo?.mode === 'inclusive' ? 0 : (Number(taxInfo?.taxTotal) || 0));

  const tipAmt = isComplimentary ? 0 : Math.max(0, Number(tipAmount) || 0);
  const giftDed = isComplimentary ? 0 : Math.max(0, Number(giftCardDeduction) || 0);
  const totalBeforeGiftCard = baseTaxable + exclusiveTaxToAdd + serviceChargeAmount + packagingAmount + tipAmt;
  const rawTotal = isComplimentary ? 0 : Math.max(0, Math.round((totalBeforeGiftCard - giftDed) * 100) / 100);

  const cashRounding = restaurant?.workflowConfig?.cashRounding || 'exact';
  const { roundOffAmount, roundedTotal: total } = isComplimentary
    ? { roundOffAmount: 0, roundedTotal: 0 }
    : computeRoundOff(rawTotal, cashRounding);

  return {
    subtotal,
    manualDiscountAmount,
    promoDiscountAmount,
    discountAmount,
    pointsDiscount: effectivePointsDiscount,
    baseTaxable,
    serviceChargeAmount,
    packagingAmount,
    taxInfo,
    taxTotal: Number(taxInfo?.taxTotal) || 0,
    inclusiveTaxTotal: Number(taxInfo?.inclusiveTaxTotal) || 0,
    exclusiveTaxTotal: exclusiveTaxToAdd,
    rawTotal,
    roundOffAmount,
    total,
  };
}

/**
 * Universal computeTax entrypoint
 * Backward compatible: accepts numeric subtotal or items array / options.items
 */
export function computeTax(subtotal, taxConfig = {}, options = {}) {
  // If called with items array directly or via options
  if (Array.isArray(subtotal)) {
    return computeOrderTaxes(subtotal, options.categoriesMap || {}, taxConfig, options);
  }
  if (options && options.items && Array.isArray(options.items) && options.items.length > 0) {
    return computeOrderTaxes(options.items, options.categoriesMap || {}, taxConfig, {
      ...options,
      subtotal
    });
  }

  // Legacy single-subtotal flat formula (100% backward compatible)
  const numSubtotal = Number(subtotal) || 0;
  const { type = 'none', rate = 0, cgst, sgst, mode = 'exclusive' } = taxConfig;
  const isInclusive = mode === 'inclusive';

  switch (type) {
    case 'gst': {
      // India GST — CGST + SGST
      const totalRate = (cgst != null && sgst != null) ? (Number(cgst) + Number(sgst)) : Number(rate);
      const cgstRate = cgst != null ? Number(cgst) : totalRate / 2;
      const sgstRate = sgst != null ? Number(sgst) : totalRate / 2;

      if (isInclusive) {
        const baseSubtotal = totalRate > 0 ? Math.round((numSubtotal / (1 + totalRate / 100)) * 100) / 100 : numSubtotal;
        const taxTotal = Math.round((numSubtotal - baseSubtotal) * 100) / 100;
        const cgstAmt = Math.round((taxTotal * (cgstRate / (totalRate || 1))) * 100) / 100;
        const sgstAmt = Math.round((taxTotal - cgstAmt) * 100) / 100;
        return {
          type: 'gst',
          mode: 'inclusive',
          baseSubtotal,
          lines: [
            { label: `CGST (${cgstRate}%)`, amount: cgstAmt },
            { label: `SGST (${sgstRate}%)`, amount: sgstAmt },
          ],
          taxTotal,
          total: numSubtotal,
        };
      }

      const cgstAmt  = Math.round((numSubtotal * cgstRate / 100) * 100) / 100;
      const sgstAmt  = Math.round((numSubtotal * sgstRate / 100) * 100) / 100;
      const taxTotal = Math.round((cgstAmt + sgstAmt) * 100) / 100;
      return {
        type: 'gst',
        mode: 'exclusive',
        baseSubtotal: numSubtotal,
        lines: [
          { label: `CGST (${cgstRate}%)`, amount: cgstAmt },
          { label: `SGST (${sgstRate}%)`, amount: sgstAmt },
        ],
        taxTotal,
        total: Math.round((numSubtotal + taxTotal) * 100) / 100,
      };
    }
    case 'vat': {
      const numRate = Number(rate) || 0;
      if (isInclusive) {
        const baseSubtotal = numRate > 0 ? Math.round((numSubtotal / (1 + numRate / 100)) * 100) / 100 : numSubtotal;
        const vatAmt = Math.round((numSubtotal - baseSubtotal) * 100) / 100;
        return {
          type: 'vat',
          mode: 'inclusive',
          baseSubtotal,
          lines: [{ label: `VAT (${numRate}%)`, amount: vatAmt }],
          taxTotal: vatAmt,
          total: numSubtotal,
        };
      }
      const vatAmt = Math.round((numSubtotal * numRate / 100) * 100) / 100;
      return {
        type: 'vat',
        mode: 'exclusive',
        baseSubtotal: numSubtotal,
        lines: [{ label: `VAT (${numRate}%)`, amount: vatAmt }],
        taxTotal: vatAmt,
        total: Math.round((numSubtotal + vatAmt) * 100) / 100,
      };
    }
    case 'flat': {
      const numRate = Number(rate) || 0;
      if (isInclusive) {
        const baseSubtotal = numRate > 0 ? Math.round((numSubtotal / (1 + numRate / 100)) * 100) / 100 : numSubtotal;
        const taxAmt = Math.round((numSubtotal - baseSubtotal) * 100) / 100;
        return {
          type: 'flat',
          mode: 'inclusive',
          baseSubtotal,
          lines: [{ label: `Tax (${numRate}%)`, amount: taxAmt }],
          taxTotal: taxAmt,
          total: numSubtotal,
        };
      }
      const taxAmt = Math.round((numSubtotal * numRate / 100) * 100) / 100;
      return {
        type: 'flat',
        mode: 'exclusive',
        baseSubtotal: numSubtotal,
        lines: [{ label: `Tax (${numRate}%)`, amount: taxAmt }],
        taxTotal: taxAmt,
        total: Math.round((numSubtotal + taxAmt) * 100) / 100,
      };
    }
    case 'none':
    default:
      return { type: 'none', lines: [], taxTotal: 0, total: numSubtotal };
  }
}

/**
 * Separates base item price from priced addon modifiers (e.g. Buffalo Wings 350 + Mayo 10)
 * while keeping line-item totals identical (`baseLineAmount + sum(addon.lineAmount) === qty * price`).
 */
export function splitItemModifiersForBill(item) {
  const qtyNum = Number(item?.qty) || 1;
  const unitPrice = Number(item?.price) || 0;
  const itemNameNorm = String(item?.name || '').trim().toLowerCase();
  const mods = Array.isArray(item?.selectedModifiers) ? item.selectedModifiers.filter(m => m?.name) : [];

  const isAddonGroup = (name = '') => /side|addon|add-on|extra|topping|dip|sauce|chutney/i.test(name);
  const isGenericVariantGroup = (name = '') => /^(variations?|variants?|sizes?|portions?|options?|select|choose|pick|preparation(\s*\/\s*style)?|style|portion\s*\/\s*size|portions?\s*(?:&|and|\/)\s*sizes?|spice\s*level)$/i.test(String(name || '').trim());

  const entries = mods.map(m => {
    const modQty = Number(m.qty) || 1;
    const isVariant = Boolean(m.isVariantAxis) || isGenericVariantGroup(m.modifierGroupName);
    const rawUnit = !isVariant ? (Number(m.priceAdd ?? m.price) || 0) : 0;
    // ModifierModal stores total (unitAdd * optQty) in priceAdd and prefixes name with "2× " when baseName is set
    const alreadyScaled = Boolean(m.baseName) || (modQty > 1 && /^\d+\s*[×x]\s*/i.test(String(m.name || '')));
    const addonPerItemUnit = alreadyScaled ? rawUnit : (rawUnit * modQty);
    const displayLabel = m.modifierGroupName ? `${m.modifierGroupName}: ${m.name}` : m.name;
    return {
      m,
      isVariant,
      name: (modQty > 1 && !alreadyScaled) ? `${modQty}x ${displayLabel}` : displayLabel,
      rawNameNorm: String(m.name || '').trim().toLowerCase(),
      addonPerItemUnit,
    };
  });

  let addonUnitTotal = entries.reduce((sum, e) => sum + e.addonPerItemUnit, 0);

  // If all of unitPrice comes from modifiers (base-price-0 item with a Pick-1 variation),
  // promote the primary variation into the item base price so the bill never shows 0.00.
  if (unitPrice > 0 && addonUnitTotal >= unitPrice - 0.001) {
    const primaryIdx = entries.findIndex(e => e.addonPerItemUnit > 0 && !isAddonGroup(e.m.modifierGroupName))
      !== -1
      ? entries.findIndex(e => e.addonPerItemUnit > 0 && !isAddonGroup(e.m.modifierGroupName))
      : entries.findIndex(e => e.addonPerItemUnit > 0);
    if (primaryIdx !== -1) {
      addonUnitTotal = Math.max(0, addonUnitTotal - entries[primaryIdx].addonPerItemUnit);
      entries[primaryIdx].addonPerItemUnit = 0;
    }
  }

  const variants = [];
  const addons = [];
  entries.forEach(e => {
    // Skip redundant zero-cost modifier whose name is identical to the item name (e.g. LIME -> LIME)
    if (e.addonPerItemUnit <= 0 && itemNameNorm && e.rawNameNorm === itemNameNorm) {
      return;
    }
    // Inline non-addon variations (e.g. Full, Half, PASTE: Half, MASALA: Half) right after the product name
    if (e.addonPerItemUnit <= 0 && (e.isVariant || !isAddonGroup(e.m.modifierGroupName))) {
      const variantName = String(e.m.name || '').trim();
      const groupName = String(e.m.modifierGroupName || '').trim();
      if (variantName) {
        const shouldPrefixGroup = Boolean(
          groupName
          && !isGenericVariantGroup(groupName)
          && !variantName.toLowerCase().includes(groupName.toLowerCase())
          && groupName.toLowerCase() !== itemNameNorm
        );
        variants.push(shouldPrefixGroup ? `${groupName}: ${variantName}` : variantName);
      }
      return;
    }
    addons.push({
      name: e.name,
      unitPrice: e.addonPerItemUnit,
      lineAmount: Math.round(e.addonPerItemUnit * qtyNum * 100) / 100,
    });
  });

  const displayName = variants.length > 0
    ? `${String(item?.name || '').trim()} [${variants.join(', ')}]`
    : String(item?.name || '');

  const hasSeparatedAddons = addonUnitTotal > 0 && addonUnitTotal <= unitPrice + 0.001;
  const baseUnitPrice = hasSeparatedAddons
    ? Math.max(0, Math.round((unitPrice - addonUnitTotal) * 100) / 100)
    : unitPrice;
  const baseLineAmount = Math.round(baseUnitPrice * qtyNum * 100) / 100;

  return { qtyNum, unitPrice, baseUnitPrice, baseLineAmount, addons, variants, displayName, hasSeparatedAddons };
}
