import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  detectPrinterPaperSize,
  printInvoiceA4,
  printReceiptBrowser,
  printReceiptSingle,
  printReceipt,
  printTokenTicket,
  splitItemModifiersForBill,
  compileEscPosReceipt
} from '../utils/print';

describe('Multi-Format Print & Auto-Detection Suite', () => {
  let mockWindowOpen;
  let mockDocumentWrite;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDocumentWrite = vi.fn();
    mockWindowOpen = vi.fn(() => ({
      document: {
        write: mockDocumentWrite,
        close: vi.fn(),
      },
      focus: vi.fn(),
      print: vi.fn(),
      close: vi.fn(),
    }));
    vi.stubGlobal('window', {
      open: mockWindowOpen,
    });
  });

  describe('detectPrinterPaperSize', () => {
    it('detects 58mm compact thermal printers correctly', () => {
      expect(detectPrinterPaperSize('Goojprt PT-210')).toBe('58mm');
      expect(detectPrinterPaperSize('MPT-II Bluetooth')).toBe('58mm');
      expect(detectPrinterPaperSize('POS-5802DD')).toBe('58mm');
      expect(detectPrinterPaperSize('ZJ-58 Mini')).toBe('58mm');
      expect(detectPrinterPaperSize('RPP-02 Mobile')).toBe('58mm');
      expect(detectPrinterPaperSize('2-inch Portable POS')).toBe('58mm');
      expect(detectPrinterPaperSize('Cat Thermal Mini')).toBe('58mm');
    });

    it('detects A4 normal / laser / inkjet printers correctly', () => {
      expect(detectPrinterPaperSize('HP LaserJet Pro')).toBe('a4');
      expect(detectPrinterPaperSize('Canon Pixma Inkjet')).toBe('a4');
      expect(detectPrinterPaperSize('Epson EcoTank L3210')).toBe('a4');
      expect(detectPrinterPaperSize('Office A4 Tax Invoice Printer')).toBe('a4');
      expect(detectPrinterPaperSize('PDF Export Document')).toBe('a4');
    });

    it('defaults to 80mm for standard thermal counter printers and unknown devices', () => {
      expect(detectPrinterPaperSize('Epson TM-T82')).toBe('80mm');
      expect(detectPrinterPaperSize('Star TSP100')).toBe('80mm');
      expect(detectPrinterPaperSize('POS-80 Counter')).toBe('80mm');
      expect(detectPrinterPaperSize('Receipt Printer 1')).toBe('80mm');
      expect(detectPrinterPaperSize('')).toBe('80mm');
      expect(detectPrinterPaperSize(null)).toBe('80mm');
    });
  });

  describe('A4 Full Tax Invoice Printing', () => {
    const sampleRestaurant = {
      name: 'Kiwi Gourmet Cafe',
      address: '100 Main Street, Cyber Hub',
      phone: '+91 98765 43210',
      email: 'billing@kiwicafe.com',
      gstin: '29ABCDE1234F1Z5',
      fssai: '10019011000123',
      currency: 'INR',
      receiptConfig: {
        footerMessage: 'Thank you for your business!'
      }
    };

    const sampleOrder = {
      id: 'ORD-98765432',
      type: 'dine-in',
      tableName: 'T-05',
      customerName: 'Rohit Sharma',
      customerPhone: '+91 91234 56789',
      subtotal: 500,
      total: 525,
      paymentMethod: 'upi',
      upiRef: 'UPI-77492019'
    };

    const sampleItems = [
      { name: 'Woodfired Pizza', qty: 1, price: 350, selectedModifiers: [{ name: 'Extra Cheese' }] },
      { name: 'Cold Brew', qty: 1, price: 150 }
    ];

    const sampleTaxInfo = {
      lines: [
        { label: 'CGST (2.5%)', amount: 12.5 },
        { label: 'SGST (2.5%)', amount: 12.5 }
      ]
    };

    it('generates an official A4 Tax Invoice document with GSTIN, SAC, and customer info', () => {
      printInvoiceA4({
        restaurant: sampleRestaurant,
        order: sampleOrder,
        items: sampleItems,
        taxInfo: sampleTaxInfo,
        staffName: 'Alice'
      });

      expect(mockWindowOpen).toHaveBeenCalled();
      expect(mockDocumentWrite).toHaveBeenCalled();

      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Tax Invoice / Bill of Supply');
      expect(html).toContain('Kiwi Gourmet Cafe');
      expect(html).toContain('GSTIN: 29ABCDE1234F1Z5');
      expect(html).toContain('FSSAI: 10019011000123');
      expect(html).toContain('Rohit Sharma');
      expect(html).toContain('Woodfired Pizza');
      expect(html).toContain('Extra Cheese');
      expect(html).toContain('996331'); // Restaurant SAC code
      expect(html).toContain('CGST (2.5%)');
      expect(html).toContain('SGST (2.5%)');
      expect(html).toContain('PAID - UPI');
      expect(html).toContain('Authorized Signatory');
      expect(html).toContain('size: A4 portrait');
    });

    it('routes paperSize "a4" automatically from printReceiptBrowser', () => {
      printReceiptBrowser({
        restaurant: sampleRestaurant,
        order: sampleOrder,
        items: sampleItems,
        taxInfo: sampleTaxInfo,
        staffName: 'Alice',
        paperSize: 'a4'
      });

      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Tax Invoice / Bill of Supply');
    });

    it('routes paperSize "58mm" correctly with 52mm compact thermal width', () => {
      printReceiptBrowser({
        restaurant: sampleRestaurant,
        order: sampleOrder,
        items: sampleItems,
        taxInfo: sampleTaxInfo,
        staffName: 'Alice',
        paperSize: '58mm'
      });

      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('width: 52mm');
    });

    it('routes paperSize "80mm" correctly with 76mm standard thermal width', () => {
      printReceiptBrowser({
        restaurant: sampleRestaurant,
        order: sampleOrder,
        items: sampleItems,
        taxInfo: sampleTaxInfo,
        staffName: 'Alice',
        paperSize: '80mm'
      });

      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('width: 76mm');
    });

    it('routes to A4 Tax Invoice when printerConfig has paperSize "a4"', () => {
      printReceiptSingle({
        restaurant: sampleRestaurant,
        order: sampleOrder,
        items: sampleItems,
        taxInfo: sampleTaxInfo,
        staffName: 'Alice',
        printer: {
          name: 'Office Laser Printer',
          paperSize: 'a4',
          mode: 'browser'
        }
      });

      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Tax Invoice / Bill of Supply');
    });
  });

  describe('Token Module Conditional Printing Suite', () => {
    const restaurantWithoutToken = {
      name: 'Boutique Dine-in',
      businessType: 'restaurant',
      modes: ['pos', 'table', 'kds'], // token NOT included
      currency: 'INR'
    };

    const restaurantWithToken = {
      name: 'Express QSR Counter',
      businessType: 'qsr',
      modes: ['pos', 'token', 'till_shift'], // token included
      workflowConfig: {
        printTokenSlip: true
      },
      currency: 'INR'
    };

    const restaurantWithTokenDisabledSlip = {
      name: 'Express QSR Counter',
      businessType: 'qsr',
      modes: ['pos', 'token', 'till_shift'],
      workflowConfig: {
        printTokenSlip: false
      },
      currency: 'INR'
    };

    it('does NOT print token ticket when token module is not turned on', () => {
      printTokenTicket({
        token: '42',
        orderType: 'takeaway',
        customerName: 'Aarav',
        restaurant: restaurantWithoutToken
      });
      expect(mockWindowOpen).not.toHaveBeenCalled();
    });

    it('does NOT print token ticket when token slip printing is explicitly turned off', () => {
      printTokenTicket({
        token: '42',
        orderType: 'takeaway',
        customerName: 'Aarav',
        restaurant: restaurantWithTokenDisabledSlip
      });
      expect(mockWindowOpen).not.toHaveBeenCalled();
    });

    it('prints token ticket when token module is enabled and printTokenSlip is true', () => {
      printTokenTicket({
        token: '42',
        orderType: 'takeaway',
        customerName: 'Aarav',
        restaurant: restaurantWithToken
      });
      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('042');
    });

    it('prints "Takeaway" instead of "Token: #-" on receipts when token module is turned off', () => {
      printReceiptBrowser({
        restaurant: restaurantWithoutToken,
        order: {
          id: 'ORD-1234',
          type: 'takeaway',
          token: null,
          total: 200
        },
        items: [{ name: 'Burger', qty: 1, price: 200 }],
        taxInfo: { lines: [] },
        staffName: 'Cashier'
      });
      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Takeaway');
      expect(html).not.toContain('Token: #-');
      expect(html).not.toContain('Token: #');
    });

    it('prints "Token: #42" on receipts when token module is turned on and token is present', () => {
      printReceiptBrowser({
        restaurant: restaurantWithToken,
        order: {
          id: 'ORD-1234',
          type: 'takeaway',
          token: '42',
          total: 200
        },
        items: [{ name: 'Burger', qty: 1, price: 200 }],
        taxInfo: { lines: [] },
        staffName: 'Cashier'
      });
      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Token: #42');
    });

    it('prints "Takeaway (Pickup)" on A4 invoices when token module is turned off', () => {
      printInvoiceA4({
        restaurant: restaurantWithoutToken,
        order: {
          id: 'ORD-1234',
          type: 'takeaway',
          token: null,
          total: 200
        },
        items: [{ name: 'Burger', qty: 1, price: 200 }],
        taxInfo: { lines: [] },
        staffName: 'Cashier'
      });
      expect(mockWindowOpen).toHaveBeenCalled();
      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Takeaway (Pickup)');
      expect(html).not.toContain('Token #');
    });

    it('separates base item rate and priced addon charges on browser receipts and A4 invoices', () => {
      const addonItems = [
        {
          name: 'Buffalo Wings',
          qty: 1,
          price: 360,
          selectedModifiers: [{ id: 'mod_mayo', name: 'Mayo', priceAdd: 10 }]
        }
      ];

      printReceiptBrowser({
        restaurant: restaurantWithoutToken,
        order: { id: 'ORD-ADDON-1', type: 'takeaway', total: 360, paymentMethod: 'cash' },
        items: addonItems,
        taxInfo: { lines: [] },
        staffName: 'Cashier',
        paperSize: '80mm'
      });
      const receiptHtml = mockDocumentWrite.mock.calls[0][0];
      expect(receiptHtml).toContain('Buffalo Wings');
      expect(receiptHtml).toContain('350.00');
      expect(receiptHtml).toContain('+ Mayo');
      expect(receiptHtml).toContain('10.00');

      mockDocumentWrite.mockClear();
      printInvoiceA4({
        restaurant: restaurantWithoutToken,
        order: { id: 'ORD-ADDON-1', type: 'takeaway', total: 360, paymentMethod: 'cash' },
        items: addonItems,
        taxInfo: { lines: [] },
        staffName: 'Cashier'
      });
      const invoiceHtml = mockDocumentWrite.mock.calls[0][0];
      expect(invoiceHtml).toContain('Buffalo Wings');
      expect(invoiceHtml).toContain('350.00');
      expect(invoiceHtml).toContain('+ Mayo');
      expect(invoiceHtml).toContain('10.00');
    });

    it('prints clean minimal thermal bill for pickup, unpaid pre-bill, and token slip delivery mode', () => {
      printReceiptBrowser({
        restaurant: restaurantWithToken,
        order: {
          id: 'ORD-PICKUP-99',
          type: 'pickup',
          token: '19',
          subtotal: 200,
          total: 200,
          paymentMethod: 'UNPAID',
        },
        items: [{ name: 'Cold Brew', qty: 1, price: 200 }],
        taxInfo: { lines: [] },
        staffName: 'Sam',
        paperSize: '80mm',
      });

      const pickupHtml = mockDocumentWrite.mock.calls[0][0];
      expect(pickupHtml).toContain('Takeaway · Token: #19');
      expect(pickupHtml).toContain('PRE-BILL · PAYMENT DUE');
      expect(pickupHtml).toContain('Thank you for your order!');
      expect(pickupHtml).not.toContain('Online');

      mockDocumentWrite.mockClear();
      printTokenTicket({
        token: '77',
        orderType: 'delivery',
        customerName: 'Zara',
        restaurant: restaurantWithToken,
      });
      const tokenHtml = mockDocumentWrite.mock.calls[0][0];
      expect(tokenHtml).toContain('077');
      expect(tokenHtml).toContain('Delivery');
    });

    it('rolls zero-base Pick-1 variations into the base item price instead of printing 0.00', () => {
      // Case 1: Identical variation name (LIME -> LIME +20, qty 2) without isVariantAxis (legacy/existing orders)
      const sameNameSplit = splitItemModifiersForBill({
        name: 'LIME',
        qty: 2,
        price: 20,
        selectedModifiers: [{ name: 'LIME', priceAdd: 20 }],
      });
      expect(sameNameSplit.baseUnitPrice).toBe(20);
      expect(sameNameSplit.baseLineAmount).toBe(40);
      expect(sameNameSplit.addons).toEqual([]);

      // Case 2: Different variation name + optional priced add-on (LIME -> MINT LIME +30, Extra Mint +5, qty 2)
      const variantPlusAddon = splitItemModifiersForBill({
        name: 'LIME',
        qty: 2,
        price: 35,
        selectedModifiers: [
          { modifierGroupName: 'VARIATION', name: 'MINT LIME', priceAdd: 30 },
          { modifierGroupName: 'Add-ons', name: 'Extra Mint', priceAdd: 5 },
        ],
      });
      expect(variantPlusAddon.baseUnitPrice).toBe(30);
      expect(variantPlusAddon.baseLineAmount).toBe(60);
      expect(variantPlusAddon.displayName).toBe('LIME [MINT LIME]');
      expect(variantPlusAddon.addons).toEqual([
        { name: 'Add-ons: Extra Mint', unitPrice: 5, lineAmount: 10 },
      ]);

      // Browser receipt & A4 invoice must not show 0.00 for LIME x 2, and browser receipt stays clean without "2 × 20.00" subline
      mockDocumentWrite.mockClear();
      printReceiptBrowser({
        restaurant: restaurantWithoutToken,
        order: { id: 'ORD-LIME-1', type: 'dine-in', tableName: 'P1', total: 40, paymentMethod: 'UNPAID' },
        items: [{ name: 'LIME', qty: 2, price: 20, selectedModifiers: [{ name: 'LIME', priceAdd: 20 }] }],
        taxInfo: { lines: [] },
        staffName: 'Mannu',
        paperSize: '80mm',
      });
      const receiptHtml = mockDocumentWrite.mock.calls[0][0];
      expect(receiptHtml).toContain('LIME');
      expect(receiptHtml).toContain('40.00');
      expect(receiptHtml).not.toContain('2 × 20.00');
      expect(receiptHtml).not.toContain('>0.00<');
      expect(receiptHtml).not.toContain('2 × 0.00');

      mockDocumentWrite.mockClear();
      printInvoiceA4({
        restaurant: restaurantWithoutToken,
        order: { id: 'ORD-LIME-1', type: 'dine-in', tableName: 'P1', total: 40, paymentMethod: 'UNPAID' },
        items: [{ name: 'LIME', qty: 2, price: 20, selectedModifiers: [{ name: 'LIME', priceAdd: 20 }] }],
        taxInfo: { lines: [] },
        staffName: 'Mannu',
      });
      const invoiceHtml = mockDocumentWrite.mock.calls[0][0];
      expect(invoiceHtml).toContain('LIME');
      expect(invoiceHtml).toContain('20.00');
      expect(invoiceHtml).toContain('40.00');
      expect(invoiceHtml).not.toContain('>0.00<');
    });

    it('never double-multiplies or double-prefixes modifiers that already carry baseName & scaled priceAdd (e.g. 2× Full)', () => {
      // Legacy/pre-fix JEERA RICE item: price 260, selectedModifiers: [{ name: '2× Full', baseName: 'Full', qty: 2, priceAdd: 260 }]
      const jeeraSplit = splitItemModifiersForBill({
        name: 'JEERA RICE',
        qty: 1,
        price: 260,
        selectedModifiers: [{ name: '2× Full', baseName: 'Full', qty: 2, priceAdd: 260 }],
      });
      expect(jeeraSplit.baseUnitPrice).toBe(260);
      expect(jeeraSplit.baseLineAmount).toBe(260);
      expect(jeeraSplit.displayName).toBe('JEERA RICE [2× Full]');
      expect(jeeraSplit.addons).toEqual([]);

      // Distinct preparation/type groups (e.g. TIKKA -> PASTE: Half vs MASALA: Half) preserve group name on bill
      const tikkaPaste = splitItemModifiersForBill({
        name: 'TIKKA',
        qty: 1,
        price: 390,
        selectedModifiers: [{ modifierGroupName: 'PASTE', name: 'Half', priceAdd: 390 }],
      });
      expect(tikkaPaste.displayName).toBe('TIKKA [PASTE: Half]');
      expect(tikkaPaste.baseUnitPrice).toBe(390);
      expect(tikkaPaste.addons).toEqual([]);

      // Standard variation item (JEERA RICE, qty 2, price 130, Full) prints inline as "JEERA RICE [Full]" without "@ 130.00 x 2"
      const jeeraClean = splitItemModifiersForBill({
        name: 'JEERA RICE',
        qty: 2,
        price: 130,
        selectedModifiers: [{ name: 'Full', priceAdd: 130, isVariantAxis: true }],
      });
      expect(jeeraClean.displayName).toBe('JEERA RICE [Full]');
      expect(jeeraClean.baseLineAmount).toBe(260);
      expect(jeeraClean.addons).toEqual([]);

      // Add-on with qty 2 and already-scaled priceAdd (e.g. Buffalo Wings 350 + 2× Mayo 20 = 370)
      const scaledAddonSplit = splitItemModifiersForBill({
        name: 'Buffalo Wings',
        qty: 1,
        price: 370,
        selectedModifiers: [{ name: '2× Mayo', baseName: 'Mayo', qty: 2, priceAdd: 20 }],
      });
      expect(scaledAddonSplit.baseUnitPrice).toBe(350);
      expect(scaledAddonSplit.addons).toEqual([{ name: '2× Mayo', unitPrice: 20, lineAmount: 20 }]);
    });

    it('renders unpaid pre-bill, loyalty points, and Firestore Timestamp cleanly on A4 invoices', () => {
      printInvoiceA4({
        restaurant: { name: 'Kiwi & Co', currency: 'INR' },
        order: {
          id: 'ORD-A4-UNPAID',
          type: 'dine-in',
          tableName: 'T3',
          paymentMethod: 'UNPAID',
          pointsDiscount: 50,
          discountAmount: 0,
          total: 450,
          createdAt: { seconds: 1735689600 },
        },
        items: [{ name: 'Pasta <Special>', qty: 2, price: 250 }],
        taxInfo: { lines: [] },
        staffName: 'Sam',
      });

      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('PRE-BILL · PAYMENT PENDING');
      expect(html).not.toContain('PAID - UNPAID');
      expect(html).toContain('Loyalty Points:');
      expect(html).toContain('-INR 50.00');
      expect(html).toContain('500.00'); // Effective subtotal fallback from items
      expect(html).not.toContain('Invalid Date');
      expect(html).toContain('Pasta &lt;Special&gt;');
      expect(html).toContain('Kiwi &amp; Co');
    });

    it('excludes voided items, escapes HTML, and uses subtotal fallback on browser thermal receipts', () => {
      printReceiptBrowser({
        restaurant: { name: 'Kiwi <Test> & Dine', currency: 'INR' },
        order: {
          id: 'ORD-VOID-BILL',
          type: 'takeaway',
          discountAmount: 20,
          total: 180,
          isComplimentary: false,
          paymentMethod: 'cash',
        },
        items: [
          { name: 'Veg Burger & Fries', qty: 1, price: 200 },
          { name: 'Cancelled Shake', qty: 1, price: 150, status: 'void' },
        ],
        taxInfo: { lines: [] },
        staffName: 'Alex',
        paperSize: '80mm',
      });

      const html = mockDocumentWrite.mock.calls[0][0];
      expect(html).toContain('Veg Burger &amp; Fries');
      expect(html).not.toContain('Cancelled Shake');
      expect(html).toContain('200.00'); // Effective subtotal fallback
      expect(html).toContain('Kiwi &lt;Test&gt; &amp; Dine');
    });

    it('triggers ESC/POS drawer kick for split cash payments, skips drawer kick on reprints, and honors receiptConfig flags', () => {
      const rest = {
        name: 'Kiwi Espresso',
        currency: 'INR',
        receiptConfig: {
          headerMessage: 'Fresh Daily Brews',
          showCashier: false,
          showTaxBreakdown: false,
        },
      };
      const orderSplitCash = {
        id: 'ORD-ESC-1',
        type: 'takeaway',
        subtotal: 500,
        total: 525,
        paymentMethod: 'split',
        splitPayments: [
          { method: 'cash', amount: 200 },
          { method: 'upi', amount: 325 },
        ],
        giftCardCode: 'SUMMERPROMO2026VIP',
        giftCardDeduction: 25,
      };
      const items = [{ name: 'Latte', qty: 2, price: 250 }];
      const taxInfo = { lines: [{ label: 'GST (5%)', amount: 25 }] };

      const bytesSplit = compileEscPosReceipt({
        restaurant: rest,
        order: orderSplitCash,
        items,
        taxInfo,
        staffName: 'Sam',
        printerConfig: { paperSize: '58mm', drawerKick: true },
      });
      const strSplit = Array.from(bytesSplit).map(b => String.fromCharCode(b)).join('');
      // Contains ESC p drawer kick pulse: [27, 112, 0, 25, 250]
      expect(Array.from(bytesSplit)).toContain(250);
      expect(strSplit).toContain('Fresh Daily Brews');
      expect(strSplit).not.toContain('Cashier: Sam');
      expect(strSplit).not.toContain('GST (5%)');

      const bytesReprint = compileEscPosReceipt({
        restaurant: rest,
        order: { ...orderSplitCash, isReprint: true },
        items,
        taxInfo,
        staffName: 'Sam',
        printerConfig: { paperSize: '80mm', drawerKick: true },
      });
      // No ESC p drawer kick (byte 250) on reprint
      expect(Array.from(bytesReprint)).not.toContain(250);
    });
  });
});

