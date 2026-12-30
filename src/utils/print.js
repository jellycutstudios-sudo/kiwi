import toast from 'react-hot-toast';
import { useMenuStore } from '../stores/menuStore';
import { useSandboxStore } from '../stores/sandboxStore';
import { getActiveModes } from '../hooks/useBusinessConfig';
import { splitItemModifiersForBill } from './taxUtils';
import { formatCurrency } from './formatCurrency';

export { splitItemModifiersForBill };

function escapeHtml(val) {
  return String(val ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function formatPrintableDate(val, localeOptions = null) {
  let d = null;
  if (val) {
    if (typeof val.toDate === 'function') d = val.toDate();
    else if (typeof val.seconds === 'number') d = new Date(val.seconds * 1000);
    else d = new Date(val);
  }
  if (!d || isNaN(d.getTime())) d = new Date();
  return localeOptions ? d.toLocaleString([], localeOptions) : d.toLocaleString();
}

function getEffectiveOrderSubtotal(order, items = []) {
  if (order?.subtotal != null && !isNaN(Number(order.subtotal))) {
    return Number(order.subtotal) || 0;
  }
  return (items || []).reduce((sum, i) => sum + (Number(i?.price) || 0) * (Number(i?.qty) || 1), 0);
}

function _waitForDocumentImages(doc, maxWaitMs = 600) {
  const imgs = doc?.images ? Array.from(doc.images) : [];
  const pending = imgs.filter(img => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  return new Promise(resolve => {
    let remaining = pending.length;
    const timer = setTimeout(resolve, maxWaitMs);
    const onDone = () => {
      remaining -= 1;
      if (remaining <= 0) {
        clearTimeout(timer);
        resolve();
      }
    };
    pending.forEach(img => {
      img.addEventListener?.('load', onDone, { once: true });
      img.addEventListener?.('error', onDone, { once: true });
    });
  });
}

/**
 * Print HTML via hidden iframe when window.open() is blocked by browser popup blockers
 * (for example after async Firestore calls like sendToKitchen).
 */
function _printHtmlViaIframe(html, onDone) {
  if (typeof document === 'undefined' || !document.body) return false;
  try {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      iframe.remove();
      return false;
    }
    doc.open();
    doc.write(html);
    doc.close();

    let settled = false;
    const cleanup = () => {
      if (settled) return;
      settled = true;
      try { iframe.remove(); } catch {}
      if (typeof onDone === 'function') onDone();
    };
    try {
      iframe.contentWindow?.addEventListener?.('afterprint', cleanup, { once: true });
    } catch {}

    setTimeout(() => {
      _waitForDocumentImages(doc, 600).then(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch (e) {
          console.warn('[Print iframe error]', e);
        } finally {
          setTimeout(cleanup, 1200);
        }
      });
    }, 300);
    return true;
  } catch (e) {
    console.warn('[Print iframe setup failed]', e);
    return false;
  }
}

const _browserPrintQueue = [];
let _browserPrintBusy = false;

function _finishBrowserPrintJob() {
  _browserPrintBusy = false;
  const next = _browserPrintQueue.shift();
  if (next) {
    _runBrowserPrintJob(next.html, next.width, next.height);
  }
}

function _runBrowserPrintJob(html, width = 360, height = 640) {
  _browserPrintBusy = true;
  const win = typeof window !== 'undefined' && typeof window.open === 'function'
    ? window.open('', '_blank', `width=${width},height=${height}`)
    : null;
  if (win) {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      try { win.close(); } catch {}
      _finishBrowserPrintJob();
    };
    try {
      win.document.write(html);
      win.document.close();
      win.focus();
    } catch {
      done();
      return false;
    }
    const hasLifecycleEvents = typeof win.addEventListener === 'function';
    if (hasLifecycleEvents) {
      try {
        win.addEventListener('afterprint', done, { once: true });
      } catch {}
      setTimeout(() => {
        try {
          _waitForDocumentImages(win.document, 600)
            .then(() => {
              try { win.print(); } catch {}
              // Fallback release if browser does not fire afterprint (e.g. headless/popup)
              setTimeout(done, 800);
            })
            .catch(done);
        } catch {
          done();
        }
      }, 400);
    } else {
      // Test/mock window without DOM event lifecycle: release queue synchronously
      setTimeout(() => {
        try { win.print(); } catch {}
      }, 400);
      _finishBrowserPrintJob();
    }
    return true;
  }

  const ok = _printHtmlViaIframe(html, _finishBrowserPrintJob);
  if (!ok) {
    _finishBrowserPrintJob();
  }
  return ok;
}

function _openOrFallbackPrint(html, width = 360, height = 640) {
  if (_browserPrintBusy) {
    _browserPrintQueue.push({ html, width, height });
    return true;
  }
  return _runBrowserPrintJob(html, width, height);
}

/**
 * Print monospace text reports (X-Report, Z-Report) via popup or hidden iframe fallback.
 */
export function printTextReport(title, text) {
  const safeTitle = escapeHtml(title || 'Report');
  const safeBody = escapeHtml(text || '');
  const html = `<html><head><title>${safeTitle}</title><style>body{font-family:"SF Mono",Menlo,Consolas,monospace;white-space:pre;padding:20px;color:#18181b;font-size:13px;line-height:1.45;}</style></head><body>${safeBody}</body></html>`;
  return _openOrFallbackPrint(html, 480, 640);
}

// Translate Unicode text into printer-safe ASCII string before column measurement & ESC/POS encoding
export function toEscPosSafeText(text) {
  const translitMap = {
    'é': 'e', 'è': 'e', 'à': 'a', 'ù': 'u', 'ç': 'c', 'â': 'a', 'ê': 'e', 'î': 'i', 'ô': 'o', 'û': 'u',
    'ë': 'e', 'ï': 'i', 'ü': 'u', 'ö': 'o', 'ä': 'a', 'ñ': 'n',
    'ا': 'A', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'dh',
    'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': 'a',
    'غ': 'gh', 'ف': 'f', 'ق': 'q', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'و': 'w', 'ي': 'y',
    'ة': 'h', 'ء': 'a', 'أ': 'A', 'إ': 'E', 'ؤ': 'w', 'ئ': 'y', 'ى': 'y',
    // Devanagari (Hindi / Marathi)
    'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
    'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
    'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
    'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
    'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
    'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
    'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
    'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au',
    'ं': 'n', 'ँ': 'n', 'ः': 'h', '्': '',
    '।': '.', '॥': '.',
    '·': '-', '•': '-', '×': 'x', '₹': 'Rs.', '–': '-', '—': '-'
  };

  const str = String(text ?? '');
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const code = ch.charCodeAt(0);
    if (ch === '\r' || ch === '\n') {
      out += ' ';
    } else if (code < 128) {
      out += ch;
    } else if (translitMap[ch] !== undefined) {
      out += translitMap[ch];
    } else {
      out += '?';
    }
  }
  return out;
}

// A robust helper to translate Unicode strings to ASCII bytes with best-effort transliteration fallback
function unicodeToEscPosBytes(text) {
  const safe = toEscPosSafeText(text);
  const result = new Uint8Array(safe.length);
  for (let i = 0; i < safe.length; i++) {
    result[i] = safe.charCodeAt(i);
  }
  return result;
}

function wrapEscPosWords(text, maxLen, indent = '') {
  const words = toEscPosSafeText(text).trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines = [];
  let current = indent;
  const limit = Math.max(8, maxLen);
  const contentLimit = Math.max(4, limit - indent.length);
  for (const w of words) {
    if (w.length > contentLimit) {
      if (current.length > indent.length) {
        lines.push(current);
        current = indent;
      }
      for (let i = 0; i < w.length; i += contentLimit) {
        lines.push(indent + w.slice(i, i + contentLimit));
      }
      continue;
    }
    if (current === indent) {
      current += w;
    } else if (current.length + 1 + w.length <= limit) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = indent + w;
    }
  }
  if (current.length > indent.length) lines.push(current);
  return lines;
}

// Lookup Category ID for a menu item ID
function getCategoryForMenuItem(menuItemId) {
  const categories = useMenuStore.getState().categories || [];
  const cat = categories.find(c => (c.items ?? []).some(item => item.id === menuItemId));
  return cat ? cat.id : null;
}

// Auto-detect paper size from printer name or Bluetooth device model
export function detectPrinterPaperSize(name) {
  if (!name || typeof name !== 'string') return '80mm';
  const n = name.toLowerCase().trim();

  // 58mm compact indicators (2-inch, 32 cols)
  if (
    n.includes('58') ||
    n.includes('pt-2') ||
    n.includes('pt2') ||
    n.includes('mpt-2') ||
    n.includes('mpt-ii') ||
    n.includes('mpt2') ||
    n.includes('pos-58') ||
    n.includes('pos58') ||
    n.includes('zj-58') ||
    n.includes('rpp-02') ||
    n.includes('ep-58') ||
    n.includes('g58') ||
    n.includes('mini') ||
    n.includes('cat') ||
    n.includes('2-inch') ||
    n.includes('2 inch') ||
    n.includes('2"')
  ) {
    return '58mm';
  }

  // A4 / Full sheet indicators
  if (
    n.includes('a4') ||
    n.includes('laser') ||
    n.includes('deskjet') ||
    n.includes('ecotank') ||
    n.includes('inkjet') ||
    n.includes('officejet') ||
    n.includes('brother') ||
    n.includes('canon') ||
    n.includes('hp ') ||
    n.includes('xerox') ||
    n.includes('letter') ||
    n.includes('invoice') ||
    n.includes('pdf')
  ) {
    return 'a4';
  }

  // Default to standard 80mm (3-inch, 48 cols)
  return '80mm';
}

// Shared order channel label resolver for thermal bills, browser receipts, and KOTs
export function resolveOrderTypeLabel(order, restaurant, { variant = 'receipt' } = {}) {
  const isTokenEnabled = restaurant ? getActiveModes(restaurant).includes('token') : Boolean(order?.token);
  const type = order?.type;
  if (type === 'dine-in') {
    if (order?.tableName) {
      if (variant === 'escpos') return `DINE-IN | TABLE ${order.tableName}`;
      if (variant === 'a4') return `Dine-In (Table ${order.tableName})`;
      return `Table: ${order.tableName}`;
    }
    if (variant === 'escpos') return isTokenEnabled && order?.token ? `COUNTER | TOKEN #${order.token}` : 'COUNTER / DINE-IN';
    if (variant === 'a4') return 'Dine-In (Counter)';
    return isTokenEnabled && order?.token ? `Dine-In · Token: #${order.token}` : 'Dine-In';
  }
  if (type === 'takeaway' || type === 'pickup') {
    const hasToken = isTokenEnabled && order?.token;
    if (variant === 'escpos') return hasToken ? `TAKEAWAY | TOKEN #${order.token}` : 'TAKEAWAY / PICKUP';
    if (variant === 'a4') return hasToken ? `Takeaway (Token #${order.token})` : 'Takeaway (Pickup)';
    return hasToken ? `Takeaway · Token: #${order.token}` : 'Takeaway';
  }
  if (type === 'delivery') {
    const hasToken = isTokenEnabled && order?.token;
    if (variant === 'escpos') return hasToken ? `DELIVERY | TOKEN #${order.token}` : 'DELIVERY';
    if (variant === 'a4') return order?.token ? `Direct Delivery (Token #${order.token})` : 'Direct Delivery';
    return hasToken ? `Delivery · Token: #${order.token}` : 'Delivery';
  }
  const srcLabel = order?.source ? String(order.source).toUpperCase() : null;
  const extTag = order?.externalOrderId ? ` #${String(order.externalOrderId).trim()}` : '';
  if (variant === 'escpos') return srcLabel ? `${srcLabel}${extTag}` : 'ONLINE ORDER';
  if (variant === 'a4') return srcLabel ? `Online (${srcLabel}${extTag})` : 'Online Delivery';
  return srcLabel ? `${srcLabel}${extTag}` : 'Online';
}

// Helper to get line width in characters: 32 for 58mm (2-inch), 48 for 80mm (3-inch)
export function groupReceiptItems(items = []) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const grouped = [];
  const indexByKey = new Map();

  items.forEach(item => {
    if (!item || item.status === 'cancelled' || item.status === 'void') return;
    const itemId = String(item.menuItemId || item.id || '').trim().toLowerCase();
    const name = String(item.name || '').trim().toLowerCase();
    const price = Number(item.price || 0).toFixed(2);
    const variant = String(item.selectedVariant || item.variantName || item.variant || '').trim().toLowerCase();
    const mods = (Array.isArray(item.selectedModifiers) ? item.selectedModifiers : [])
      .filter(m => m?.name)
      .map(m => `${String(m.modifierGroupName || '').trim().toLowerCase()}:${String(m.name || '').trim().toLowerCase()}:${Number(m.priceAdd ?? m.price ?? 0).toFixed(2)}:${Number(m.qty) || 1}`)
      .sort()
      .join('|');
    const packTag = item.isTakeaway ? 'pack' : 'dine';
    const mergeTag = item.mergedFromLabel ? String(item.mergedFromLabel).trim().toLowerCase() : '';
    const key = `${itemId}::${name}::${price}::${variant}::${mods}::${packTag}::${mergeTag}`;
    const qtyToAdd = Number(item.qty) || 1;

    if (indexByKey.has(key)) {
      const existing = grouped[indexByKey.get(key)];
      existing.qty = (Number(existing.qty) || 1) + qtyToAdd;
    } else {
      indexByKey.set(key, grouped.length);
      grouped.push({ ...item, qty: qtyToAdd });
    }
  });

  return grouped;
}

function getPrinterLineWidth(printerConfig) {
  return printerConfig?.paperSize === '58mm' ? 32 : 48;
}

// Compile receipt payload for ESC/POS
export function compileEscPosReceipt({ restaurant, order, items, taxInfo, staffName, printerConfig }) {
  items = groupReceiptItems(items);
  const { name: restName = 'DineOS', address = '', phone = '' } = restaurant ?? {};
  const { currency = 'INR' } = restaurant ?? {};
  const headerMsg = restaurant?.receiptConfig?.headerMessage;
  const showCashier = restaurant?.receiptConfig?.showCashier !== false;
  const showTaxBreakdown = restaurant?.receiptConfig?.showTaxBreakdown !== false;
  const lineWidth = getPrinterLineWidth(printerConfig);
  const is58mm = lineWidth === 32;
  
  const ESC = 27;
  const GS = 29;
  const LF = 10;
  
  const INIT = [ESC, 64];
  const ALIGN_CENTER = [ESC, 97, 1];
  const ALIGN_LEFT = [ESC, 97, 0];
  const BOLD_ON = [ESC, 69, 1];
  const BOLD_OFF = [ESC, 69, 0];
  const DOUBLE_SIZE = [GS, 33, 17];
  const DOUBLE_HEIGHT = [GS, 33, 1];
  const NORMAL_SIZE = [GS, 33, 0];
  const CUT = [GS, 86, 65, 0];
  const DRAWER_KICK = [ESC, 112, 0, 25, 250];
  const BUZZER_BELL = [7];

  let buffer = [];
  
  const writeBytes = (bytes) => {
    buffer.push(...bytes);
  };
  
  const writeTextLine = (text) => {
    writeBytes(unicodeToEscPosBytes(text));
    writeBytes([LF]);
  };
  const wrapWords = wrapEscPosWords;

  const divider = '-'.repeat(lineWidth);
  const doubleDivider = '='.repeat(lineWidth);
  
  writeBytes(INIT);
  // Slightly looser line spacing (~1.33x) so thermal text is easy to read
  writeBytes([ESC, 51, 40]);
  
  if (printerConfig?.soundAlerts) {
    writeBytes(BUZZER_BELL);
  }
  
  const hasCashSettlement = order?.paymentMethod === 'cash'
    || (order?.paymentMethod === 'split'
      && Array.isArray(order?.splitPayments)
      && order.splitPayments.some(p => String(p?.method || '').toLowerCase() === 'cash' && Number(p?.amount) > 0));
  if (printerConfig?.drawerKick && !order?.isReprint && hasCashSettlement) {
    writeBytes(DRAWER_KICK);
  }
  
  // Restaurant Thermal Logo (ESC/POS Raster Bit Image)
  const escPosLogoBase64 = restaurant?.receiptConfig?.escPosLogo;
  if (escPosLogoBase64) {
    try {
      const binStr = atob(escPosLogoBase64);
      const logoBytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) {
        logoBytes[i] = binStr.charCodeAt(i);
      }
      writeBytes(ALIGN_CENTER);
      writeBytes(logoBytes);
      writeBytes([LF]);
    } catch (e) {
      console.warn('[ESC/POS Logo Parse Warning]', e);
    }
  }

  // Header — Prominent 2x Restaurant Name
  writeBytes(ALIGN_CENTER);
  if (order?.isSandbox || useSandboxStore.getState().enabled) {
    writeBytes(BOLD_ON);
    writeTextLine('*** SANDBOX (TEST BILL) ***');
    writeBytes(BOLD_OFF);
  }
  writeBytes(BOLD_ON);
  writeBytes(DOUBLE_SIZE);
  writeTextLine(String(restName || 'DineOS').toUpperCase());
  writeBytes(NORMAL_SIZE);
  writeBytes(BOLD_OFF);
  
  if (address) {
    wrapWords(address, lineWidth).forEach(writeTextLine);
  }
  if (phone) writeTextLine(`Tel: ${phone}`);
  if (restaurant?.gstin) writeTextLine(`GSTIN: ${restaurant.gstin}`);
  if (restaurant?.fssai) writeTextLine(`FSSAI Lic: ${restaurant.fssai}`);
  if (headerMsg) {
    wrapWords(headerMsg, lineWidth).forEach(writeTextLine);
  }
  
  writeTextLine(doubleDivider);
  
  const orderTypeLabel = resolveOrderTypeLabel(order, restaurant, { variant: 'escpos' });

  writeBytes(ALIGN_CENTER);
  writeBytes(BOLD_ON);
  writeTextLine(orderTypeLabel);
  writeBytes(BOLD_OFF);

  writeBytes(ALIGN_LEFT);
  const billNo = order.id ? `#${order.id.slice(-8).toUpperCase()}` : '';
  const dateStr = formatPrintableDate(order.paidAt || order.createdAt, {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  writeTextLine(billNo ? `Bill: ${billNo}   ${dateStr}` : `Date: ${dateStr}`);
  if (order.isOffline) {
    writeBytes(BOLD_ON);
    writeTextLine('*** OFFLINE BUFFERED RECEIPT ***');
    writeBytes(BOLD_OFF);
  }
  
  if (order.customerName) writeTextLine(`Customer: ${order.customerName}`);
  if (order.customerPhone) writeTextLine(`Phone: ${order.customerPhone}`);
  if (order.customerGstin || order.customer?.gstin) {
    writeTextLine(`Buyer GSTIN: ${order.customerGstin || order.customer?.gstin}`);
  }
  if (order.deliveryAddress || order.customer?.address) {
    wrapWords(`Address: ${order.deliveryAddress || order.customer?.address}`, lineWidth).forEach(writeTextLine);
  }
  if (order.assignedRiderName) writeTextLine(`Rider: ${order.assignedRiderName}`);
  if (showCashier && staffName) writeTextLine(`Cashier: ${staffName}`);
  
  writeTextLine(divider);
  
  // Table Header — flush-right Amt
  const nameCol = is58mm ? 16 : 28;
  const qtyCol = is58mm ? 5 : 6;
  const amtCol = lineWidth - nameCol - qtyCol;
  writeBytes(BOLD_ON);
  writeTextLine(`${'ITEM'.padEnd(nameCol)}${'QTY'.padStart(qtyCol)}${'AMT'.padStart(amtCol)}`);
  writeBytes(BOLD_OFF);
  writeTextLine(divider);
  
  // Items with separate base price & addon lines when priced modifiers exist
  writeBytes([ESC, 51, 44]);
  let totalItemQty = 0;
  items.forEach((i, idx) => {
    const { qtyNum, baseLineAmount, addons, displayName } = splitItemModifiersForBill(i);
    const safeDisplayName = toEscPosSafeText(displayName);
    totalItemQty += qtyNum;
    const itemLeft = safeDisplayName.slice(0, nameCol).padEnd(nameCol, ' ');
    const qtyMid = String(qtyNum).padStart(qtyCol, ' ');
    const amtRight = baseLineAmount.toFixed(2).padStart(amtCol, ' ');
    writeBytes(BOLD_ON);
    writeTextLine(`${itemLeft}${qtyMid}${amtRight}`);

    if (safeDisplayName.length > nameCol) {
      const restNamePart = safeDisplayName.slice(nameCol).trim();
      if (restNamePart) {
        wrapWords(restNamePart, lineWidth - 2, '  ').forEach(writeTextLine);
      }
    }
    writeBytes(BOLD_OFF);

    const freeMods = addons.filter(a => a.lineAmount <= 0).map(a => a.name);
    const parcelTag = i.mergedFromLabel || (order?.type === 'dine-in' && i.isTakeaway ? 'Parcel' : '');
    if (parcelTag) {
      writeTextLine(`  [${parcelTag}]`);
    }
    const pricedAddons = addons.filter(a => a.lineAmount > 0);
    pricedAddons.forEach(a => {
      const safeMod = toEscPosSafeText(`  + ${a.name}`);
      const modLeft = safeMod.slice(0, nameCol + qtyCol - 1).padEnd(nameCol + qtyCol, ' ');
      const modAmtRight = a.lineAmount.toFixed(2).padStart(amtCol, ' ');
      writeTextLine(`${modLeft}${modAmtRight}`);
    });
    if (freeMods.length > 0) {
      wrapWords(`+ ${freeMods.join(', ')}`, lineWidth, '  ').forEach(writeTextLine);
    }

    if (idx < items.length - 1) {
      writeBytes([ESC, 74, 16]);
    }
  });

  writeBytes([ESC, 51, 38]);
  writeTextLine(divider);
  
  // Totals breakdown
  const formatTotalLine = (label, valueStr) => {
    const maxLabelLen = Math.max(4, lineWidth - valueStr.length - 1);
    const safeLabel = label.length > maxLabelLen ? `${label.slice(0, maxLabelLen - 1)}:` : label;
    const space = lineWidth - safeLabel.length - valueStr.length;
    return safeLabel + ' '.repeat(Math.max(1, space)) + valueStr;
  };

  const promoAmt = Number(order.appliedOffer?.discountAmount || order.promoDiscount) || 0;
  const manualDiscAmt = Math.max(0, (Number(order.discountAmount) || 0) - promoAmt);
  const pointsDiscAmt = Number(order.pointsDiscount) || 0;
  const serviceChargeAmt = Number(order.serviceChargeAmount ?? order.serviceCharge) || 0;
  const packagingAmt = Number(order.packagingAmount) || 0;
  const roundOffAmt = Number(order.roundOffAmount) || 0;
  const tipAmt = Number(order.tipAmount) || 0;
  const giftCardAmt = Number(order.giftCardDeduction) || 0;
  const hasAdjustments = promoAmt > 0 || manualDiscAmt > 0 || pointsDiscAmt > 0 || (showTaxBreakdown && (taxInfo?.lines?.length > 0)) || serviceChargeAmt > 0 || packagingAmt > 0 || Math.abs(roundOffAmt) > 0 || tipAmt > 0 || giftCardAmt > 0;

  if (hasAdjustments) {
    const escPosSubtotal = getEffectiveOrderSubtotal(order, items);
    writeTextLine(formatTotalLine('Subtotal:', escPosSubtotal.toFixed(2)));
  }

  if (promoAmt > 0) {
    const offerLabel = `Offer (${(order.appliedOffer?.name || 'Promo').slice(0, 16)}):`;
    writeTextLine(formatTotalLine(offerLabel, `-${promoAmt.toFixed(2)}`));
  }
  if (manualDiscAmt > 0) {
    const discLabel = `Discount${order.discountType === 'percent' ? `(${order.discount}%)` : ''}:`;
    writeTextLine(formatTotalLine(discLabel, `-${manualDiscAmt.toFixed(2)}`));
  }
  if (pointsDiscAmt > 0) {
    writeTextLine(formatTotalLine('Loyalty Points:', `-${pointsDiscAmt.toFixed(2)}`));
  }
  
  if (showTaxBreakdown) {
    (taxInfo?.lines ?? []).forEach(l => {
      writeTextLine(formatTotalLine(`${l.label}:`, (Number(l.amount) || 0).toFixed(2)));
    });
  }

  if (serviceChargeAmt > 0) {
    writeTextLine(formatTotalLine('Service Charge:', serviceChargeAmt.toFixed(2)));
  }

  if (packagingAmt > 0) {
    writeTextLine(formatTotalLine('Packaging Charge:', packagingAmt.toFixed(2)));
  }

  if (tipAmt > 0) {
    writeTextLine(formatTotalLine('Tip / Gratuity:', tipAmt.toFixed(2)));
  }

  if (giftCardAmt > 0) {
    const gcCode = order.giftCardCode ? ` (${order.giftCardCode})` : '';
    writeTextLine(formatTotalLine(`Gift Card${gcCode}:`, `-${giftCardAmt.toFixed(2)}`));
  }

  if (Math.abs(roundOffAmt) > 0) {
    const sign = roundOffAmt > 0 ? '+' : '-';
    writeTextLine(formatTotalLine('Round Off:', `${sign}${Math.abs(roundOffAmt).toFixed(2)}`));
  }
  
  writeBytes(BOLD_ON);
  writeBytes(DOUBLE_HEIGHT);
  writeTextLine(formatTotalLine(`TOTAL (${currency}):`, (Number(order.total) || 0).toFixed(2)));
  writeBytes(NORMAL_SIZE);
  writeBytes(BOLD_OFF);

  const escPosTotalSavings = (Number(order.discountAmount) || 0) + pointsDiscAmt;
  if (escPosTotalSavings > 0) {
    writeTextLine(divider);
    writeBytes(BOLD_ON);
    writeBytes(ALIGN_CENTER);
    writeTextLine(`YOU SAVED ${currency} ${escPosTotalSavings.toFixed(2)} TODAY!`);
    writeBytes(BOLD_OFF);
    writeBytes(ALIGN_LEFT);
  }
  
  writeTextLine(doubleDivider);
  writeBytes(ALIGN_CENTER);
  const payMethodRaw = String(order.paymentMethod || '').trim();
  const payMethodUpper = (payMethodRaw || 'unpaid').toUpperCase();
  const isComplimentary = Boolean(order.isComplimentary || payMethodRaw.toLowerCase() === 'complimentary');
  const isUnpaid = !isComplimentary && (!payMethodRaw || payMethodRaw.toLowerCase().includes('unpaid'));
  const payBadge = isComplimentary ? 'COMPLIMENTARY' : (isUnpaid ? 'PRE-BILL | PAYMENT PENDING' : `PAID VIA ${payMethodUpper}`);
  writeBytes(BOLD_ON);
  writeTextLine(payBadge);
  writeBytes(BOLD_OFF);
  if (!isUnpaid && order.paymentMethod === 'split' && Array.isArray(order.splitPayments) && order.splitPayments.length > 0) {
    const splitSummary = order.splitPayments
      .map(p => `${String(p.method || 'cash').toUpperCase()}: ${(Number(p.amount) || 0).toFixed(2)}`)
      .join(' | ');
    wrapWords(splitSummary, lineWidth).forEach(writeTextLine);
  }
  if (order.upiRef) writeTextLine(`UPI Ref: ${order.upiRef}`);
  if (order.rrn) writeTextLine(`RRN: ${order.rrn}`);
  if (order.authCode) writeTextLine(`Auth Code: ${order.authCode}`);
  writeTextLine(`Items: ${items.length}  |  Total Qty: ${totalItemQty}`);
  const escPosFooter = order.type === 'dine-in' ? 'Thank you for dining with us!' : 'Thank you for your order!';
  writeTextLine(restaurant?.receiptConfig?.footerMessage || escPosFooter);
  
  writeBytes([LF, LF]);
  writeBytes(CUT);
  
  return new Uint8Array(buffer);
}

// Compile kitchen station ticket for ESC/POS
function compileEscPosKitchenTicket({ restaurant, order, items, staffName, printerConfig }) {
  const lineWidth = getPrinterLineWidth(printerConfig);
  const is58mm = lineWidth === 32;
  const ticketTitle = printerConfig?.ticketTitle || 'KITCHEN TICKET';

  const ESC = 27;
  const GS = 29;
  const LF = 10;
  
  const INIT = [ESC, 64];
  const ALIGN_CENTER = [ESC, 97, 1];
  const ALIGN_LEFT = [ESC, 97, 0];
  const BOLD_ON = [ESC, 69, 1];
  const BOLD_OFF = [ESC, 69, 0];
  const CUT = [GS, 86, 65, 0];
  const BUZZER_BELL = [7];
  const DOUBLE_SIZE = [GS, 33, 17]; // Double height and double width
  const NORMAL_SIZE = [GS, 33, 0];

  let buffer = [];
  
  const writeBytes = (bytes) => {
    buffer.push(...bytes);
  };
  
  const writeTextLine = (text) => {
    writeBytes(unicodeToEscPosBytes(text));
    writeBytes([LF]);
  };

  const divider = '-'.repeat(lineWidth);
  
  writeBytes(INIT);
  // Slightly looser line spacing (~1.33x) so thermal text is easy to read
  writeBytes([ESC, 51, 40]);
  
  if (printerConfig?.soundAlerts) {
    writeBytes(BUZZER_BELL);
  }
  
  writeBytes(ALIGN_CENTER);
  if (order?.isSandbox || useSandboxStore.getState().enabled) {
    writeBytes(BOLD_ON);
    writeTextLine('*** SANDBOX KOT ***');
    writeBytes(BOLD_OFF);
  }
  writeBytes(DOUBLE_SIZE);
  writeBytes(BOLD_ON);
  writeTextLine(ticketTitle);
  writeBytes(NORMAL_SIZE);
  writeBytes(BOLD_OFF);
  
  writeTextLine(divider);
  writeBytes(ALIGN_LEFT);
  writeTextLine(`Station: ${printerConfig?.name || 'Kitchen'}`);
  writeTextLine(`Date: ${new Date().toLocaleString()}`);
  
  const orderTypeLabel = resolveOrderTypeLabel(order, restaurant, { variant: 'kot' });
  
  writeBytes(BOLD_ON);
  writeTextLine(orderTypeLabel);
  writeBytes(BOLD_OFF);
  
  if (order.customerName) writeTextLine(`Customer: ${order.customerName}`);
  if (order.customerPhone) writeTextLine(`Phone: ${order.customerPhone}`);
  if (order.customerGstin || order.customer?.gstin) {
    writeTextLine(`Buyer GSTIN: ${order.customerGstin || order.customer?.gstin}`);
  }
  if (order.deliveryAddress || order.customer?.address) {
    wrapEscPosWords(`Address: ${order.deliveryAddress || order.customer?.address}`, lineWidth).forEach(writeTextLine);
  }
  if (order.assignedRiderName) writeTextLine(`Rider: ${order.assignedRiderName}`);
  if (staffName) writeTextLine(`Staff: ${staffName}`);
  
  writeTextLine(divider);
  
  writeBytes(BOLD_ON);
  if (is58mm) {
    // 32 chars: Item(26) + Qty(6) = 32
    writeTextLine('Item                      Qty   ');
  } else {
    // 48 chars: Item(40) + Qty(8) = 48
    writeTextLine('Item                                    Qty     ');
  }
  writeBytes(BOLD_OFF);
  
  // Items — columns: 58mm: 26+6=32, 80mm: 40+8=48
  items.forEach(i => {
    const seatSuffix = (i.seatNumber && Number(i.seatNumber) > 0) ? ` [S${i.seatNumber}]` : '';
    const rawName = toEscPosSafeText(`${i.name}${seatSuffix}`);
    if (is58mm) {
      const itemLeft = rawName.slice(0, 26).padEnd(26, ' ');
      const qtyRight = String(i.qty).padStart(6, ' ');
      writeTextLine(`${itemLeft}${qtyRight}`);
      if (rawName.length > 26) {
        wrapEscPosWords(rawName.slice(26), lineWidth - 2, '  ').forEach(writeTextLine);
      }
    } else {
      const itemLeft = rawName.slice(0, 40).padEnd(40, ' ');
      const qtyRight = String(i.qty).padStart(8, ' ');
      writeTextLine(`${itemLeft}${qtyRight}`);
      if (rawName.length > 40) {
        wrapEscPosWords(rawName.slice(40), lineWidth - 2, '  ').forEach(writeTextLine);
      }
    }
    if (i.prepState === 'hold') {
      writeBytes(BOLD_ON);
      writeTextLine('  *** HOLD - DO NOT PREP ***'.slice(0, lineWidth));
      writeBytes(BOLD_OFF);
    }
    if (i.isTakeaway) {
      writeBytes(BOLD_ON);
      writeTextLine('  *** PACK / TAKEAWAY ***'.slice(0, lineWidth));
      writeBytes(BOLD_OFF);
    }
    if (i.allergies && i.allergies.length > 0) {
      writeBytes(BOLD_ON);
      const allergyLabel = `  ! ALLERGY: ${i.allergies.map(a => String(a ?? '').replace(/_/g, ' ').toUpperCase()).filter(Boolean).join(', ')}`;
      wrapEscPosWords(allergyLabel, lineWidth, '  ').forEach(writeTextLine);
      writeBytes(BOLD_OFF);
    }
    if (i.itemNote || i.notes) {
      wrapEscPosWords(`  Note: ${i.itemNote || i.notes}`, lineWidth, '  ').forEach(writeTextLine);
    }
    // Variant axis modifiers — print on bold dedicated wrapped lines
    const rawMods = (i.selectedModifiers?.length ? i.selectedModifiers : (i.modifiers || [])).filter(Boolean);
    const variantMods = rawMods.filter(m => m.isVariantAxis);
    const regularMods = rawMods.filter(m => !m.isVariantAxis);
    if (variantMods.length > 0) {
      writeBytes(BOLD_ON);
      variantMods.forEach(m => {
        const grp = m.modifierGroupName ? `${String(m.modifierGroupName).toUpperCase()}: ` : '';
        const label = `  *** ${grp}${String(m.name || '').toUpperCase()}`;
        wrapEscPosWords(label, lineWidth, '  ').forEach(writeTextLine);
      });
      writeBytes(BOLD_OFF);
    }
    if (regularMods.length > 0) {
      const modsText = regularMods.map(m => m.modifierGroupName ? `${m.modifierGroupName}: ${m.name}` : `+ ${m.name}`).join(', ');
      wrapEscPosWords(modsText, lineWidth, '  ').forEach(writeTextLine);
    }
  });
  
  writeTextLine(divider);
  if (order.note) {
    wrapEscPosWords(`Note: ${order.note}`, lineWidth).forEach(writeTextLine);
    writeTextLine(divider);
  }
  writeTextLine(`Order ID: ${order.id?.slice(-8) ?? ''}`);
  
  writeBytes([LF, LF]);
  writeBytes(CUT);
  
  return new Uint8Array(buffer);
}

const PRINTER_HARDWARE_STORAGE_KEY = 'dineos_printer_hardware_v1';

// Per-printer RAM caches keyed by printerId (or '__default__') so multi-printer setups never overwrite each other
const bleCacheMap = new Map();
const serialCacheMap = new Map();

function getPrinterCacheKey(printerConfig) {
  return printerConfig?.id || '__default__';
}

function loadSavedPrinterHardwareMap() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PRINTER_HARDWARE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePrinterHardwareInfo(printerConfig, patch) {
  if (typeof localStorage === 'undefined') return;
  try {
    const key = getPrinterCacheKey(printerConfig);
    const all = loadSavedPrinterHardwareMap();
    all[key] = { ...(all[key] || {}), ...patch, updatedAt: Date.now() };
    localStorage.setItem(PRINTER_HARDWARE_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage quota errors
  }
}

export function getSavedPrinterHardwareInfo(printerConfig) {
  const key = getPrinterCacheKey(printerConfig);
  const all = loadSavedPrinterHardwareMap();
  return all[key] || null;
}

function notifyPrinterReconnectNeeded({ mode, printerConfig, buffer }) {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('kiwi:printer-reconnect-needed', {
      detail: { mode, printerConfig, buffer }
    }));
  } catch {
    // ignore
  }
}

function emitPrinterStatusChanged(printerConfig = null) {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('kiwi:printer-status-changed', {
      detail: { printerId: getPrinterCacheKey(printerConfig) }
    }));
  } catch {
    // ignore
  }
}

/**
 * Returns connection status for a printer on this device:
 * 'connected' | 'saved' | 'disconnected' | 'browser' | 'network'
 */
export function getHardwarePrinterStatus(printerConfig) {
  if (!printerConfig) return 'disconnected';
  if (printerConfig.mode === 'browser') return 'browser';
  if (printerConfig.mode === 'network') return printerConfig.ipAddress ? 'network' : 'disconnected';
  const key = getPrinterCacheKey(printerConfig);
  if (printerConfig.mode === 'bluetooth') {
    const entry = bleCacheMap.get(key);
    if (entry?.device?.gatt?.connected && entry?.characteristic) return 'connected';
    return getSavedPrinterHardwareInfo(printerConfig) ? 'saved' : 'disconnected';
  }
  if (printerConfig.mode === 'serial') {
    const entry = serialCacheMap.get(key);
    if (entry?.port?.writable) return 'connected';
    return getSavedPrinterHardwareInfo(printerConfig) ? 'saved' : 'disconnected';
  }
  return 'disconnected';
}

// Standard thermal printer service UUIDs (Chinese POS, ESC/POS, Star, Epson, Rongta, MPT, Sunmi, ISSC)
const BLE_PRINTER_SERVICE_UUIDS = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard ESC/POS
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HMSoft / Common 58mm/80mm BLE
  '0000ffe5-0000-1000-8000-00805f9b34fb',
  '0000fff0-0000-1000-8000-00805f9b34fb', // Common POS-58 / Rongta / Chinese mini printers
  '0000ff00-0000-1000-8000-00805f9b34fb',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC transparent UART
  '49535343-1e4d-4bd9-ba61-23c647249616', // ISSC SPP
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '0000fee7-0000-1000-8000-00805f9b34fb', // WeChat / Tencent BLE POS
  '0000af30-0000-1000-8000-00805f9b34fb',
  '0000ae30-0000-1000-8000-00805f9b34fb',
  '0000ae00-0000-1000-8000-00805f9b34fb',
  'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', // Star Micronics BLE
  '0000180a-0000-1000-8000-00805f9b34fb'  // Device Info
];

function pickPreferredBleCharacteristic(chars = []) {
  // Prefer writeWithoutResponse (standard ESC/POS bulk TX data channel) before write-with-response
  return (
    chars.find(c => c?.properties?.writeWithoutResponse) ||
    chars.find(c => c?.properties?.write) ||
    null
  );
}

async function findWritableBleCharacteristic(server) {
  for (const serviceUuid of BLE_PRINTER_SERVICE_UUIDS) {
    try {
      const service = await server.getPrimaryService(serviceUuid);
      const chars = await service.getCharacteristics();
      const picked = pickPreferredBleCharacteristic(chars);
      if (picked) return picked;
    } catch {
      // Continue scanning declared printer services
    }
  }
  try {
    const services = await server.getPrimaryServices();
    for (const s of services) {
      try {
        const chars = await s.getCharacteristics();
        const picked = pickPreferredBleCharacteristic(chars);
        if (picked) return picked;
      } catch {
        // Ignore individual service scan error
      }
    }
  } catch (scanErr) {
    console.warn('[BLE Scan Fallback Error]', scanErr);
  }
  return null;
}

async function connectBleDeviceAndCache(device, printerConfig) {
  const key = getPrinterCacheKey(printerConfig);
  if (!device.__dineosDisconnectBound) {
    device.__dineosDisconnectBound = true;
    device.addEventListener('gattserverdisconnected', () => {
      console.warn('[Web Bluetooth] Printer disconnected:', device.name);
      const entry = bleCacheMap.get(key);
      if (entry && entry.device === device) {
        bleCacheMap.set(key, { device, characteristic: null });
        emitPrinterStatusChanged(printerConfig);
      }
    });
  }
  let server;
  if (device.gatt.connected) {
    server = device.gatt;
  } else {
    let connectTimer = null;
    try {
      server = await Promise.race([
        device.gatt.connect(),
        new Promise((_, reject) => {
          connectTimer = setTimeout(() => reject(new Error('Bluetooth connect timed out')), 6000);
        })
      ]);
    } finally {
      if (connectTimer) clearTimeout(connectTimer);
    }
  }
  const writeChar = await findWritableBleCharacteristic(server);
  if (!writeChar) {
    throw new Error('Connected to Bluetooth device, but could not find a writable printer characteristic.');
  }
  bleCacheMap.set(key, { device, characteristic: writeChar });
  savePrinterHardwareInfo(printerConfig, {
    mode: 'bluetooth',
    deviceId: device.id || null,
    deviceName: device.name || null
  });
  emitPrinterStatusChanged(printerConfig);
  return { device, characteristic: writeChar };
}

async function _tryConnectBleSilently(device, printerConfig) {
  try {
    return await connectBleDeviceAndCache(device, printerConfig);
  } catch (firstErr) {
    if (typeof device.watchAdvertisements === 'function') {
      try {
        // Chrome often needs a fresh BLE advertisement packet after reload before gatt.connect() succeeds
        await new Promise((resolve, reject) => {
          const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = setTimeout(() => {
            try { controller?.abort(); } catch {}
            reject(firstErr);
          }, 4000);
          const onAdv = () => {
            clearTimeout(timer);
            try { controller?.abort(); } catch {}
            resolve();
          };
          device.addEventListener('advertisementreceived', onAdv, { once: true });
          Promise.resolve(
            device.watchAdvertisements(controller ? { signal: controller.signal } : undefined)
          ).catch((advErr) => {
            clearTimeout(timer);
            reject(advErr || firstErr);
          });
        });
        return await connectBleDeviceAndCache(device, printerConfig);
      } catch (advWaitErr) {
        // Fall through to brief backoff retry in case the printer only needed ~500ms to release prior GATT session
        firstErr = advWaitErr || firstErr;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
    return await connectBleDeviceAndCache(device, printerConfig);
  }
}

// Gracefully release active BLE GATT links before reload/SW update so the printer restarts advertising immediately
if (typeof window !== 'undefined' && !window.__dineosBleUnloadBound) {
  window.__dineosBleUnloadBound = true;
  window.addEventListener('pagehide', () => {
    bleCacheMap.forEach((entry) => {
      try {
        if (entry?.device?.gatt?.connected) {
          entry.device.gatt.disconnect();
        }
      } catch {}
    });
  });
}

// Universal Web Bluetooth Thermal ESC/POS Driver
export async function pairBluetoothPrinter(printerConfig = null, { quietOnGestureBlock = false, trySilentFirst = false } = {}) {
  if (!navigator.bluetooth) {
    toast.error('Web Bluetooth is not supported on this browser. Please use Chrome or Edge.');
    return null;
  }

  if (trySilentFirst) {
    const knownDevice = await _resolveAuthorizedBleDevice(printerConfig);
    if (knownDevice) {
      try {
        toast.loading(`Reconnecting ${knownDevice.name || printerConfig?.name || 'Bluetooth Printer'}...`, { id: 'ble-pair' });
        await _tryConnectBleSilently(knownDevice, printerConfig);
        toast.success(`Connected to ${knownDevice.name || 'Bluetooth Thermal Printer'}!`, { id: 'ble-pair' });
        return knownDevice;
      } catch {
        // Fall back to interactive Chrome picker below
      }
    }
  }

  try {
    toast.loading('Searching for Bluetooth Thermal Printers...', { id: 'ble-pair' });

    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BLE_PRINTER_SERVICE_UUIDS
    });

    await connectBleDeviceAndCache(device, printerConfig);
    toast.success(`Connected to ${device.name || 'Bluetooth Thermal Printer'}!`, { id: 'ble-pair' });
    return device;
  } catch (err) {
    console.error('[Web Bluetooth Pair Error]', err);
    if (quietOnGestureBlock && (err?.name === 'SecurityError' || err?.name === 'NotAllowedError')) {
      toast.dismiss('ble-pair');
    } else if (err.name !== 'NotFoundError') {
      toast.error(err.message || 'Failed to pair Bluetooth printer', { id: 'ble-pair' });
    } else {
      toast.dismiss('ble-pair');
    }
    return null;
  }
}

export async function pairSerialPrinter(printerConfig = null) {
  if (typeof navigator === 'undefined' || !navigator.serial) {
    toast.error('Web Serial is not supported on this browser. Please use Chrome or Edge.');
    return null;
  }
  try {
    const port = await navigator.serial.requestPort();
    const baudRate = Number(printerConfig?.baudRate) || getSavedPrinterHardwareInfo(printerConfig)?.baudRate || 9600;
    if (!port.writable) {
      try {
        await port.open({ baudRate });
      } catch (openErr) {
        if (openErr?.name !== 'InvalidStateError') throw openErr;
      }
    }
    const info = typeof port.getInfo === 'function' ? (port.getInfo() || {}) : {};
    const key = getPrinterCacheKey(printerConfig);
    serialCacheMap.set(key, { port });
    savePrinterHardwareInfo(printerConfig, {
      mode: 'serial',
      usbVendorId: info.usbVendorId ?? null,
      usbProductId: info.usbProductId ?? null,
      baudRate
    });
    if (!port.__dineosDisconnectBound && typeof port.addEventListener === 'function') {
      port.__dineosDisconnectBound = true;
      port.addEventListener('disconnect', () => {
        const entry = serialCacheMap.get(key);
        if (entry && entry.port === port) {
          serialCacheMap.delete(key);
          emitPrinterStatusChanged(printerConfig);
        }
      });
    }
    emitPrinterStatusChanged(printerConfig);
    toast.success(`Connected to ${printerConfig?.name || 'USB Serial Printer'}!`);
    return port;
  } catch (err) {
    if (err?.name !== 'NotFoundError') {
      toast.error(err?.message || 'Failed to connect USB Serial printer');
    }
    return null;
  }
}

let _blePrintChain = Promise.resolve();
let _serialPrintChain = Promise.resolve();

function sendToBluetoothPrinter(buffer, printerConfig = null) {
  const job = _blePrintChain.then(() => _sendToBluetoothPrinterImpl(buffer, printerConfig));
  _blePrintChain = job.catch(() => {});
  return job;
}

async function _resolveAuthorizedBleDevice(printerConfig) {
  if (!navigator.bluetooth || typeof navigator.bluetooth.getDevices !== 'function') return null;
  try {
    const devices = await navigator.bluetooth.getDevices();
    if (!Array.isArray(devices) || devices.length === 0) return null;
    const saved = getSavedPrinterHardwareInfo(printerConfig);
    if (saved?.deviceId) {
      const byId = devices.find(d => d.id === saved.deviceId);
      if (byId) return byId;
    }
    const nameTarget = saved?.deviceName || printerConfig?.name;
    if (nameTarget) {
      const byName = devices.find(d => d.name && d.name === nameTarget);
      if (byName) return byName;
    }
    return devices.length === 1 ? devices[0] : null;
  } catch {
    return null;
  }
}

async function _writeBleBufferChunks(writeChar, buffer) {
  // Packet chunking: default BLE ATT MTU is 23 (20-byte payload).
  // Sending in 20-byte chunks with 15ms throttle guarantees zero dropped packets on budget 58mm/80mm printers
  const CHUNK_SIZE = 20;
  let preferWriteWithResponse = !writeChar.properties.writeWithoutResponse;
  for (let i = 0; i < buffer.length; i += CHUNK_SIZE) {
    const chunk = buffer.slice(i, i + CHUNK_SIZE);
    if (!preferWriteWithResponse && writeChar.properties.writeWithoutResponse) {
      try {
        await writeChar.writeValueWithoutResponse(chunk);
      } catch (writeErr) {
        if (writeChar.properties.write) {
          preferWriteWithResponse = true;
          await writeChar.writeValue(chunk);
        } else {
          throw writeErr;
        }
      }
    } else {
      await writeChar.writeValue(chunk);
    }
    await new Promise(r => setTimeout(r, 15));
  }
}

async function _sendToBluetoothPrinterImpl(buffer, printerConfig = null, allowInteractivePair = true) {
  const key = getPrinterCacheKey(printerConfig);
  try {
    let entry = bleCacheMap.get(key);
    let device = entry?.device || null;
    let writeChar = entry?.characteristic || null;

    if (!device || !device.gatt?.connected || !writeChar) {
      // 1. Try silent reconnect on RAM-cached device OR persisted authorized BLE devices (survives updates/reloads!)
      if (!device) {
        device = await _resolveAuthorizedBleDevice(printerConfig);
      }
      if (device) {
        try {
          const connected = await _tryConnectBleSilently(device, printerConfig);
          device = connected.device;
          writeChar = connected.characteristic;
        } catch (silentErr) {
          console.warn('[BLE Silent Reconnect Failed]', silentErr);
          device = null;
          writeChar = null;
          bleCacheMap.delete(key);
        }
      }

      // 2. Interactive pair fallback only when needed; if blocked outside gesture (e.g. post-checkout setTimeout), prompt 1-tap Reconnect
      if ((!device || !writeChar) && allowInteractivePair) {
        try {
          const paired = await pairBluetoothPrinter(printerConfig, { quietOnGestureBlock: true });
          entry = bleCacheMap.get(key);
          device = paired || entry?.device || null;
          writeChar = entry?.characteristic || null;
        } catch {
          writeChar = null;
        }
        if (!writeChar) {
          notifyPrinterReconnectNeeded({ mode: 'bluetooth', printerConfig, buffer });
          return false;
        }
      }
    }

    if (!writeChar) return false;

    try {
      await _writeBleBufferChunks(writeChar, buffer);
    } catch (writeErr) {
      // Retry once silently if the printer dropped an idle GATT link without firing disconnect first
      const retryDevice = device || (await _resolveAuthorizedBleDevice(printerConfig));
      if (!retryDevice) throw writeErr;
      try {
        if (retryDevice.gatt?.connected) {
          try { retryDevice.gatt.disconnect(); } catch {}
        }
        const reconnected = await _tryConnectBleSilently(retryDevice, printerConfig);
        await _writeBleBufferChunks(reconnected.characteristic, buffer);
      } catch {
        throw writeErr;
      }
    }

    toast.success('Printed via Bluetooth! 🖨️', { id: `ble-printed-${key}` });
    return true;
  } catch (e) {
    console.warn('[ESC/POS Bluetooth Error]', e);
    bleCacheMap.delete(key);
    emitPrinterStatusChanged(printerConfig);
    notifyPrinterReconnectNeeded({ mode: 'bluetooth', printerConfig, buffer });
    return false;
  }
}

function sendToSerialPrinter(buffer, printerConfig = null) {
  const job = _serialPrintChain.then(() => _sendToSerialPrinterImpl(buffer, printerConfig));
  _serialPrintChain = job.catch(() => {});
  return job;
}

async function _resolveAuthorizedSerialPort(printerConfig) {
  if (!navigator.serial || typeof navigator.serial.getPorts !== 'function') return null;
  try {
    const ports = await navigator.serial.getPorts();
    if (!Array.isArray(ports) || ports.length === 0) return null;
    const saved = getSavedPrinterHardwareInfo(printerConfig);
    if (saved?.usbVendorId != null && saved?.usbProductId != null) {
      const matched = ports.find(p => {
        const info = typeof p.getInfo === 'function' ? (p.getInfo() || {}) : {};
        return info.usbVendorId === saved.usbVendorId && info.usbProductId === saved.usbProductId;
      });
      if (matched) return matched;
    }
    return ports.length === 1 ? ports[0] : null;
  } catch {
    return null;
  }
}

async function _sendToSerialPrinterImpl(buffer, printerConfig = null) {
  const key = getPrinterCacheKey(printerConfig);
  let writer = null;
  try {
    if (!navigator.serial) {
      throw new Error('Web Serial is not supported on this browser.');
    }

    let port = serialCacheMap.get(key)?.port || null;
    if (!port) {
      // Silently restore already-permitted USB port after app updates or reloads!
      port = await _resolveAuthorizedSerialPort(printerConfig);
    }

    if (!port) {
      try {
        port = await navigator.serial.requestPort();
      } catch (reqErr) {
        if (reqErr?.name === 'SecurityError' || reqErr?.name === 'NotAllowedError') {
          notifyPrinterReconnectNeeded({ mode: 'serial', printerConfig, buffer });
          return;
        }
        throw reqErr;
      }
    }

    const saved = getSavedPrinterHardwareInfo(printerConfig);
    const baudRate = Number(printerConfig?.baudRate) || saved?.baudRate || 9600;
    if (!port.writable) {
      try {
        await port.open({ baudRate });
      } catch (openErr) {
        if (openErr?.name !== 'InvalidStateError') throw openErr;
      }
    }

    const info = typeof port.getInfo === 'function' ? (port.getInfo() || {}) : {};
    serialCacheMap.set(key, { port });
    savePrinterHardwareInfo(printerConfig, {
      mode: 'serial',
      usbVendorId: info.usbVendorId ?? null,
      usbProductId: info.usbProductId ?? null,
      baudRate
    });

    if (!port.__dineosDisconnectBound && typeof port.addEventListener === 'function') {
      port.__dineosDisconnectBound = true;
      port.addEventListener('disconnect', () => {
        const entry = serialCacheMap.get(key);
        if (entry && entry.port === port) serialCacheMap.delete(key);
      });
    }

    writer = port.writable.getWriter();
    await writer.write(buffer);
    toast.success('Printed via Serial! 🖨️');
  } catch (e) {
    console.warn('[ESC/POS Serial Error]', e.message);
    serialCacheMap.delete(key);
    emitPrinterStatusChanged(printerConfig);
    notifyPrinterReconnectNeeded({ mode: 'serial', printerConfig, buffer });
  } finally {
    try { writer?.releaseLock?.(); } catch {}
  }
}

export async function reconnectAndPrintBuffer({ mode, printerConfig = null, buffer = null }) {
  if (mode === 'bluetooth') {
    const dev = await pairBluetoothPrinter(printerConfig, { trySilentFirst: true });
    if (dev && buffer) {
      await _sendToBluetoothPrinterImpl(buffer, printerConfig, false);
    }
    return Boolean(dev);
  }
  if (mode === 'serial') {
    const port = await pairSerialPrinter(printerConfig);
    if (port && buffer) {
      await _sendToSerialPrinterImpl(buffer, printerConfig);
    }
    return Boolean(port);
  }
  return false;
}

/**
 * Silently pre-connects authorized Bluetooth and USB/Serial printers for this POS terminal on startup/reload.
 * Never opens a browser picker popup unprompted; shows a 1-tap Reconnect banner only if saved hardware cannot silent-connect.
 */
export async function autoConnectCashierPrinters(restaurant) {
  if (!restaurant || typeof navigator === 'undefined') return { connected: [], needsReconnect: [] };
  const printers = restaurant?.peripheralConfig?.printers ?? [];
  if (printers.length === 0) return { connected: [], needsReconnect: [] };

  const terminalPrinterId = getTerminalReceiptPrinterId();
  const receiptPrinters = printers.filter(p => p.type === 'receipt' && (p.mode === 'bluetooth' || p.mode === 'serial'));
  let targetReceiptPrinters = [];
  if (terminalPrinterId === 'none') {
    targetReceiptPrinters = [];
  } else if (terminalPrinterId) {
    const pinned = receiptPrinters.find(p => p.id === terminalPrinterId);
    if (pinned) targetReceiptPrinters = [pinned];
  } else {
    targetReceiptPrinters = receiptPrinters;
  }

  const kitchenMode = restaurant?.kitchenConfig?.mode;
  const kitchenPrinters = (kitchenMode === 'display_only' || kitchenMode === 'disabled')
    ? []
    : printers.filter(p => p.type === 'kitchen' && (p.mode === 'bluetooth' || p.mode === 'serial'));

  const candidates = [...targetReceiptPrinters, ...kitchenPrinters];
  const connected = [];
  const needsReconnect = [];

  await Promise.all(candidates.map(async (printer) => {
    const key = getPrinterCacheKey(printer);
    if (printer.mode === 'serial') {
      if (serialCacheMap.get(key)?.port?.writable) {
        connected.push(printer.id || printer.name);
        return;
      }
      const port = await _resolveAuthorizedSerialPort(printer);
      if (port) {
        try {
          const saved = getSavedPrinterHardwareInfo(printer);
          const baudRate = Number(printer?.baudRate) || saved?.baudRate || 9600;
          if (!port.writable) {
            try { await port.open({ baudRate }); } catch (e) { if (e?.name !== 'InvalidStateError') throw e; }
          }
          serialCacheMap.set(key, { port });
          emitPrinterStatusChanged(printer);
          connected.push(printer.id || printer.name);
          return;
        } catch {}
      }
      if (getSavedPrinterHardwareInfo(printer)) {
        needsReconnect.push(printer);
        notifyPrinterReconnectNeeded({ mode: 'serial', printerConfig: printer, buffer: null });
      }
    } else if (printer.mode === 'bluetooth') {
      const existing = bleCacheMap.get(key);
      if (existing?.device?.gatt?.connected && existing?.characteristic) {
        connected.push(printer.id || printer.name);
        return;
      }
      const device = await _resolveAuthorizedBleDevice(printer);
      if (device) {
        try {
          await _tryConnectBleSilently(device, printer);
          connected.push(printer.id || printer.name);
          return;
        } catch {}
      }
      // Notify only if previously paired on this terminal or explicitly pinned to this cashier terminal
      if (getSavedPrinterHardwareInfo(printer) || (printer.type === 'receipt' && terminalPrinterId === printer.id)) {
        needsReconnect.push(printer);
        notifyPrinterReconnectNeeded({ mode: 'bluetooth', printerConfig: printer, buffer: null });
      }
    }
  }));

  return { connected, needsReconnect };
}

async function sendToNetworkPrinter(ipAddress, buffer) {
  if (!ipAddress) return;
  toast.loading(`Sending to network printer ${ipAddress}...`, { id: `net-print-${ipAddress}` });
  try {
    // 1. Prepare base64 payload for Epson ePOS-Print XML / WebPRNT printers
    let binary = '';
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64Data = btoa(binary);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    const eposXml = `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print"><command>${base64Data}</command></epos-print></s:Body></s:Envelope>`;

    const res = await fetch(`http://${ipAddress}/cgi-bin/epos/service.cgi?devid=local_printer&timeout=5000`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', 'SOAPAction': '""' },
      body: eposXml,
      signal: controller.signal
    }).catch(() => null);

    clearTimeout(timeoutId);

    if (res && res.ok) {
      toast.success('Dispatched to network printer! 🖨️', { id: `net-print-${ipAddress}` });
      return;
    }

    // 2. Direct octet-stream POST fallback (used by local CUPS / raw print bridges)
    const fallbackController = new AbortController();
    const fallbackTimer = setTimeout(() => fallbackController.abort(), 4000);
    const res2 = await fetch(`http://${ipAddress}/print`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buffer,
      signal: fallbackController.signal
    }).catch(() => null);
    clearTimeout(fallbackTimer);

    if (!res2 || !res2.ok) {
      throw new Error(`Printer ${ipAddress} unreachable`);
    }
    toast.success('Dispatched to network printer! 🖨️', { id: `net-print-${ipAddress}` });
  } catch (e) {
    console.warn('[ESC/POS Network Error]', e.message);
    toast.error(`Network print failed (${ipAddress}): ${e.message || 'Unreachable'}`, { id: `net-print-${ipAddress}` });
  }
}

const TERMINAL_RECEIPT_PRINTER_KEY = 'dineos_terminal_receipt_printer_id';
const TERMINAL_BROWSER_FALLBACK_KEY = 'dineos_terminal_browser_fallback';

export function getTerminalReceiptPrinterId() {
  try {
    return localStorage.getItem(TERMINAL_RECEIPT_PRINTER_KEY) || '';
  } catch {
    return '';
  }
}

export function setTerminalReceiptPrinterId(printerId) {
  try {
    if (!printerId) {
      localStorage.removeItem(TERMINAL_RECEIPT_PRINTER_KEY);
    } else {
      localStorage.setItem(TERMINAL_RECEIPT_PRINTER_KEY, printerId);
    }
    emitPrinterStatusChanged();
  } catch {
    // ignore storage errors
  }
}

export function getTerminalBrowserFallback() {
  try {
    return localStorage.getItem(TERMINAL_BROWSER_FALLBACK_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setTerminalBrowserFallback(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(TERMINAL_BROWSER_FALLBACK_KEY, 'true');
    } else {
      localStorage.removeItem(TERMINAL_BROWSER_FALLBACK_KEY);
    }
    emitPrinterStatusChanged();
  } catch {
    // ignore storage errors
  }
}

// Loop through receipt printers (or only this terminal's pinned receipt printer) and execute print
export function printReceipt({ restaurant, order, items, taxInfo, staffName, isManual = false }) {
  const printers = restaurant?.peripheralConfig?.printers ?? [];
  const receiptPrinters = printers.filter(p => p.type === 'receipt');
  const terminalPrinterId = getTerminalReceiptPrinterId();

  if (terminalPrinterId === 'none' && !isManual) {
    return;
  }

  if (terminalPrinterId && terminalPrinterId !== 'none') {
    const pinned = receiptPrinters.find(p => p.id === terminalPrinterId);
    if (pinned) {
      _sendReceiptToPrinter({ restaurant, order, items, taxInfo, staffName, printer: pinned });
      return;
    }
  }

  if (receiptPrinters.length === 0) {
    // If not a manual on-demand button click and autoPrintReceipt is explicitly false, do not popup browser
    if (!isManual && restaurant?.receiptConfig?.autoPrintReceipt === false) {
      return;
    }
    const defaultPaper = restaurant?.receiptConfig?.paperSize || '80mm';
    if (defaultPaper === 'a4') {
      printInvoiceA4({ restaurant, order, items, taxInfo, staffName });
    } else {
      printReceiptBrowser({ restaurant, order, items, taxInfo, staffName, paperSize: defaultPaper });
    }
    return;
  }

  receiptPrinters.forEach(printer => {
    _sendReceiptToPrinter({ restaurant, order, items, taxInfo, staffName, printer });
  });
}

// Internal: send receipt to a single specific printer (used by both printReceipt and test-print)
function _sendReceiptToPrinter({ restaurant, order, items, taxInfo, staffName, printer }) {
  const paperSize = printer.paperSize || '80mm';
  if (paperSize === 'a4') {
    printInvoiceA4({ restaurant, order, items, taxInfo, staffName });
    return Promise.resolve(true);
  }

  if (printer.mode === 'browser' || getTerminalBrowserFallback()) {
    printReceiptBrowser({ restaurant, order, items, taxInfo, staffName, paperSize });
    return Promise.resolve(true);
  } else {
    const buffer = compileEscPosReceipt({ restaurant, order, items, taxInfo, staffName, printerConfig: printer });
    if (printer.mode === 'bluetooth') {
      return sendToBluetoothPrinter(buffer, printer);
    } else if (printer.mode === 'serial') {
      return sendToSerialPrinter(buffer, printer);
    } else if (printer.mode === 'network') {
      return sendToNetworkPrinter(printer.ipAddress, buffer);
    }
  }
  return Promise.resolve(false);
}

// Send a test receipt to exactly one specific printer by its config object
export function printReceiptSingle({ restaurant, order, items, taxInfo, staffName, printer }) {
  if (!printer) {
    const defaultPaper = restaurant?.receiptConfig?.paperSize || '80mm';
    if (defaultPaper === 'a4') {
      printInvoiceA4({ restaurant, order, items, taxInfo, staffName });
    } else {
      printReceiptBrowser({ restaurant, order, items, taxInfo, staffName, paperSize: defaultPaper });
    }
    return Promise.resolve(true);
  }
  return _sendReceiptToPrinter({ restaurant, order, items, taxInfo, staffName, printer });
}

// Loop through all kitchen printers, filter items by category, and send ticket
function getKotItemKey(item) {
  if (item?.cartKey) return item.cartKey;
  const id = item?.menuItemId || item?.id || item?.name || '';
  const rawMods = (item?.modifiers?.length ? item.modifiers : (item?.selectedModifiers || [])).filter(Boolean);
  const mods = rawMods
    .map(m => (m?.modifierGroupName ? `${m.modifierGroupName}:${m?.name || m?.id || ''}` : (m?.name || m?.id || '')))
    .filter(Boolean)
    .sort()
    .join('|');
  const variant = String(item?.selectedVariant || item?.variantName || '').trim();
  const seat = item?.seatNumber ? String(item.seatNumber) : '';
  const allergies = Array.isArray(item?.allergies) ? item.allergies.map(a => String(a ?? '').trim()).filter(Boolean).sort().join(',') : '';
  const note = (item?.itemNote || item?.notes || item?.note || '').trim();
  const pack = item?.isTakeaway ? 'pack' : 'dine';
  return `${id}::${variant}::${mods}::${seat}::${allergies}::${note}::${pack}`;
}

/**
 * Computes only newly added or quantity-increased active items for a running order KOT.
 * Held items (prepState === 'hold') and voided/cancelled items are excluded.
 */
export function computeDeltaKotItems(currentItems = [], previousItems = null) {
  const isActiveForKot = (item) =>
    item && item.prepState !== 'hold' && item.status !== 'cancelled' && item.status !== 'void';

  const activeCurrent = (currentItems || []).filter(isActiveForKot);
  if (!previousItems || previousItems.length === 0) {
    return activeCurrent;
  }

  const prevQtyMap = new Map();
  previousItems.filter(isActiveForKot).forEach(item => {
    const key = getKotItemKey(item);
    prevQtyMap.set(key, (prevQtyMap.get(key) || 0) + (Number(item.qty) || 1));
  });

  const deltaItems = [];
  activeCurrent.forEach(item => {
    const key = getKotItemKey(item);
    const qty = Number(item.qty) || 1;
    const prevQty = prevQtyMap.get(key) || 0;
    if (prevQty >= qty) {
      prevQtyMap.set(key, prevQty - qty);
      return;
    }
    if (prevQty > 0) {
      prevQtyMap.set(key, 0);
      deltaItems.push({ ...item, qty: qty - prevQty });
    } else {
      deltaItems.push(item);
    }
  });

  return deltaItems;
}

/**
 * Filter order items routed to a specific kitchen printer by category and/or item station.
 * Empty arrays mean "match all" for that dimension.
 */
export function filterItemsForKitchenPrinter(items, printer) {
  const printerCats = printer?.categories ?? [];
  const printerStations = printer?.stations ?? [];
  if (printerCats.length === 0 && printerStations.length === 0) return items;

  const normalizedStations = new Set(printerStations.map(s => String(s).trim().toLowerCase()));
  return items.filter(item => {
    const matchesCat = printerCats.length === 0 || (() => {
      const itemCatId = item?.categoryId || getCategoryForMenuItem(item?.menuItemId || item?.id);
      return Boolean(itemCatId && printerCats.includes(itemCatId));
    })();
    const matchesStation = normalizedStations.size === 0 ||
      normalizedStations.has(String(item?.station || 'Kitchen').trim().toLowerCase());
    return matchesCat && matchesStation;
  });
}

export function isPrintableKitchenItem(item) {
  return Boolean(
    item &&
    !item.skipKitchen &&
    item.prepState !== 'hold' &&
    item.status !== 'cancelled' &&
    item.status !== 'void'
  );
}

export function printKitchenTickets({ restaurant, order, items, staffName, ticketTitle: overrideTitle }) {
  if (restaurant?.businessType === 'bill_only' || restaurant?.businessType === 'retail' || restaurant?.businessType === 'service') return;
  const printableItems = (items ?? []).filter(isPrintableKitchenItem);
  if (printableItems.length === 0) return;
  items = printableItems;
  const kitchenConfig = restaurant?.kitchenConfig;
  const activeModes = getActiveModes(restaurant);
  const hasKds = activeModes.includes('kds');
  const printers = restaurant?.peripheralConfig?.printers ?? [];
  const kitchenPrinters = printers.filter(p => p.type === 'kitchen');
  const defaultMode = hasKds
    ? (kitchenPrinters.length > 0 ? 'both' : 'display_only')
    : (kitchenPrinters.length > 0 ? 'printer_only' : 'disabled');
  const kitchenMode = kitchenConfig?.mode || defaultMode;

  if (kitchenMode === 'display_only' || kitchenMode === 'disabled') {
    return;
  }

  const paperSize = kitchenConfig?.paperSize || '80mm';
  const ticketTitle = overrideTitle || kitchenConfig?.ticketTitle || 'KITCHEN TICKET';

  // Fallback to default 3-inch (80mm) thermal browser print if no specific kitchen printer is registered
  if (kitchenPrinters.length === 0) {
    printKitchenBrowser({
      restaurant,
      order,
      items,
      printerName: 'Kitchen (3" Thermal)',
      paperSize,
      title: ticketTitle
    });
    return;
  }

  kitchenPrinters.forEach(printer => {
    // Filter items routed to this printer by station and/or category
    const routedItems = filterItemsForKitchenPrinter(items, printer);

    if (routedItems.length === 0) {
      return;
    }

    const effectivePaperSize = printer.paperSize || paperSize;
    if (printer.mode === 'browser') {
      printKitchenBrowser({
        restaurant,
        order,
        items: routedItems,
        printerName: printer.name || 'Kitchen',
        paperSize: effectivePaperSize,
        title: ticketTitle
      });
    } else {
      const buffer = compileEscPosKitchenTicket({
        restaurant,
        order,
        items: routedItems,
        staffName,
        printerConfig: {
          ...printer,
          paperSize: effectivePaperSize,
          soundAlerts: printer.soundAlerts ?? kitchenConfig?.soundBuzzer ?? false,
          ticketTitle
        }
      });
      if (printer.mode === 'bluetooth') {
        sendToBluetoothPrinter(buffer, printer);
      } else if (printer.mode === 'serial') {
        sendToSerialPrinter(buffer, printer);
      } else if (printer.mode === 'network') {
        sendToNetworkPrinter(printer.ipAddress, buffer);
      }
    }
  });
}

// Dedicated single station ticket for KDS on-demand reprints
export function printSingleKitchenTicket({ restaurant, order, items, staffName, printerId }) {
  const kitchenConfig = restaurant?.kitchenConfig;
  const printers = restaurant?.peripheralConfig?.printers ?? [];
  const kitchenPrinters = printers.filter(p => p.type === 'kitchen');
  const targetPrinter = (printerId ? kitchenPrinters.find(p => p.id === printerId) : null) || kitchenPrinters[0];

  const orderItems = (items || order?.items || []).filter(isPrintableKitchenItem);
  if (orderItems.length === 0) {
    toast.error('No printable kitchen items on this ticket');
    return;
  }

  const paperSize = targetPrinter?.paperSize || kitchenConfig?.paperSize || '80mm';
  const ticketTitle = kitchenConfig?.ticketTitle || 'KITCHEN TICKET';

  if (!targetPrinter || targetPrinter.mode === 'browser') {
    printKitchenBrowser({
      restaurant,
      order,
      items: orderItems,
      printerName: targetPrinter?.name || 'Kitchen Station',
      paperSize,
      title: ticketTitle
    });
    return Promise.resolve(true);
  }

  const buffer = compileEscPosKitchenTicket({
    restaurant,
    order,
    items: orderItems,
    staffName: staffName || order?.staffName,
    printerConfig: {
      ...targetPrinter,
      paperSize,
      soundAlerts: targetPrinter.soundAlerts ?? kitchenConfig?.soundBuzzer ?? false,
      ticketTitle
    }
  });

  if (targetPrinter.mode === 'bluetooth') {
    return sendToBluetoothPrinter(buffer, targetPrinter);
  } else if (targetPrinter.mode === 'serial') {
    return sendToSerialPrinter(buffer, targetPrinter);
  } else if (targetPrinter.mode === 'network') {
    return sendToNetworkPrinter(targetPrinter.ipAddress, buffer);
  }
  return Promise.resolve(false);
}

// Compile kitchen VOID/cancel ticket for ESC/POS
export function compileEscPosVoidTicket({ restaurant, order, items, reason, staffName, managerName, printerConfig }) {
  const lineWidth = getPrinterLineWidth(printerConfig);

  const ESC = 27;
  const GS = 29;
  const LF = 10;
  
  const INIT = [ESC, 64];
  const ALIGN_CENTER = [ESC, 97, 1];
  const ALIGN_LEFT = [ESC, 97, 0];
  const BOLD_ON = [ESC, 69, 1];
  const BOLD_OFF = [ESC, 69, 0];
  const CUT = [GS, 86, 65, 0];
  const BUZZER_BELL = [7, 7, 7]; // 3 audible buzzer beeps to alert line cook of void
  const DOUBLE_SIZE = [GS, 33, 17];
  const NORMAL_SIZE = [GS, 33, 0];

  let buffer = [];
  const writeBytes = (bytes) => buffer.push(...bytes);
  const writeTextLine = (text) => {
    writeBytes(unicodeToEscPosBytes(text));
    writeBytes([LF]);
  };
  const divider = '='.repeat(lineWidth);

  writeBytes(INIT);
  // Slightly looser line spacing (~1.33x) so thermal text is easy to read
  writeBytes([ESC, 51, 40]);
  writeBytes(BUZZER_BELL);
  writeBytes(ALIGN_CENTER);
  if (order?.isSandbox || useSandboxStore.getState().enabled) {
    writeBytes(BOLD_ON);
    writeTextLine('*** SANDBOX KOT ***');
    writeBytes(BOLD_OFF);
  }
  writeBytes(DOUBLE_SIZE);
  writeBytes(BOLD_ON);
  writeTextLine('*** CANCEL / VOID ***');
  writeBytes(NORMAL_SIZE);
  writeBytes(BOLD_OFF);
  
  writeTextLine(divider);
  writeBytes(ALIGN_LEFT);
  if (restaurant?.name) writeTextLine(restaurant.name);
  writeTextLine(`Station: ${printerConfig?.name || 'Kitchen'}`);
  writeTextLine(`Time: ${new Date().toLocaleTimeString()}`);
  
  const orderTypeLabel = resolveOrderTypeLabel(order, restaurant, { variant: 'kot' });
  
  writeBytes(BOLD_ON);
  writeTextLine(orderTypeLabel);
  writeBytes(BOLD_OFF);
  
  if (order?.customerName) writeTextLine(`Customer: ${order.customerName}`);
  if (order?.customerPhone) writeTextLine(`Phone: ${order.customerPhone}`);
  if (order?.deliveryAddress || order?.customer?.address) {
    wrapEscPosWords(`Address: ${order.deliveryAddress || order.customer?.address}`, lineWidth).forEach(writeTextLine);
  }
  if (staffName) writeTextLine(`Staff: ${staffName}`);
  if (managerName) writeTextLine(`Auth By: ${managerName}`);
  
  writeTextLine(divider);
  writeBytes(BOLD_ON);
  writeTextLine('*** DO NOT PREP / CANCEL ***');
  writeBytes(BOLD_OFF);

  (items || []).forEach(i => {
    writeBytes(BOLD_ON);
    const itemLine = `CANCEL x${i.qty || 1} ${toEscPosSafeText(i.name || '')}`;
    wrapEscPosWords(itemLine, lineWidth).forEach(writeTextLine);
    writeBytes(BOLD_OFF);
    if (i.selectedModifiers?.length) {
      const modsText = i.selectedModifiers.map(m => (m.modifierGroupName ? `${m.modifierGroupName}: ${m.name}` : m.name)).join(', ');
      wrapEscPosWords(modsText, lineWidth, '  ').forEach(writeTextLine);
    }
  });

  if (reason) {
    wrapEscPosWords(`Reason: ${reason}`, lineWidth).forEach(writeTextLine);
  }
  
  writeTextLine(divider);
  writeTextLine(`Order ID: ${order?.id?.slice(-8) ?? ''}`);
  writeBytes([LF, LF]);
  writeBytes(CUT);

  return new Uint8Array(buffer);
}

// Dispatches void ticket to relevant kitchen printers
export function printKitchenVoidTicket({ restaurant, order, items, reason, staffName, managerName }) {
  if (restaurant?.businessType === 'bill_only' || restaurant?.businessType === 'retail' || restaurant?.businessType === 'service') return;
  const kitchenConfig = restaurant?.kitchenConfig;
  const activeModes = getActiveModes(restaurant);
  const hasKds = activeModes.includes('kds');
  const printers = restaurant?.peripheralConfig?.printers ?? [];
  const kitchenPrinters = printers.filter(p => p.type === 'kitchen');
  const defaultMode = hasKds
    ? (kitchenPrinters.length > 0 ? 'both' : 'display_only')
    : (kitchenPrinters.length > 0 ? 'printer_only' : 'disabled');
  const kitchenMode = kitchenConfig?.mode || defaultMode;

  if (kitchenMode === 'display_only' || kitchenMode === 'disabled') {
    return;
  }

  const voidItems = Array.isArray(items) ? items : [items];
  if (voidItems.length === 0) return;

  if (kitchenPrinters.length === 0) {
    if (kitchenMode === 'printer_only' || kitchenMode === 'both') {
      printKitchenBrowser({
        restaurant,
        order,
        items: voidItems.map(i => ({ ...i, name: `[CANCEL] ${i.name}` })),
        printerName: 'Kitchen (3" Thermal)',
        paperSize: kitchenConfig?.paperSize || '80mm',
        title: '*** CANCEL / VOID ***'
      });
    }
    return;
  }

  kitchenPrinters.forEach(printer => {
    const routedItems = filterItemsForKitchenPrinter(voidItems, printer);

    if (routedItems.length === 0) return;

    const effectivePaperSize = printer.paperSize || kitchenConfig?.paperSize || '80mm';
    if (printer.mode === 'browser') {
      printKitchenBrowser({
        restaurant,
        order,
        items: routedItems.map(i => ({ ...i, name: `[CANCEL] ${i.name}` })),
        printerName: printer.name || 'Kitchen',
        paperSize: effectivePaperSize,
        title: '*** CANCEL / VOID ***'
      });
      return;
    }

    const buffer = compileEscPosVoidTicket({
      restaurant,
      order,
      items: routedItems,
      reason,
      staffName,
      managerName,
      printerConfig: {
        ...printer,
        paperSize: effectivePaperSize
      }
    });

    if (printer.mode === 'bluetooth') {
      sendToBluetoothPrinter(buffer, printer);
    } else if (printer.mode === 'serial') {
      sendToSerialPrinter(buffer, printer);
    } else if (printer.mode === 'network') {
      sendToNetworkPrinter(printer.ipAddress, buffer);
    }
  });
}

export function printReceiptBrowser({ restaurant, order, items, taxInfo, staffName, paperSize = '80mm' }) {
  if (paperSize === 'a4') {
    printInvoiceA4({ restaurant, order, items, taxInfo, staffName });
    return;
  }

  const { currency = 'INR', name: restName = 'DineOS', address = '', phone = '' } = restaurant ?? {};
  const logoUrl = restaurant?.receiptConfig?.thermalLogo || restaurant?.receiptConfig?.logoUrl || restaurant?.logo || restaurant?.onlineLogo;
  const headerMsg = restaurant?.receiptConfig?.headerMessage;
  const showCashier = restaurant?.receiptConfig?.showCashier !== false;
  const showTaxBreakdown = restaurant?.receiptConfig?.showTaxBreakdown !== false;
  const is58mm = paperSize === '58mm';

  let totalItemQty = 0;
  const groupedItems = groupReceiptItems(items);
  const itemRows = groupedItems.map(i => {
    const { qtyNum, baseLineAmount, addons, displayName } = splitItemModifiersForBill(i);
    totalItemQty += qtyNum;
    const freeMods = addons.filter(a => a.lineAmount <= 0).map(a => escapeHtml(a.name));
    const parcelTag = i.mergedFromLabel || (order?.type === 'dine-in' && i.isTakeaway ? 'Parcel' : '');
    const parcelBadgeHtml = parcelTag
      ? `<span style="font-size:9px;font-weight:700;padding:0 4px;border:1px solid #000;border-radius:3px;margin-left:5px;text-transform:uppercase;">${escapeHtml(parcelTag)}</span>`
      : '';
    const pricedAddons = addons.filter(a => a.lineAmount > 0);
    const freeModHtml = freeMods.length > 0
      ? `<div class="addon-sub">+ ${freeMods.join(', ')}</div>`
      : '';
    const pricedAddonRowsHtml = pricedAddons.map(a => `
      <tr class="addon-row">
        <td class="addon-name">+ ${escapeHtml(a.name)}</td>
        <td class="qty-col"></td>
        <td class="amt-col">${a.lineAmount.toFixed(2)}</td>
      </tr>`).join('');
    return `<tr class="item-row">
      <td class="name-col">
        <div class="item-name">${escapeHtml(displayName)}${parcelBadgeHtml}</div>
        ${freeModHtml}
      </td>
      <td class="qty-col">${qtyNum}</td>
      <td class="amt-col item-amt">${baseLineAmount.toFixed(2)}</td>
    </tr>${pricedAddonRowsHtml}`;
  }).join('');

  const taxRows = showTaxBreakdown
    ? (taxInfo?.lines ?? []).map(l =>
        `<tr class="sum-row"><td>${escapeHtml(l.label)}</td><td class="amt-col">${Number(l.amount || 0).toFixed(2)}</td></tr>`
      ).join('')
    : '';

  const orderTypeLabel = resolveOrderTypeLabel(order, restaurant, { variant: 'browser' });

  const promoAmt = Number(order.appliedOffer?.discountAmount || order.promoDiscount) || 0;
  const manualDiscAmt = Math.max(0, (Number(order.discountAmount) || 0) - promoAmt);
  const pointsDiscAmt = Number(order.pointsDiscount) || 0;
  const serviceChargeAmt = Number(order.serviceChargeAmount ?? order.serviceCharge) || 0;
  const packagingAmt = Number(order.packagingAmount) || 0;
  const roundOffAmt = Number(order.roundOffAmount) || 0;
  const tipAmt = Number(order.tipAmount) || 0;
  const giftCardAmt = Number(order.giftCardDeduction) || 0;
  const effectiveSubtotal = getEffectiveOrderSubtotal(order, groupedItems);
  const browserTotalSavings = (Number(order.discountAmount) || 0) + pointsDiscAmt;

  const hasAdjustments = promoAmt > 0 || manualDiscAmt > 0 || pointsDiscAmt > 0 || (showTaxBreakdown && (taxInfo?.lines?.length > 0)) || serviceChargeAmt > 0 || packagingAmt > 0 || Math.abs(roundOffAmt) > 0 || tipAmt > 0 || giftCardAmt > 0;

  let discountRows = '';
  if (promoAmt > 0) {
    discountRows += `<tr class="sum-row"><td>Offer (${escapeHtml(order.appliedOffer?.name || 'Promo')})</td><td class="amt-col">-${promoAmt.toFixed(2)}</td></tr>`;
  }
  if (manualDiscAmt > 0) {
    discountRows += `<tr class="sum-row"><td>Discount${order.discountType === 'percent' ? ` (${escapeHtml(order.discount)}%)` : ''}</td><td class="amt-col">-${manualDiscAmt.toFixed(2)}</td></tr>`;
  }
  if (pointsDiscAmt > 0) {
    discountRows += `<tr class="sum-row"><td>Loyalty Points</td><td class="amt-col">-${pointsDiscAmt.toFixed(2)}</td></tr>`;
  }

  const payMethodRaw = String(order.paymentMethod || '').trim();
  const isComplimentary = Boolean(order.isComplimentary || payMethodRaw.toLowerCase() === 'complimentary');
  const isUnpaid = !isComplimentary && (!payMethodRaw || payMethodRaw.toLowerCase().includes('unpaid'));
  const payBadge = isComplimentary ? 'COMPLIMENTARY' : (isUnpaid ? 'PRE-BILL · PAYMENT DUE' : `PAID · ${escapeHtml(payMethodRaw.toUpperCase())}`);
  const splitSummary = (!isUnpaid && order.paymentMethod === 'split' && Array.isArray(order.splitPayments) && order.splitPayments.length > 0)
    ? order.splitPayments.map(p => `${escapeHtml(String(p.method || 'cash').toUpperCase())} ${Number(p.amount || 0).toFixed(2)}`).join(' + ')
    : '';

  const billNo = order.id ? `#${order.id.slice(-8).toUpperCase()}` : '';
  const nowStr = formatPrintableDate(order.paidAt || order.createdAt, {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
  });
  const defaultThankYou = order.type === 'dine-in' ? 'Thank you for dining with us!' : 'Thank you for your order!';
  const footerText = escapeHtml(restaurant?.receiptConfig?.footerMessage || defaultThankYou).replace(/\n/g, '<br/>');

  const bodyWidth = is58mm ? '52mm' : '76mm';
  const baseFontSize = is58mm ? '12px' : '13px';
  const titleSize = is58mm ? '15px' : '18px';

  const receiptHtml = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8"/>
<title>Receipt ${billNo}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${bodyWidth};
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, Arial, sans-serif;
    font-size: ${baseFontSize};
    color: #000;
    background: #fff;
    padding: ${is58mm ? '2.5mm 1.5mm' : '4mm 3.5mm'};
    line-height: 1.42;
    font-variant-numeric: tabular-nums;
    -webkit-print-color-adjust: exact;
  }
  .center { text-align: center; }
  .store-name { font-size: ${titleSize}; font-weight: 800; letter-spacing: 0.02em; text-transform: uppercase; }
  .store-sub { font-size: ${is58mm ? '9.5px' : '10.5px'}; color: #222; margin-top: 1.5px; }
  .order-banner {
    margin: 7px 0 6px;
    padding: 4px 6px;
    border-top: 1.5px solid #000;
    border-bottom: 1.5px solid #000;
    text-align: center;
    font-size: ${is58mm ? '11px' : '12.5px'};
    font-weight: 800;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .meta-row {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    font-size: ${is58mm ? '9.5px' : '10.5px'};
    color: #222;
    margin-bottom: 2px;
  }
  .dash { border-top: 1px dashed #444; margin: 6px 0; }
  .solid { border-top: 1.5px solid #000; margin: 6px 0; }
  table { width: 100%; border-collapse: collapse; }
  th {
    font-size: ${is58mm ? '9px' : '10px'};
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #222;
    padding: 0 0 4px;
    border-bottom: 1px solid #000;
    text-align: left;
  }
  td { padding: 6px 0; vertical-align: top; }
  .qty-col { width: ${is58mm ? '26px' : '34px'}; text-align: center; white-space: nowrap; }
  .amt-col { text-align: right; white-space: nowrap; }
  .item-name { font-size: ${is58mm ? '12.5px' : '13.5px'}; font-weight: 700; color: #000; }
  .item-amt { font-size: ${is58mm ? '12.5px' : '13.5px'}; font-weight: 700; }
  .rate-sub, .addon-sub { font-size: ${is58mm ? '9px' : '10px'}; color: #333; padding-left: 6px; margin-top: 1px; }
  .addon-row td { padding: 1px 0 2px; font-size: ${is58mm ? '9.5px' : '10.5px'}; color: #222; }
  .addon-name { padding-left: 8px; }
  .sum-row td { padding: 2px 0; font-size: ${is58mm ? '10px' : '11px'}; color: #111; }
  .total-row td {
    padding: 6px 0 4px;
    font-size: ${is58mm ? '13px' : '15px'};
    font-weight: 900;
    border-top: 1.5px solid #000;
  }
  .savings-line {
    margin: 5px 0 2px;
    padding: 3px 6px;
    border: 1px dashed #000;
    text-align: center;
    font-size: ${is58mm ? '9.5px' : '10.5px'};
    font-weight: 700;
  }
  .pay-status {
    text-align: center;
    font-size: ${is58mm ? '10px' : '11px'};
    font-weight: 800;
    letter-spacing: 0.04em;
    padding: 4px 0 2px;
  }
  .footer {
    margin-top: 6px;
    font-size: ${is58mm ? '9.5px' : '10.5px'};
    text-align: center;
    color: #222;
  }
  img { image-rendering: -webkit-optimize-contrast; image-rendering: pixelated; }
  @media print {
    body { width: 100%; }
    @page { margin: 0; size: auto; }
  }
</style>
</head>
<body>
${logoUrl ? `<div class="center" style="margin-bottom:4px;"><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(restName)}" style="max-width:${is58mm ? '120px' : '150px'};max-height:48px;object-fit:contain;filter:contrast(160%) grayscale(100%);display:block;margin:0 auto;" /></div>` : ''}
<div class="center store-name">${escapeHtml(restName)}</div>
${address ? `<div class="center store-sub">${escapeHtml(address)}</div>` : ''}
${phone ? `<div class="center store-sub">Tel: ${escapeHtml(phone)}</div>` : ''}
${restaurant?.gstin ? `<div class="center store-sub" style="font-weight:700;">GSTIN: ${escapeHtml(restaurant.gstin)}</div>` : ''}
${restaurant?.fssai ? `<div class="center store-sub">FSSAI: ${escapeHtml(restaurant.fssai)}</div>` : ''}
${headerMsg ? `<div class="center store-sub" style="margin-top:3px;">${escapeHtml(headerMsg)}</div>` : ''}

<div class="order-banner">${escapeHtml(orderTypeLabel)}</div>
${(order.isSandbox || useSandboxStore.getState().enabled) ? `<div class="center" style="font-weight:800;font-size:11px;margin-bottom:4px;background:#fef3c7;color:#92400e;padding:2px 4px;">*** SANDBOX (TEST BILL) ***</div>` : ''}
${order.isOffline ? `<div class="center" style="font-weight:800;font-size:10px;margin-bottom:4px;">*** OFFLINE RECEIPT ***</div>` : ''}

<div class="meta-row">
  <span>${billNo ? `Bill ${escapeHtml(billNo)}` : 'Receipt'}</span>
  <span>${escapeHtml(nowStr)}</span>
</div>
${(showCashier && staffName) || order.customerName ? `
<div class="meta-row">
  <span>${order.customerName ? `Guest: ${escapeHtml(order.customerName)}` : ''}</span>
  <span>${showCashier && staffName ? `Staff: ${escapeHtml(staffName)}` : ''}</span>
</div>` : ''}
${order.customerPhone ? `<div class="store-sub">Phone: ${escapeHtml(order.customerPhone)}</div>` : ''}
${(order.customerGstin || order.customer?.gstin) ? `<div class="store-sub">Buyer GSTIN: ${escapeHtml(order.customerGstin || order.customer?.gstin)}</div>` : ''}
${(order.deliveryAddress || order.customer?.address) ? `<div class="store-sub">Address: ${escapeHtml(order.deliveryAddress || order.customer?.address)}</div>` : ''}
${order.assignedRiderName ? `<div class="store-sub">Rider: ${escapeHtml(order.assignedRiderName)}</div>` : ''}

<div class="dash"></div>
<table>
  <thead>
    <tr>
      <th>Item</th>
      <th class="qty-col">Qty</th>
      <th class="amt-col">Amt</th>
    </tr>
  </thead>
  <tbody>${itemRows}</tbody>
</table>

<div class="dash"></div>
<table>
  ${hasAdjustments ? `<tr class="sum-row"><td>Subtotal</td><td class="amt-col">${effectiveSubtotal.toFixed(2)}</td></tr>` : ''}
  ${discountRows}
  ${taxRows}
  ${serviceChargeAmt > 0 ? `<tr class="sum-row"><td>Service Charge</td><td class="amt-col">${serviceChargeAmt.toFixed(2)}</td></tr>` : ''}
  ${packagingAmt > 0 ? `<tr class="sum-row"><td>Packaging</td><td class="amt-col">${packagingAmt.toFixed(2)}</td></tr>` : ''}
  ${tipAmt > 0 ? `<tr class="sum-row"><td>Tip</td><td class="amt-col">${tipAmt.toFixed(2)}</td></tr>` : ''}
  ${giftCardAmt > 0 ? `<tr class="sum-row"><td>Gift Card${order.giftCardCode ? ` (${escapeHtml(order.giftCardCode)})` : ''}</td><td class="amt-col">-${giftCardAmt.toFixed(2)}</td></tr>` : ''}
  ${Math.abs(roundOffAmt) > 0 ? `<tr class="sum-row"><td>Round Off</td><td class="amt-col">${roundOffAmt > 0 ? '+' : '-'}${Math.abs(roundOffAmt).toFixed(2)}</td></tr>` : ''}
  <tr class="total-row">
    <td>TOTAL (${escapeHtml(currency)})</td>
    <td class="amt-col">${(Number(order.total) || 0).toFixed(2)}</td>
  </tr>
</table>

${browserTotalSavings > 0 ? `<div class="savings-line">Saved ${escapeHtml(currency)} ${browserTotalSavings.toFixed(2)} on this bill</div>` : ''}

<div class="dash"></div>
<div class="pay-status">${payBadge}</div>
${splitSummary ? `<div class="center store-sub">${splitSummary}</div>` : ''}
${order.upiRef ? `<div class="center store-sub">UPI Ref: ${escapeHtml(order.upiRef)}</div>` : ''}
${order.rrn ? `<div class="center store-sub">RRN: ${escapeHtml(order.rrn)}</div>` : ''}
${order.authCode ? `<div class="center store-sub">Auth: ${escapeHtml(order.authCode)}</div>` : ''}
<div class="footer">${totalItemQty} ${totalItemQty === 1 ? 'item' : 'items'} · ${footerText}</div>
</body>
</html>
`;
  if (!_openOrFallbackPrint(receiptHtml, 360, 640)) {
    alert('Please allow popups to print receipts.');
  }
}

// Full A4 / Letter Tax Invoice Generator
export function printInvoiceA4({ restaurant, order, items, taxInfo, staffName }) {
  const { currency = 'INR', name: restName = 'DineOS Restaurant', address = '', phone = '', email = '' } = restaurant ?? {};
  const logoUrl = restaurant?.receiptConfig?.logoUrl || restaurant?.logo || restaurant?.onlineLogo || restaurant?.receiptConfig?.thermalLogo;
  const gstin = restaurant?.gstin || '';
  const fssai = restaurant?.fssai || '';
  const invoiceId = order.id ? (order.id.startsWith('INV-') ? order.id : `INV-${order.id.slice(-8).toUpperCase()}`) : `INV-${Date.now().toString().slice(-6)}`;
  const orderDate = formatPrintableDate(order.paidAt || order.createdAt);

  const groupedItems = groupReceiptItems(items);
  const itemRowsHtml = groupedItems.map((i, index) => {
    const { qtyNum, baseUnitPrice, baseLineAmount, addons, displayName } = splitItemModifiersForBill(i);
    const freeMods = addons.filter(a => a.lineAmount <= 0).map(a => escapeHtml(a.name));
    const pricedAddons = addons.filter(a => a.lineAmount > 0);
    const sacCode = gstin ? '996331' : '-';
    const addonRows = pricedAddons.map(a => `
    <tr>
      <td style="padding: 4px 6px; border-bottom: 1px solid #f3f4f6;"></td>
      <td style="padding: 4px 10px 4px 20px; border-bottom: 1px solid #f3f4f6; font-size: 11.5px; color: #4b5563;">+ ${escapeHtml(a.name)}</td>
      <td style="text-align:center; padding: 4px 6px; color: #9ca3af; border-bottom: 1px solid #f3f4f6; font-size: 11px;">${sacCode}</td>
      <td style="text-align:center; padding: 4px 6px; color: #4b5563; border-bottom: 1px solid #f3f4f6; font-size: 11.5px;">${qtyNum}</td>
      <td style="text-align:right; padding: 4px 10px; color: #4b5563; border-bottom: 1px solid #f3f4f6; font-size: 11.5px;">${a.unitPrice.toFixed(2)}</td>
      <td style="text-align:right; padding: 4px 10px; font-weight: 500; color: #374151; border-bottom: 1px solid #f3f4f6; font-size: 11.5px;">${a.lineAmount.toFixed(2)}</td>
    </tr>`).join('');
    return `
    <tr>
      <td style="text-align:center; padding: 8px 6px; border-bottom: 1px solid #e5e7eb;">${index + 1}</td>
      <td style="padding: 8px 10px; border-bottom: 1px solid #e5e7eb;">
        <div style="font-weight: 600; color: #111827;">${escapeHtml(displayName)}${(i.mergedFromLabel || (order?.type === 'dine-in' && i.isTakeaway)) ? ` <span style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:#fef3c7;color:#92400e;">${escapeHtml(i.mergedFromLabel || 'Parcel')}</span>` : ''}</div>
        ${freeMods.length > 0
          ? `<div style="font-size: 11px; color: #6b7280; margin-top: 2px;">+ ${freeMods.join(', ')}</div>`
          : ''}
      </td>
      <td style="text-align:center; padding: 8px 6px; color: #4b5563; border-bottom: 1px solid #e5e7eb;">${sacCode}</td>
      <td style="text-align:center; padding: 8px 6px; font-weight: 600; border-bottom: 1px solid #e5e7eb;">${qtyNum}</td>
      <td style="text-align:right; padding: 8px 10px; color: #374151; border-bottom: 1px solid #e5e7eb;">${baseUnitPrice.toFixed(2)}</td>
      <td style="text-align:right; padding: 8px 10px; font-weight: 600; color: #111827; border-bottom: 1px solid #e5e7eb;">${baseLineAmount.toFixed(2)}</td>
    </tr>${addonRows}
    `;
  }).join('');

  const taxRowsHtml = (taxInfo?.lines ?? []).map(l =>
    `<tr>
      <td style="padding: 4px 0; color: #4b5563;">${escapeHtml(l.label)}:</td>
      <td style="text-align: right; padding: 4px 0; font-weight: 500; color: #111827;">${escapeHtml(currency)} ${Number(l.amount || 0).toFixed(2)}</td>
    </tr>`
  ).join('');

  const orderTypeLabel = resolveOrderTypeLabel(order, restaurant, { variant: 'a4' });
  const a4Subtotal = getEffectiveOrderSubtotal(order, groupedItems);
  const a4PromoAmt = Number(order.appliedOffer?.discountAmount || order.promoDiscount) || 0;
  const a4ManualDiscAmt = Math.max(0, (Number(order.discountAmount) || 0) - a4PromoAmt);
  const a4PointsDiscAmt = Number(order.pointsDiscount) || 0;
  const a4PayMethodRaw = String(order.paymentMethod || '').trim();
  const a4IsComplimentary = Boolean(order.isComplimentary || a4PayMethodRaw.toLowerCase() === 'complimentary');
  const a4IsUnpaid = !a4IsComplimentary && (!a4PayMethodRaw || a4PayMethodRaw.toLowerCase().includes('unpaid'));
  const a4PayBadge = a4IsComplimentary
    ? 'COMPLIMENTARY'
    : (a4IsUnpaid ? 'PRE-BILL · PAYMENT PENDING' : `PAID - ${escapeHtml(a4PayMethodRaw.toUpperCase())}`);
  const a4PayColor = a4IsUnpaid ? '#b45309' : '#047857';
  const a4SplitSummary = (!a4IsUnpaid && order.paymentMethod === 'split' && Array.isArray(order.splitPayments) && order.splitPayments.length > 0)
    ? order.splitPayments.map(p => `${escapeHtml(String(p.method || 'cash').toUpperCase())} ${Number(p.amount || 0).toFixed(2)}`).join(' + ')
    : '';

  const invoiceHtml = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8"/>
  <title>Tax Invoice - ${escapeHtml(invoiceId)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      font-size: 13px;
      color: #1f2937;
      line-height: 1.4;
      background: #fff;
      padding: 24px 32px;
      margin: 0 auto;
      max-width: 800px;
    }
    .header-table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
    .badge-invoice {
      display: inline-block;
      background: #111827;
      color: #fff;
      padding: 4px 12px;
      border-radius: 4px;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.5px;
      text-transform: uppercase;
    }
    .meta-box {
      background: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 6px;
      padding: 12px 16px;
      margin-bottom: 20px;
    }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 20px;
    }
    .items-table th {
      background: #f3f4f6;
      color: #374151;
      font-weight: 700;
      text-transform: uppercase;
      font-size: 11px;
      letter-spacing: 0.5px;
      padding: 10px 8px;
      border-bottom: 2px solid #d1d5db;
    }
    .totals-table { width: 100%; border-collapse: collapse; }
    .grand-total {
      font-size: 16px;
      font-weight: 800;
      color: #111827;
      border-top: 2px solid #111827;
      border-bottom: 2px solid #111827;
      padding: 8px 0;
    }
    @media print {
      body { max-width: 100%; padding: 0; }
      @page { size: A4 portrait; margin: 12mm 15mm; }
    }
  </style>
</head>
<body>
  <!-- Header Bar -->
  <table class="header-table">
    <tr>
      <td style="vertical-align: top; width: 60%;">
        ${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(restName)}" style="max-height: 55px; max-width: 180px; object-fit: contain; margin-bottom: 8px; display: block;" />` : ''}
        <h1 style="font-size: 22px; font-weight: 800; color: #111827; margin-bottom: 4px;">${escapeHtml(restName)}</h1>
        ${address ? `<div style="color: #4b5563; font-size: 12px; margin-bottom: 2px;">${escapeHtml(address)}</div>` : ''}
        ${phone ? `<div style="color: #4b5563; font-size: 12px; margin-bottom: 2px;">Tel: ${escapeHtml(phone)}</div>` : ''}
        ${email ? `<div style="color: #4b5563; font-size: 12px; margin-bottom: 2px;">Email: ${escapeHtml(email)}</div>` : ''}
        <div style="margin-top: 6px;">
          ${gstin ? `<span style="display: inline-block; font-weight: 700; font-size: 11.5px; background: #e0f2fe; color: #0369a1; padding: 2px 8px; border-radius: 4px; margin-right: 6px;">GSTIN: ${escapeHtml(gstin)}</span>` : ''}
          ${fssai ? `<span style="display: inline-block; font-size: 11.5px; background: #f3f4f6; color: #374151; padding: 2px 8px; border-radius: 4px;">FSSAI: ${escapeHtml(fssai)}</span>` : ''}
        </div>
      </td>
      <td style="vertical-align: top; width: 40%; text-align: right;">
        <div class="badge-invoice">Tax Invoice / Bill of Supply</div>
        <div style="margin-top: 10px; font-size: 12px; color: #4b5563;">
          <div><strong style="color: #111827;">Invoice No:</strong> ${escapeHtml(invoiceId)}</div>
          <div><strong style="color: #111827;">Date & Time:</strong> ${escapeHtml(orderDate)}</div>
          <div><strong style="color: #111827;">Service Mode:</strong> ${escapeHtml(orderTypeLabel)}</div>
          ${staffName ? `<div><strong style="color: #111827;">Cashier / Server:</strong> ${escapeHtml(staffName)}</div>` : ''}
        </div>
      </td>
    </tr>
  </table>

  <!-- Customer & Order Meta -->
  <div class="meta-box">
    <table style="width: 100%; border-collapse: collapse;">
      <tr>
        <td style="width: 50%; vertical-align: top;">
          <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: #6b7280; margin-bottom: 4px;">Billed To / Customer</div>
          <div style="font-size: 14px; font-weight: 700; color: #111827;">${escapeHtml(order.customerName || 'Walk-in Customer')}</div>
          ${(order.customerGstin || order.customer?.gstin) ? `<div style="font-size: 12px; font-weight: 700; color: #0369a1; margin-top: 2px;">Buyer GSTIN: ${escapeHtml(order.customerGstin || order.customer?.gstin)}</div>` : ''}
          ${order.customerPhone ? `<div style="font-size: 12px; color: #4b5563; margin-top: 2px;">Phone: ${escapeHtml(order.customerPhone)}</div>` : ''}
          ${(order.deliveryAddress || order.customer?.address) ? `<div style="font-size: 12px; color: #4b5563; margin-top: 2px;">Delivery Address: ${escapeHtml(order.deliveryAddress || order.customer?.address)}</div>` : ''}
          ${order.assignedRiderName ? `<div style="font-size: 12px; color: #4b5563; margin-top: 2px;">Rider: ${escapeHtml(order.assignedRiderName)}</div>` : ''}
        </td>
        <td style="width: 50%; vertical-align: top; text-align: right;">
          <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: #6b7280; margin-bottom: 4px;">Payment Summary</div>
          <div style="font-size: 13px; font-weight: 700; color: ${a4PayColor};">${a4PayBadge}</div>
          ${a4SplitSummary ? `<div style="font-size: 11.5px; color: #4b5563; margin-top: 2px;">${a4SplitSummary}</div>` : ''}
          ${order.upiRef ? `<div style="font-size: 11.5px; color: #4b5563; margin-top: 2px;">Ref: ${escapeHtml(order.upiRef)}</div>` : ''}
        </td>
      </tr>
    </table>
  </div>

  <!-- Items Table -->
  <table class="items-table">
    <thead>
      <tr>
        <th style="width: 5%; text-align: center;">#</th>
        <th style="width: 45%; text-align: left;">Item Description</th>
        <th style="width: 12%; text-align: center;">SAC / HSN</th>
        <th style="width: 10%; text-align: center;">Qty</th>
        <th style="width: 13%; text-align: right;">Rate (${escapeHtml(currency)})</th>
        <th style="width: 15%; text-align: right;">Amount (${escapeHtml(currency)})</th>
      </tr>
    </thead>
    <tbody>
      ${itemRowsHtml}
    </tbody>
  </table>

  <!-- Calculation & Totals Section -->
  <table style="width: 100%; border-collapse: collapse; margin-bottom: 30px;">
    <tr>
      <td style="width: 55%; vertical-align: top; padding-right: 30px;">
        <div style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 12px; font-size: 11.5px; color: #4b5563;">
          <div style="font-weight: 700; color: #111827; margin-bottom: 4px;">Terms & Conditions:</div>
          <div>1. Goods & services once supplied cannot be refunded or exchanged.</div>
          <div>2. This is a computer-generated tax invoice and requires no physical stamp.</div>
          ${restaurant?.receiptConfig?.footerMessage ? `<div style="margin-top: 6px; padding-top: 6px; border-top: 1px dashed #d1d5db; color: #374151;">${escapeHtml(restaurant.receiptConfig.footerMessage).replace(/\n/g, '<br/>')}</div>` : ''}
        </div>
      </td>
      <td style="width: 45%; vertical-align: top;">
        <table class="totals-table">
          <tr>
            <td style="padding: 4px 0; color: #4b5563;">Item Subtotal:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 600; color: #111827;">${escapeHtml(currency)} ${a4Subtotal.toFixed(2)}</td>
          </tr>
          ${a4PromoAmt > 0 ? `
          <tr>
            <td style="padding: 4px 0; color: #059669; font-weight: 600;">Offer (${escapeHtml(order.appliedOffer?.name || 'Promo')}):</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 600; color: #059669;">-${escapeHtml(currency)} ${a4PromoAmt.toFixed(2)}</td>
          </tr>
          ` : ''}
          ${a4ManualDiscAmt > 0 ? `
          <tr>
            <td style="padding: 4px 0; color: #dc2626;">Discount${order.discountType === 'percent' ? ` (${escapeHtml(order.discount)}%)` : ''}:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 600; color: #dc2626;">-${escapeHtml(currency)} ${a4ManualDiscAmt.toFixed(2)}</td>
          </tr>
          ` : ''}
          ${a4PointsDiscAmt > 0 ? `
          <tr>
            <td style="padding: 4px 0; color: #059669;">Loyalty Points:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 600; color: #059669;">-${escapeHtml(currency)} ${a4PointsDiscAmt.toFixed(2)}</td>
          </tr>
          ` : ''}
          ${taxRowsHtml}
          ${(order.serviceChargeAmount || order.serviceCharge) ? `
          <tr>
            <td style="padding: 4px 0; color: #4b5563;">Service Charge:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 500;">${escapeHtml(currency)} ${Number(order.serviceChargeAmount || order.serviceCharge || 0).toFixed(2)}</td>
          </tr>
          ` : ''}
          ${(Number(order.packagingAmount) > 0) ? `
          <tr>
            <td style="padding: 4px 0; color: #4b5563;">Packaging Charge:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 500;">${escapeHtml(currency)} ${Number(order.packagingAmount).toFixed(2)}</td>
          </tr>
          ` : ''}
          ${(order.tipAmount && order.tipAmount > 0) ? `
          <tr>
            <td style="padding: 4px 0; color: #4b5563;">Tip / Gratuity:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 500;">${escapeHtml(currency)} ${Number(order.tipAmount).toFixed(2)}</td>
          </tr>
          ` : ''}
          ${(order.giftCardDeduction && order.giftCardDeduction > 0) ? `
          <tr>
            <td style="padding: 4px 0; color: #059669;">Gift Card Applied:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 600; color: #059669;">-${escapeHtml(currency)} ${Number(order.giftCardDeduction).toFixed(2)}</td>
          </tr>
          ` : ''}
          ${(Math.abs(Number(order.roundOffAmount) || 0) > 0) ? `
          <tr>
            <td style="padding: 4px 0; color: #4b5563;">Round Off:</td>
            <td style="text-align: right; padding: 4px 0; font-weight: 500;">${Number(order.roundOffAmount) > 0 ? '+' : '-'}${escapeHtml(currency)} ${Math.abs(Number(order.roundOffAmount)).toFixed(2)}</td>
          </tr>
          ` : ''}
          <tr class="grand-total">
            <td style="padding: 10px 0;">Total Amount Payable:</td>
            <td style="text-align: right; padding: 10px 0;">${escapeHtml(currency)} ${Number(order.total ?? 0).toFixed(2)}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>

  <!-- Signatory Box -->
  <table style="width: 100%; border-collapse: collapse; margin-top: 20px;">
    <tr>
      <td style="width: 60%; vertical-align: bottom;">
        <div style="font-size: 11px; color: #9ca3af;">Thank you for your patronage! Visit again.</div>
      </td>
      <td style="width: 40%; text-align: center; vertical-align: top;">
        <div style="font-size: 12px; font-weight: 700; color: #111827; margin-bottom: 40px;">For ${escapeHtml(restName)}</div>
        <div style="border-top: 1px solid #9ca3af; padding-top: 4px; font-size: 11px; color: #6b7280;">Authorized Signatory</div>
      </td>
    </tr>
  </table>
</body>
</html>
  `;
  if (!_openOrFallbackPrint(invoiceHtml, 850, 900)) {
    alert('Please allow popups to print invoices.');
  }
}

function printKitchenBrowser({ restaurant, order, items, printerName, paperSize = '80mm', title = 'KITCHEN TICKET' }) {
  const is58mm = paperSize === '58mm';

  const itemRows = items.map(i => {
    const seatTag = (i.seatNumber && Number(i.seatNumber) > 0) ? ` <span style="font-size:11px;background:#000;color:#fff;padding:1px 5px;border-radius:3px;font-weight:900;">[SEAT ${escapeHtml(i.seatNumber)}]</span>` : '';
    const courseTag = i.course ? ` <span style="font-size:11px;color:#555;font-weight:bold;">(${escapeHtml(i.course)})</span>` : '';
    const holdTag = i.prepState === 'hold' ? `<tr><td colspan="2" style="font-size:12px;color:#b91c1c;font-weight:900;padding-left:2mm;padding-bottom:2px;">⚠️ [HOLD - DO NOT PREP]</td></tr>` : '';
    const allergyTag = (i.allergies && i.allergies.length > 0) ? `<tr><td colspan="2" style="font-size:12px;color:#dc2626;font-weight:900;padding-left:2mm;padding-bottom:2px;">⚠️ ALLERGY: ${i.allergies.map(a => escapeHtml(String(a ?? '').replace(/_/g, ' ').toUpperCase())).filter(Boolean).join(', ')}</td></tr>` : '';
    const noteTag = (i.itemNote || i.notes || i.note) ? `<tr><td colspan="2" style="font-size:11px;color:#333;font-style:italic;padding-left:2mm;padding-bottom:2px;">📝 Note: ${escapeHtml(i.itemNote || i.notes || i.note)}</td></tr>` : '';
    const itemMods = (i.selectedModifiers?.length ? i.selectedModifiers : (i.modifiers || [])).filter(Boolean);
    const modRow = itemMods.length > 0
      ? `<tr><td colspan="2" style="font-size:11px; color:#222; font-weight:bold; padding-left:2mm; padding-bottom: 4px;">${itemMods.map(m => escapeHtml(m.modifierGroupName ? `${m.modifierGroupName}: ${m.name}` : `+ ${m.name}`)).join(', ')}</td></tr>`
      : '';

    return `<tr>
      <td style="font-size: ${is58mm ? '13px' : '16px'}; font-weight: bold; vertical-align: top; padding-right: 6px;">${escapeHtml(i.name)}${seatTag}${courseTag}</td>
      <td style="font-size: ${is58mm ? '15px' : '18px'}; font-weight: 900; text-align: right; vertical-align: top;">×${Number(i.qty) || 1}</td>
    </tr>
    ${holdTag}
    ${allergyTag}
    ${modRow}
    ${noteTag}`;
  }).join('');

  const orderTypeLabel = resolveOrderTypeLabel(order, restaurant, { variant: 'kot' });

  const bodyWidth = is58mm ? '52mm' : '76mm';

  const kotHtml = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8"/>
<title>${escapeHtml(title)} - ${escapeHtml(orderTypeLabel)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${bodyWidth};
    font-family: 'Courier New', monospace;
    font-size: ${is58mm ? '11px' : '13px'};
    padding: ${is58mm ? '3mm 2mm' : '4mm 3mm'};
    line-height: 1.25;
  }
  .center { text-align: center; }
  .bold { font-weight: bold; }
  .large { font-size: ${is58mm ? '16px' : '20px'}; }
  .divider { border-top: 1.5px dashed #000; margin: 5px 0; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 3px 0; }
  @media print {
    body { width: 100%; }
    @page { margin: 0; size: auto; }
  }
</style>
</head>
<body>
${(order?.isSandbox || useSandboxStore.getState().enabled) ? `<div class="center bold" style="font-size:12px;margin-bottom:4px;border:1px solid #000;padding:2px;">*** SANDBOX KOT ***</div>` : ''}
<div class="center bold large">${escapeHtml(title)}</div>
<div class="center bold" style="font-size: ${is58mm ? '12px' : '14px'};">Station: ${escapeHtml(printerName)}</div>
<div class="divider"></div>
<div style="font-size: ${is58mm ? '13px' : '15px'}; font-weight: 900;">${escapeHtml(orderTypeLabel)}</div>
<div>Time: ${new Date().toLocaleTimeString()}</div>
${order?.customerName ? `<div>Customer: ${escapeHtml(order.customerName)}</div>` : ''}
${order?.customerPhone ? `<div>Phone: ${escapeHtml(order.customerPhone)}</div>` : ''}
${(order?.customerGstin || order?.customer?.gstin) ? `<div>Buyer GSTIN: ${escapeHtml(order.customerGstin || order.customer?.gstin)}</div>` : ''}
${(order?.deliveryAddress || order?.customer?.address) ? `<div>Address: ${escapeHtml(order.deliveryAddress || order.customer?.address)}</div>` : ''}
${order?.assignedRiderName ? `<div>Rider: ${escapeHtml(order.assignedRiderName)}</div>` : ''}
<div class="divider"></div>
<table>
  <tbody>${itemRows}</tbody>
</table>
<div class="divider"></div>
${order?.note ? `<div style="font-size:${is58mm ? '12px' : '14px'}; font-weight:bold; background:#eee; padding:2px 4px; margin: 2px 0;">⚠️ Note: ${escapeHtml(order.note)}</div><div class="divider"></div>` : ''}
<div class="center" style="font-size: 10px; color: #444;">Order #${escapeHtml(order?.id?.slice(-6) ?? '')}</div>
</body>
</html>
`;
  _openOrFallbackPrint(kotHtml, 360, 480);
}

export function printTokenTicket({ token, orderType, customerName, restaurant, isOffline = false }) {
  if (!token) return;
  const activeModes = getActiveModes(restaurant);
  if (!activeModes.includes('token')) {
    return;
  }
  if (restaurant?.workflowConfig?.printTokenSlip === false) {
    return;
  }

  // Detect paper size from this terminal's pinned (or first) receipt printer config, default to 80mm
  const printers = restaurant?.peripheralConfig?.printers ?? [];
  const terminalPrinterId = getTerminalReceiptPrinterId();
  const receiptPrinters = printers.filter(p => p.type === 'receipt');
  const receiptPrinter = (terminalPrinterId && terminalPrinterId !== 'none')
    ? (receiptPrinters.find(p => p.id === terminalPrinterId) || receiptPrinters[0])
    : receiptPrinters[0];
  const paperSize = receiptPrinter?.paperSize || '80mm';
  const is58mm = paperSize === '58mm';
  const bodyWidth = is58mm ? '52mm' : '72mm';
  const tokenFontSize = is58mm ? '42px' : '58px';

  // If a hardware ESC/POS receipt printer is configured (and local browser fallback is off), send directly via ESC/POS
  if (receiptPrinter && receiptPrinter.mode && receiptPrinter.mode !== 'browser' && !getTerminalBrowserFallback()) {
    const ESC = 27;
    const GS = 29;
    const LF = 10;
    const INIT = [ESC, 64];
    const ALIGN_CENTER = [ESC, 97, 1];
    const BOLD_ON = [ESC, 69, 1];
    const BOLD_OFF = [ESC, 69, 0];
    const CUT = [GS, 86, 65, 0];
    const DOUBLE_ON = [ESC, 33, 48]; // double width + double height
    const DOUBLE_OFF = [ESC, 33, 0];
    const lineWidth = is58mm ? 32 : 48;
    const divider = '-'.repeat(lineWidth);

    const buffer = [];
    const writeBytes = (b) => buffer.push(...b);
    const writeTextLine = (t) => {
      writeBytes(unicodeToEscPosBytes(t));
      writeBytes([LF]);
    };

    writeBytes(INIT);
  // Slightly looser line spacing (~1.33x) so thermal text is easy to read
  writeBytes([ESC, 51, 40]);
    writeBytes(ALIGN_CENTER);
    writeBytes(BOLD_ON);
    writeTextLine(restaurant?.name ?? 'DineOS');
    writeBytes(BOLD_OFF);
    writeTextLine(divider);
    writeTextLine('YOUR TOKEN NUMBER');
    writeBytes([LF]);
    writeBytes(DOUBLE_ON);
    writeTextLine(String(token).padStart(3, '0'));
    writeBytes(DOUBLE_OFF);
    writeBytes([LF]);
    if (isOffline) {
      writeTextLine('*** OFFLINE TICKET ***');
    }
    writeTextLine(divider);
    writeTextLine(orderType === 'dine-in' ? 'DINE IN' : orderType === 'delivery' ? 'DIRECT DELIVERY' : 'TAKEAWAY / PICKUP');
    if (customerName) {
      writeTextLine(customerName);
    }
    writeTextLine(new Date().toLocaleTimeString());
    writeBytes([LF, LF]);
    writeBytes(CUT);

    const bytes = new Uint8Array(buffer);
    if (receiptPrinter.mode === 'bluetooth') {
      sendToBluetoothPrinter(bytes, receiptPrinter);
    } else if (receiptPrinter.mode === 'serial') {
      sendToSerialPrinter(bytes, receiptPrinter);
    } else if (receiptPrinter.mode === 'network') {
      sendToNetworkPrinter(receiptPrinter.ipAddress, bytes);
    }
    return;
  }

  const tokenHtml = `
<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8"/>
<title>Token #${escapeHtml(token)}</title>
<style>
  body { width: ${bodyWidth}; font-family: 'Courier New', monospace; text-align: center; padding: 6mm 3mm; margin: 0 auto; }
  .token { font-size: ${tokenFontSize}; font-weight: 900; margin: 6px 0; letter-spacing: -1px; }
  .label { font-size: 12px; letter-spacing: 1px; text-transform: uppercase; color: #444; font-weight: bold; }
  .divider { border-top: 1.5px dashed #000; margin: 6px 0; }
  .brand { font-size: 15px; font-weight: bold; margin-bottom: 2px; }
  @media print {
    body { width: 100%; }
    @page { margin: 0; size: auto; }
  }
</style>
</head>
<body>
<div class="brand">${escapeHtml(restaurant?.name ?? 'DineOS')}</div>
<div class="divider"></div>
<div class="label">Your Token Number</div>
<div class="token">${escapeHtml(String(token).padStart(3, '0'))}</div>
${isOffline ? `<div style="font-size:11px;font-weight:bold;color:#b45309;margin-bottom:4px;">⚡ OFFLINE TICKET</div>` : ''}
<div class="divider"></div>
<div class="label">${orderType === 'dine-in' ? '🍽 Dine In' : orderType === 'delivery' ? '🛵 Delivery' : '🛍 Takeaway / Pickup'}</div>
${customerName ? `<div style="margin-top:4px;font-size:12px;font-weight:bold;">${escapeHtml(customerName)}</div>` : ''}
<div style="font-size:10px;color:#666;margin-top:6px">${new Date().toLocaleTimeString()}</div>
</body>
</html>
`;
  if (!_openOrFallbackPrint(tokenHtml, 280, 300)) {
    toast.error('Token print popup blocked. Please allow popups or connect a thermal printer.', { id: 'token-popup-blocked' });
  }
}

/**
 * Aggregate end-of-day sales totals, payment methods, order types, and voids
 * from an array of order documents.
 */
export function computeDaySummaryStats(orders = []) {
  const stats = {
    orderCount: 0,
    grossSales: 0,
    discountTotal: 0,
    promoDiscountTotal: 0,
    manualDiscountTotal: 0,
    pointsDiscountTotal: 0,
    compCount: 0,
    compTotal: 0,
    discountedOrderCount: 0,
    taxTotal: 0,
    tipTotal: 0,
    netSales: 0,
    voidCount: 0,
    voidAmount: 0,
    payments: {
      cash: { count: 0, amount: 0 },
      card: { count: 0, amount: 0 },
      upi: { count: 0, amount: 0 },
      other: { count: 0, amount: 0 },
    },
    types: {
      dineIn: { count: 0, amount: 0 },
      takeaway: { count: 0, amount: 0 },
      delivery: { count: 0, amount: 0 },
    },
  };

  for (const order of orders) {
    if (!order) continue;
    const status = String(order.status || '').toLowerCase();
    const total = Number(order.total) || 0;

    if (status === 'merged') {
      continue;
    }

    if (status === 'cancelled' || status === 'voided' || status === 'void') {
      stats.voidCount += 1;
      stats.voidAmount += total;
      continue;
    }

    // Skip unpaid open tabs from settled day sales unless already paid
    const isUnpaid = order.paymentStatus === 'unpaid' || String(order.paymentMethod || '').toLowerCase() === 'unpaid';
    if (isUnpaid && status !== 'completed' && status !== 'billed') {
      continue;
    }

    stats.orderCount += 1;
    const tax = Number(order.taxAmount ?? order.taxTotal) || 0;
    const promoDiscount = Number(order.appliedOffer?.discountAmount ?? order.promoDiscount) || 0;
    const rawDiscount = Math.max(Number(order.discountAmount) || 0, promoDiscount);
    const pointsDiscount = Number(order.pointsDiscount) || 0;
    const isComp = Boolean(order.isComplimentary) || order.paymentMethod === 'complimentary' || (total === 0 && rawDiscount > 0);
    const tip = Number(order.tipAmount) || 0;
    const subtotal = Number(order.subtotal) || Math.max(0, total - tax - tip + rawDiscount + pointsDiscount);

    let discount = 0;
    if (isComp) {
      const compAmt = Math.max(rawDiscount, subtotal);
      stats.compCount += 1;
      stats.compTotal += compAmt;
      stats.pointsDiscountTotal += pointsDiscount;
      discount = compAmt + pointsDiscount;
    } else {
      const manualDiscount = Math.max(0, rawDiscount - promoDiscount);
      stats.promoDiscountTotal += promoDiscount;
      stats.manualDiscountTotal += manualDiscount;
      stats.pointsDiscountTotal += pointsDiscount;
      discount = rawDiscount + pointsDiscount;
    }
    if (discount > 0) stats.discountedOrderCount += 1;

    stats.grossSales += subtotal;
    stats.discountTotal += discount;
    stats.taxTotal += tax;
    stats.tipTotal += tip;
    stats.netSales += total;

    const oType = String(order.type || 'dine-in').toLowerCase();
    if (oType === 'takeaway' || oType === 'pickup' || oType === 'counter') {
      stats.types.takeaway.count += 1;
      stats.types.takeaway.amount += total;
    } else if (oType === 'delivery') {
      stats.types.delivery.count += 1;
      stats.types.delivery.amount += total;
    } else {
      stats.types.dineIn.count += 1;
      stats.types.dineIn.amount += total;
    }

    if (Array.isArray(order.splitPayments) && order.splitPayments.length > 0) {
      for (const sp of order.splitPayments) {
        const amt = Number(sp?.amount) || 0;
        const m = String(sp?.method || 'other').toLowerCase();
        const bucket = m === 'cash' ? 'cash' : m === 'card' ? 'card' : m === 'upi' ? 'upi' : 'other';
        stats.payments[bucket].count += 1;
        stats.payments[bucket].amount += amt;
      }
    } else {
      const m = String(order.paymentMethod || 'cash').toLowerCase();
      const bucket = m === 'cash' ? 'cash' : m === 'card' ? 'card' : m === 'upi' ? 'upi' : 'other';
      stats.payments[bucket].count += 1;
      stats.payments[bucket].amount += total;
    }
  }

  return stats;
}

/**
 * Format 38-column thermal receipt discount & comp breakdown lines for X-Report / Z-Report.
 * Returns an empty string when no discounts/comps are recorded on the shift.
 */
export function formatShiftDiscountLines(shiftData, currency = 'INR') {
  const promoAmt = Number(shiftData?.promoDiscountTotal) || 0;
  const manualAmt = Number(shiftData?.manualDiscountTotal) || 0;
  const pointsAmt = Number(shiftData?.pointsDiscountTotal) || 0;
  const compAmt = Number(shiftData?.compTotal) || 0;
  const compCount = Number(shiftData?.compCount) || 0;
  const explicitTotal = Number(shiftData?.discountTotal) || 0;
  const computedTotal = Math.round((promoAmt + manualAmt + pointsAmt + compAmt) * 100) / 100;
  const totalDisc = explicitTotal > 0 ? explicitTotal : computedTotal;
  if (totalDisc <= 0) return '';

  const discCount = Number(shiftData?.discountedOrderCount) || 0;
  const fmt = (val) => formatCurrency(val || 0, currency);
  const line = (label, value) => {
    const padLen = 38 - label.length - value.length;
    return `${label}${padLen > 0 ? '.'.repeat(padLen) : ' '}${value}\n`;
  };

  let out = `--------------------------------------\n`;
  const header = discCount > 0 ? `DISCOUNTS & COMPS (${discCount})` : 'DISCOUNTS & COMPS';
  out += line(header, `-${fmt(totalDisc)}`);
  if (promoAmt > 0) out += line('  Promo / Offers', `-${fmt(promoAmt)}`);
  if (manualAmt > 0) out += line('  Manual Disc', `-${fmt(manualAmt)}`);
  if (pointsAmt > 0) out += line('  Loyalty Pts', `-${fmt(pointsAmt)}`);
  if (compAmt > 0) out += line(compCount > 0 ? `  Comps (${compCount})` : '  Comps', `-${fmt(compAmt)}`);
  return out;
}

/**
 * Print a thermal-friendly 38-column End-of-Day Sales Summary receipt.
 */
export function printDaySummaryReport({ restaurant, orders = [], dateLabel = 'Today', staffName = 'Staff' }) {
  const currency = restaurant?.currency ?? 'INR';
  const stats = computeDaySummaryStats(orders);
  const fmt = (val) => formatCurrency(val || 0, currency);
  const line = (label, value) => {
    const padLen = 38 - label.length - value.length;
    return `${label}${padLen > 0 ? '.'.repeat(padLen) : ' '}${value}\n`;
  };

  let report = `======================================\n`;
  report += `  ${(restaurant?.name || 'POS RESTAURANT').toUpperCase().slice(0, 34)}\n`;
  report += `        END-OF-DAY SALES SUMMARY      \n`;
  report += `======================================\n`;
  report += `Period  : ${dateLabel}\n`;
  report += `Printed : ${new Date().toLocaleString()}\n`;
  report += `By      : ${staffName}\n`;
  report += `--------------------------------------\n`;
  report += line('TOTAL ORDERS', String(stats.orderCount));
  report += line('GROSS SALES', fmt(stats.grossSales));
  if (stats.discountTotal > 0) {
    report += line(`DISCOUNTS (${stats.discountedOrderCount})`, `-${fmt(stats.discountTotal)}`);
    if (stats.promoDiscountTotal > 0) report += line('  Promo/Offers', `-${fmt(stats.promoDiscountTotal)}`);
    if (stats.manualDiscountTotal > 0) report += line('  Manual Disc', `-${fmt(stats.manualDiscountTotal)}`);
    if (stats.pointsDiscountTotal > 0) report += line('  Loyalty Pts', `-${fmt(stats.pointsDiscountTotal)}`);
    if (stats.compTotal > 0) report += line(`  Comps (${stats.compCount})`, `-${fmt(stats.compTotal)}`);
  }
  const salesAfterDisc = Math.max(0, stats.grossSales - stats.discountTotal);
  if (stats.discountTotal > 0) report += line('NET SALES (PRE-TAX)', fmt(salesAfterDisc));
  if (stats.taxTotal > 0) report += line('TAX COLLECTED', fmt(stats.taxTotal));
  if (stats.tipTotal > 0) report += line('TIPS', fmt(stats.tipTotal));
  report += line('TOTAL COLLECTED', fmt(stats.netSales));
  report += `--------------------------------------\n`;
  report += `PAYMENT BREAKDOWN\n`;
  report += line(`CASH (${stats.payments.cash.count})`, fmt(stats.payments.cash.amount));
  report += line(`CARD (${stats.payments.card.count})`, fmt(stats.payments.card.amount));
  report += line(`UPI (${stats.payments.upi.count})`, fmt(stats.payments.upi.amount));
  if (stats.payments.other.count > 0) {
    report += line(`OTHER (${stats.payments.other.count})`, fmt(stats.payments.other.amount));
  }
  report += `--------------------------------------\n`;
  report += `ORDER CHANNELS\n`;
  report += line(`DINE-IN (${stats.types.dineIn.count})`, fmt(stats.types.dineIn.amount));
  report += line(`TAKEAWAY (${stats.types.takeaway.count})`, fmt(stats.types.takeaway.amount));
  report += line(`DELIVERY (${stats.types.delivery.count})`, fmt(stats.types.delivery.amount));
  if (stats.voidCount > 0) {
    report += `--------------------------------------\n`;
    report += line(`VOIDED (${stats.voidCount})`, fmt(stats.voidAmount));
  }
  report += `======================================\n`;

  const printWin = window.open('', '_blank', 'width=420,height=640');
  if (!printWin) {
    return { ok: false, reason: 'popup-blocked', stats };
  }
  const safeReport = escapeHtml(report);
  printWin.document.write(`<!DOCTYPE html><html><head><title>Day Sales Summary</title><style>body{font-family:'SF Mono','Courier New',monospace;white-space:pre;padding:16px;margin:0;color:#111827;font-size:12px;line-height:1.45;}@media print{@page{margin:4mm;size:auto;}}</style></head><body>${safeReport}</body></html>`);
  printWin.document.close();
  printWin.focus();
  let closed = false;
  const closeWin = () => {
    if (closed) return;
    closed = true;
    try { printWin.close(); } catch {}
  };
  try {
    printWin.addEventListener?.('afterprint', closeWin, { once: true });
  } catch {}
  setTimeout(() => {
    try { printWin.print(); } catch {}
    setTimeout(closeWin, 800);
  }, 300);
  return { ok: true, stats };
}
