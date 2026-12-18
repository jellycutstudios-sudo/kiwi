import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Printer, Bluetooth, Usb, Wifi, Monitor, CheckCircle2, AlertCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  getTerminalReceiptPrinterId,
  setTerminalReceiptPrinterId,
  getTerminalBrowserFallback,
  setTerminalBrowserFallback,
  getHardwarePrinterStatus,
  pairBluetoothPrinter,
  pairSerialPrinter,
  printReceiptSingle,
  printSingleKitchenTicket
} from '../../utils/print';

const STATUS_BADGE = {
  connected: { label: 'Connected', color: '#10b981', bg: 'rgba(16, 185, 129, 0.14)' },
  saved: { label: 'Saved · Tap Connect', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.14)' },
  disconnected: { label: 'Disconnected', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)' },
  network: { label: 'LAN Ready', color: '#3b82f6', bg: 'rgba(59, 130, 246, 0.12)' },
  browser: { label: 'Browser Dialog', color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)' }
};

export default function TerminalPrinterModal({
  isOpen,
  onClose,
  restaurant,
  staffName = 'Cashier'
}) {
  const [selectedReceiptId, setSelectedReceiptId] = useState(() => getTerminalReceiptPrinterId());
  const [browserFallback, setBrowserFallbackState] = useState(() => getTerminalBrowserFallback());
  const [statusTick, setStatusTick] = useState(0);
  const [connectingId, setConnectingId] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedReceiptId(getTerminalReceiptPrinterId());
    setBrowserFallbackState(getTerminalBrowserFallback());
    const handleStatus = () => setStatusTick(t => t + 1);
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('kiwi:printer-status-changed', handleStatus);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('kiwi:printer-status-changed', handleStatus);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const printers = restaurant?.peripheralConfig?.printers ?? [];
  const receiptPrinters = printers.filter(p => p.type === 'receipt');

  const handleConnectHardware = async (printer, statusKey = 'disconnected') => {
    setConnectingId(printer.id || printer.name);
    try {
      if (printer.mode === 'bluetooth') {
        await pairBluetoothPrinter(printer, { trySilentFirst: statusKey !== 'connected' });
      } else if (printer.mode === 'serial') {
        await pairSerialPrinter(printer);
      }
      setStatusTick(t => t + 1);
    } finally {
      setConnectingId(null);
    }
  };

  const handleTestPrint = async (printer = null) => {
    const testOrder = {
      id: `TEST-${Math.floor(1000 + Math.random() * 9000)}`,
      type: printer?.type === 'kitchen' ? 'dine-in' : 'takeaway',
      tableName: 'T1',
      token: '99',
      subtotal: 120,
      total: 120,
      paymentMethod: 'cash'
    };
    const testItems = [
      { id: 'test-1', name: 'Sample Masala Chai', qty: 2, price: 60 }
    ];
    if (printer?.type === 'kitchen') {
      await printSingleKitchenTicket({
        restaurant,
        order: testOrder,
        items: testItems,
        staffName,
        printerId: printer.id
      });
    } else {
      await printReceiptSingle({
        restaurant,
        order: testOrder,
        items: testItems,
        staffName,
        printer
      });
    }
    if (!printer || printer.mode === 'browser' || getTerminalBrowserFallback()) {
      toast.success(`Test print sent${printer ? ` to ${printer.name}` : ''}`, { id: 'test-print' });
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Terminal Printers"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        backgroundColor: 'var(--scrim)',
        backdropFilter: 'blur(6px)',
        WebkitBackdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        boxSizing: 'border-box'
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '20px',
          width: '100%',
          maxWidth: '520px',
          maxHeight: 'min(90vh, 720px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.32)'
        }}
      >
        {/* Header */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '16px 20px',
          borderBottom: '1px solid var(--color-separator)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={{
              width: 38,
              height: 38,
              borderRadius: 11,
              background: 'rgba(59, 130, 246, 0.14)',
              color: '#3b82f6',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}>
              <Printer size={19} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: 'var(--color-label)' }}>
                This Device&apos;s Printers
              </h3>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--color-label-secondary)' }}>
                Connect hardware or switch local printer without changing outlet settings
              </p>
            </div>
          </div>
          <button
            type="button"
            className="modal-close-touch"
            onClick={onClose}
            aria-label="Close Terminal Printers"
          >
            <X size={20} strokeWidth={2.4} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Device Receipt Printer Selector */}
          {receiptPrinters.length > 0 && (
            <div style={{
              padding: '12px 14px',
              borderRadius: 12,
              background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-separator)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8
            }}>
              <label htmlFor="cashier-terminal-printer-select" style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--color-label)' }}>
                Cashier Receipt Printer (This Screen Only)
              </label>
              <select
                id="cashier-terminal-printer-select"
                className="form-select"
                value={selectedReceiptId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedReceiptId(val);
                  setTerminalReceiptPrinterId(val);
                  toast.success(
                    val === 'none'
                      ? 'Auto-receipt disabled on this device'
                      : val
                        ? 'Bound selected receipt printer to this device'
                        : 'Using outlet default receipt printer'
                  );
                }}
              >
                <option value="">Auto (Default Outlet Printer)</option>
                {receiptPrinters.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}{p.ipAddress ? ` (${p.ipAddress})` : ''}
                  </option>
                ))}
                <option value="none">None (Waiter / No Auto-Print)</option>
              </select>
            </div>
          )}

          {/* Browser Print Fallback Toggle */}
          {receiptPrinters.some(p => p.mode !== 'browser') && (
            <label
              htmlFor="cashier-browser-fallback-toggle"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '11px 14px',
                borderRadius: 12,
                background: browserFallback ? 'rgba(245, 158, 11, 0.1)' : 'var(--color-bg-secondary)',
                border: `1px solid ${browserFallback ? 'rgba(245, 158, 11, 0.35)' : 'var(--color-separator)'}`,
                cursor: 'pointer'
              }}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label)' }}>
                  Temporary Browser Print Fallback
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                  Print receipts via OS/Browser dialog on this device if Bluetooth or USB fails mid-shift
                </div>
              </div>
              <input
                id="cashier-browser-fallback-toggle"
                type="checkbox"
                checked={browserFallback}
                onChange={(e) => {
                  const next = e.target.checked;
                  setBrowserFallbackState(next);
                  setTerminalBrowserFallback(next);
                  toast.success(next ? 'Browser receipt fallback enabled on this device' : 'Restored direct thermal printer');
                }}
                style={{ width: 20, height: 20, cursor: 'pointer', flexShrink: 0 }}
              />
            </label>
          )}

          {/* Configured Printers List */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 11.5, fontWeight: 750, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-label-secondary)' }}>
              Outlet Printers ({printers.length})
            </div>

            {printers.length === 0 ? (
              <div style={{
                padding: '16px',
                borderRadius: 12,
                border: '1px dashed var(--color-separator)',
                background: 'var(--color-bg-secondary)',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 8
              }}>
                <Monitor size={24} color="var(--color-label-tertiary)" />
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-label)' }}>
                  Using Default Browser Print
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-label-secondary)' }}>
                  Ask an Admin to add dedicated Bluetooth, USB, or LAN printers in Settings → Kitchen &amp; Printers.
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleTestPrint(null)}
                  style={{ marginTop: 4 }}
                >
                  Test Browser Print
                </button>
              </div>
            ) : (
              printers.map((printer, idx) => {
                // Depend on statusTick so live status re-evaluates cleanly
                void statusTick;
                const statusKey = getHardwarePrinterStatus(printer);
                const badge = STATUS_BADGE[statusKey] || STATUS_BADGE.disconnected;
                const isHardware = printer.mode === 'bluetooth' || printer.mode === 'serial';
                const ModeIcon = printer.mode === 'bluetooth'
                  ? Bluetooth
                  : printer.mode === 'serial'
                    ? Usb
                    : printer.mode === 'network'
                      ? Wifi
                      : Monitor;
                const isConnecting = connectingId === (printer.id || printer.name);

                return (
                  <div
                    key={printer.id || idx}
                    style={{
                      padding: '12px 14px',
                      borderRadius: 12,
                      background: 'var(--color-bg-secondary)',
                      border: '1px solid var(--color-separator)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 10
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <div style={{
                        width: 34,
                        height: 34,
                        borderRadius: 10,
                        background: badge.bg,
                        color: badge.color,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0
                      }}>
                        <ModeIcon size={16} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 13.5, fontWeight: 750, color: 'var(--color-label)' }}>
                            {printer.name}
                          </span>
                          <span style={{
                            fontSize: 10,
                            fontWeight: 700,
                            padding: '2px 7px',
                            borderRadius: 999,
                            background: badge.bg,
                            color: badge.color,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}>
                            {statusKey === 'connected' ? <CheckCircle2 size={10} /> : (statusKey === 'disconnected' || statusKey === 'saved') ? <AlertCircle size={10} /> : null}
                            {badge.label}
                          </span>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--color-label-secondary)', marginTop: 2 }}>
                          {printer.type === 'kitchen' ? 'Kitchen KOT' : 'Receipt'} · {printer.paperSize || '80mm'} · {printer.mode === 'bluetooth' ? 'Bluetooth' : printer.mode === 'serial' ? 'USB Serial' : printer.mode === 'network' ? `LAN ${printer.ipAddress || ''}` : 'Browser'}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      {isHardware && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={isConnecting}
                          onClick={() => handleConnectHardware(printer, statusKey)}
                          style={{ minHeight: 34, padding: '0 11px', fontSize: 12, fontWeight: 700 }}
                        >
                          {isConnecting ? 'Connecting...' : statusKey === 'connected' ? 'Switch / Pair' : 'Connect'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleTestPrint(printer)}
                        style={{ minHeight: 34, padding: '0 11px', fontSize: 12, fontWeight: 600 }}
                      >
                        Test Print
                      </button>
                    </div>
                  </div>
                );
              })
            )}
            {printers.some(p => p.mode === 'bluetooth' && getHardwarePrinterStatus(p) !== 'connected') && (
              <div style={{
                marginTop: 4,
                padding: '10px 12px',
                borderRadius: 10,
                background: 'rgba(59, 130, 246, 0.08)',
                border: '1px solid rgba(59, 130, 246, 0.22)',
                fontSize: 11.5,
                lineHeight: 1.45,
                color: 'var(--color-label-secondary)'
              }}>
                <strong style={{ color: 'var(--color-label)' }}>Auto-connect &amp; Windows Bluetooth tip:</strong>{' '}
                Standard Chrome clears BLE pairing on reloads unless{' '}
                <code style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'var(--surface-2)' }}>
                  chrome://flags/#enable-web-bluetooth-new-permissions-backend
                </code>{' '}
                is <strong>Enabled</strong>. On Windows, Classic Bluetooth printers mapped to a COM port work via <strong>USB / Serial COM</strong> mode instead of Bluetooth.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
