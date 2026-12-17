// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  compileEscPosReceipt,
  compileEscPosVoidTicket,
  printKitchenVoidTicket,
  computeDeltaKotItems,
  toEscPosSafeText,
  pairSerialPrinter,
  pairBluetoothPrinter,
  printReceiptSingle,
  getSavedPrinterHardwareInfo,
  autoConnectCashierPrinters
} from '../utils/print';

describe('Thermal Print Reliability & Reconnect Persistence', () => {
  let memStore = {};
  const mockLocalStorage = {
    getItem: (k) => (k in memStore ? memStore[k] : null),
    setItem: (k, v) => { memStore[k] = String(v); },
    removeItem: (k) => { delete memStore[k]; },
    clear: () => { memStore = {}; }
  };

  beforeEach(() => {
    memStore = {};
    vi.restoreAllMocks();
    Object.defineProperty(window, 'localStorage', { value: mockLocalStorage, configurable: true });
    vi.stubGlobal('localStorage', mockLocalStorage);
  });

  it('transliterates ₹ to Rs. before column slicing so ESC/POS receipt rows stay aligned', () => {
    expect(toEscPosSafeText('Chai ₹20')).toBe('Chai Rs.20');
    const bytes = compileEscPosReceipt({
      restaurant: { name: 'Cafe', address: '123 Long Market Road, Bandra West, Mumbai 400050' },
      order: { id: 'ORD-1', type: 'takeaway', total: 20, paymentMethod: 'cash' },
      items: [{ id: 'i1', name: 'Special ₹20 Masala Chai Deluxe Name', price: 20, qty: 1 }],
      printerConfig: { paperSize: '58mm' }
    });
    const text = String.fromCharCode(...bytes);
    expect(text).toContain('Rs.20');
    expect(text).not.toContain('?');
  });

  it('renders Zomato/Swiggy channel label in compileEscPosVoidTicket and routes browser kitchen voids', () => {
    const voidBytes = compileEscPosVoidTicket({
      restaurant: { id: 'r1', name: 'Kitchen' },
      order: { id: 'ORD-Z9', type: 'online', source: 'zomato', externalOrderId: '4821' },
      items: [{ id: 'i1', name: 'Butter Chicken', qty: 1 }],
      reason: 'Customer Cancelled',
      staffName: 'Cashier',
      managerName: 'Admin',
      printerConfig: { paperSize: '80mm', name: 'Main Kitchen' }
    });
    const decoded = String.fromCharCode(...voidBytes);
    expect(decoded).toContain('ZOMATO #4821');
    expect(decoded).not.toContain('Takeaway');

    const mockWrite = vi.fn();
    const mockOpen = vi.fn(() => ({
      document: { write: mockWrite, close: vi.fn() },
      addEventListener: vi.fn(),
      focus: vi.fn(),
      print: vi.fn(),
      close: vi.fn()
    }));
    vi.stubGlobal('open', mockOpen);

    printKitchenVoidTicket({
      restaurant: {
        id: 'r1',
        kitchenConfig: { mode: 'printer_only' },
        peripheralConfig: { printers: [{ id: 'k1', name: 'Browser KOT', type: 'kitchen', mode: 'browser' }] }
      },
      order: { id: 'ORD-S1', type: 'online', source: 'swiggy', externalOrderId: '9104' },
      items: [{ id: 'i1', name: 'Biryani', qty: 1 }],
      reason: 'Mistake'
    });
    expect(mockOpen).toHaveBeenCalled();
    expect(mockWrite.mock.calls[0][0]).toContain('[CANCEL] Biryani');
  });

  it('differentiates identical items with distinct itemNote/notes in computeDeltaKotItems', () => {
    const previousItems = [
      { id: 'i1', name: 'Paneer Tikka', qty: 1, itemNote: 'no onion' }
    ];
    const currentItems = [
      { id: 'i1', name: 'Paneer Tikka', qty: 1, itemNote: 'no onion' },
      { id: 'i1', name: 'Paneer Tikka', qty: 1, itemNote: 'extra spicy' }
    ];
    const delta = computeDeltaKotItems(currentItems, previousItems);
    expect(delta).toHaveLength(1);
    expect(delta[0].itemNote).toBe('extra spicy');
  });

  it('persists Serial USB hardware IDs and silently reuses navigator.serial.getPorts() across reloads', async () => {
    const writes = [];
    const mockPort = {
      writable: {
        getWriter: () => ({
          write: async (buf) => writes.push(buf),
          releaseLock: vi.fn()
        })
      },
      open: vi.fn(async () => {}),
      getInfo: () => ({ usbVendorId: 0x04b8, usbProductId: 0x0e15 }),
      addEventListener: vi.fn()
    };
    const requestPortMock = vi.fn(async () => mockPort);
    const getPortsMock = vi.fn(async () => [mockPort]);

    vi.stubGlobal('navigator', {
      ...navigator,
      serial: { requestPort: requestPortMock, getPorts: getPortsMock }
    });

    const printer = { id: 'usb-receipt-1', name: 'Epson USB', type: 'receipt', mode: 'serial', baudRate: 115200 };
    await pairSerialPrinter(printer);
    expect(requestPortMock).toHaveBeenCalledTimes(1);
    expect(getSavedPrinterHardwareInfo(printer)).toMatchObject({
      mode: 'serial',
      usbVendorId: 0x04b8,
      usbProductId: 0x0e15,
      baudRate: 115200
    });

    // Clear requestPort spy and print using a fresh printer config (simulating authorized getPorts after update)
    requestPortMock.mockClear();
    const secondPrinter = { id: 'usb-receipt-2', name: 'Epson USB 2', type: 'receipt', mode: 'serial', baudRate: 38400 };
    await printReceiptSingle({
      restaurant: { name: 'Test Cafe' },
      order: { id: 'ORD-S', type: 'takeaway', total: 100, paymentMethod: 'cash' },
      items: [{ name: 'Tea', price: 100, qty: 1 }],
      printer: secondPrinter
    });
    // Wait for queued async _serialPrintChain tick
    await new Promise(r => setTimeout(r, 30));

    expect(getPortsMock).toHaveBeenCalled();
    expect(requestPortMock).not.toHaveBeenCalled();
    expect(writes.length).toBeGreaterThan(0);
  });

  it('persists Bluetooth device metadata and restores via navigator.bluetooth.getDevices() silently', async () => {
    const writtenChunks = [];
    const mockChar = {
      properties: { writeWithoutResponse: true, write: false },
      writeValueWithoutResponse: vi.fn(async (chunk) => writtenChunks.push(chunk))
    };
    const mockDevice = {
      id: 'ble-dev-42',
      name: 'MPT-II Printer',
      addEventListener: vi.fn(),
      gatt: {
        connected: false,
        connect: vi.fn(async () => ({
          getPrimaryService: vi.fn(async () => ({
            getCharacteristics: vi.fn(async () => [mockChar])
          })),
          getPrimaryServices: vi.fn(async () => [{ getCharacteristics: vi.fn(async () => [mockChar]) }])
        }))
      }
    };

    const requestDeviceMock = vi.fn(async () => mockDevice);
    const getDevicesMock = vi.fn(async () => [mockDevice]);
    vi.stubGlobal('navigator', {
      ...navigator,
      bluetooth: { requestDevice: requestDeviceMock, getDevices: getDevicesMock }
    });

    const blePrinter = { id: 'ble-kot-1', name: 'MPT-II Printer', type: 'kitchen', mode: 'bluetooth' };
    await pairBluetoothPrinter(blePrinter);
    expect(requestDeviceMock).toHaveBeenCalledTimes(1);
    expect(getSavedPrinterHardwareInfo(blePrinter)).toMatchObject({
      mode: 'bluetooth',
      deviceId: 'ble-dev-42',
      deviceName: 'MPT-II Printer'
    });

    // Simulate reload: pair under another key? No, simulate fresh lookup matching saved deviceName/single authorized device
    requestDeviceMock.mockClear();
    mockDevice.gatt.connected = false;
    const restoredPrinter = { id: 'ble-kot-reloaded', name: 'MPT-II Printer', type: 'kitchen', mode: 'bluetooth' };
    await printReceiptSingle({
      restaurant: { name: 'Test Cafe' },
      order: { id: 'ORD-B', type: 'takeaway', total: 50, paymentMethod: 'cash' },
      items: [{ name: 'Coffee', price: 50, qty: 1 }],
      printer: restoredPrinter
    });
    await new Promise(r => setTimeout(r, 80));

    expect(getDevicesMock).toHaveBeenCalled();
    expect(requestDeviceMock).not.toHaveBeenCalled();
    expect(writtenChunks.length).toBeGreaterThan(0);
  });

  it('autoConnectCashierPrinters wakes BLE via watchAdvertisements or emits 1-tap reconnect when blocked', async () => {
    const mockChar = {
      properties: { writeWithoutResponse: true, write: false },
      writeValueWithoutResponse: vi.fn(async () => {})
    };
    const listeners = {};
    let connectAttempts = 0;
    const mockDevice = {
      id: 'ble-cashier-9',
      name: 'Cashier-58mm',
      addEventListener: vi.fn((ev, cb) => { listeners[ev] = cb; }),
      watchAdvertisements: vi.fn(async () => {
        setTimeout(() => listeners.advertisementreceived?.({}), 5);
      }),
      gatt: {
        connected: false,
        connect: vi.fn(async () => {
          connectAttempts += 1;
          if (connectAttempts === 1) throw new Error('Device asleep until advertisement');
          return {
            getPrimaryService: vi.fn(async () => ({
              getCharacteristics: vi.fn(async () => [mockChar])
            })),
            getPrimaryServices: vi.fn(async () => [{ getCharacteristics: vi.fn(async () => [mockChar]) }])
          };
        })
      }
    };

    vi.stubGlobal('navigator', {
      ...navigator,
      bluetooth: {
        requestDevice: vi.fn(async () => mockDevice),
        getDevices: vi.fn(async () => [mockDevice])
      }
    });

    const restaurant = {
      id: 'rest-ble',
      peripheralConfig: {
        printers: [{ id: 'cashier-ble-1', name: 'Cashier-58mm', type: 'receipt', mode: 'bluetooth' }]
      }
    };

    const res1 = await autoConnectCashierPrinters(restaurant);
    expect(mockDevice.watchAdvertisements).toHaveBeenCalledTimes(1);
    expect(res1.connected).toContain('cashier-ble-1');
    expect(res1.needsReconnect).toHaveLength(0);

    // If browser returns [] after restart for a pinned printer, emit 1-tap Connect Printer event
    localStorage.setItem('dineos_terminal_receipt_printer_id', 'cashier-ble-2');
    const dispatched = [];
    const onNeedReconnect = (e) => dispatched.push(e.detail);
    window.addEventListener('kiwi:printer-reconnect-needed', onNeedReconnect);

    vi.stubGlobal('navigator', {
      ...navigator,
      bluetooth: { requestDevice: vi.fn(), getDevices: vi.fn(async () => []) }
    });

    const res2 = await autoConnectCashierPrinters({
      id: 'rest-ble',
      peripheralConfig: {
        printers: [{ id: 'cashier-ble-2', name: 'Cashier-BT-New', type: 'receipt', mode: 'bluetooth' }]
      }
    });
    window.removeEventListener('kiwi:printer-reconnect-needed', onNeedReconnect);

    expect(res2.needsReconnect).toHaveLength(1);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].mode).toBe('bluetooth');
  });
});
