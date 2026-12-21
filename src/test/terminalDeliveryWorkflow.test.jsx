import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { useOrderStore } from '../stores/orderStore';

describe('Terminal Delivery Workflow & Safety Logic', () => {
  const posJsx = fs.readFileSync(path.resolve(__dirname, '../routes/POS.jsx'), 'utf-8');
  const paymentModalJsx = fs.readFileSync(path.resolve(__dirname, '../components/pos/PaymentModal.jsx'), 'utf-8');
  const printJs = fs.readFileSync(path.resolve(__dirname, '../utils/print.js'), 'utf-8');

  it('orderStore supports setting, clearing, and persisting assignedRiderName', () => {
    const store = useOrderStore.getState();
    expect(store.assignedRiderName).toBeNull();

    // Set rider
    store.setRider('Ramesh');
    expect(useOrderStore.getState().assignedRiderName).toBe('Ramesh');

    // Load order restores rider
    store.loadOrderToCart({
      id: 'order-123',
      items: [],
      assignedRiderName: 'Dunzo Delivery'
    });
    expect(useOrderStore.getState().assignedRiderName).toBe('Dunzo Delivery');

    // Clear cart resets rider
    store.clearCart();
    expect(useOrderStore.getState().assignedRiderName).toBeNull();
  });

  it('integrates delivery details into PaymentModal and avoids double prompts on dropdown/checkout', () => {
    // Switching to Delivery mode does not force-open CustomerModal immediately
    expect(posJsx).toContain('setDeliveryInfoSkipped(false)');
    expect(posJsx).toContain('!deliveryInfoSkipped');
    // Kitchen dispatch prompts at most once with Skip support
    expect(posJsx).toContain("toast('Enter customer phone & address or tap Skip'");
    expect(posJsx).toContain("allowSkip={orderType === 'delivery' || Boolean(pendingDeliveryAction)}");
    // PaymentModal embeds inline editable Delivery inputs so Pay is a single popup
    expect(paymentModalJsx).toContain('id="delivery-phone-input"');
    expect(paymentModalJsx).toContain('id="delivery-address-input"');
  });

  it('POS displays delivery customer & address quick trigger', () => {
    expect(posJsx).toContain('Add delivery customer & address');
    expect(posJsx).toContain('Delivery Info');
  });

  it('PaymentModal renders delivery dispatch card and rider selector', () => {
    expect(paymentModalJsx).toContain('payment-delivery-dispatch-card');
    expect(paymentModalJsx).toContain('Delivery Dispatch');
    expect(paymentModalJsx).toContain('Assign Rider:');
    expect(paymentModalJsx).toContain('Dunzo');
    expect(paymentModalJsx).toContain('Porter');
    expect(paymentModalJsx).toContain('Shadowfax');
    expect(paymentModalJsx).toContain('Own Fleet');
  });

  it('print.js includes escaped rider information across receipt, KOT, and invoices', () => {
    // ESC/POS receipt & kitchen ticket
    expect(printJs).toContain('if (order.assignedRiderName) writeTextLine(`Rider: ${order.assignedRiderName}`);');

    // Browser receipt (HTML-escaped)
    expect(printJs).toContain('${order.assignedRiderName ? `<div class="store-sub">Rider: ${escapeHtml(order.assignedRiderName)}</div>` : \'\'}');

    // A4 invoice (HTML-escaped)
    expect(printJs).toContain('${order.assignedRiderName ? `<div style="font-size: 12px; color: #4b5563; margin-top: 2px;">Rider: ${escapeHtml(order.assignedRiderName)}</div>` : \'\'}');
  });
});
