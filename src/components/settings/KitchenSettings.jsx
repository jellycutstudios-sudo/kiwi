import { useState } from 'react';
import { ChefHat, Printer, Monitor, Zap, Plus, X, RotateCcw, ExternalLink } from 'lucide-react';
import toast from 'react-hot-toast';
import { printSingleKitchenTicket } from '../../utils/print';
import { getKitchenStations, DEFAULT_KITCHEN_STATIONS, SUGGESTED_KITCHEN_STATIONS } from '../../utils/stations';
import ToggleSwitch from '../shared/ToggleSwitch';

export default function KitchenSettings({ settings, updateField, onOpenPrinters }) {
  const [newStationInput, setNewStationInput] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const kitchenConfig = settings?.kitchenConfig || {};
  const currentMode = kitchenConfig.mode || (
    settings?.businessType === 'bill_only'
      ? 'disabled'
      : (settings?.modes?.includes('kds') ? 'both' : 'disabled')
  );
  const paperSize = kitchenConfig.paperSize || '80mm';
  const ticketTitle = kitchenConfig.ticketTitle ?? 'KITCHEN TICKET (KOT)';
  const stationName = kitchenConfig.stationName ?? 'Main Kitchen';
  const soundBuzzer = kitchenConfig.soundBuzzer ?? true;
  const autoPrintOnDineIn = kitchenConfig.autoPrintOnDineIn ?? true;
  const autoPrintOnQuickPay = kitchenConfig.autoPrintOnQuickPay ?? true;
  const autoPrintOnOnlineOrder = kitchenConfig.autoPrintOnOnlineOrder ?? true;
  const highlightNotes = kitchenConfig.highlightNotes ?? true;

  const activeStations = getKitchenStations(settings);
  const availableSuggestions = SUGGESTED_KITCHEN_STATIONS.filter(
    sugg => !activeStations.some(s => s.toLowerCase() === sugg.toLowerCase())
  );

  const handleAddStation = (rawName) => {
    const clean = (rawName || '').trim();
    if (!clean) return;
    if (activeStations.some(s => s.toLowerCase() === clean.toLowerCase())) {
      toast.error(`Station "${clean}" already exists`);
      return;
    }
    const updated = [...activeStations, clean];
    updateField('kitchenConfig.stations', updated);
    setNewStationInput('');
    toast.success(`Added kitchen station "${clean}"`);
  };

  const handleRemoveStation = (stationToRemove) => {
    if (activeStations.length <= 1) {
      toast.error('You must keep at least one station');
      return;
    }
    const updated = activeStations.filter(s => s !== stationToRemove);
    updateField('kitchenConfig.stations', updated);
    toast.success(`Removed "${stationToRemove}"`);
  };

  const handleResetStations = () => {
    updateField('kitchenConfig.stations', [...DEFAULT_KITCHEN_STATIONS]);
    toast.success('Reset stations to defaults');
  };

  const handleModeSelect = (modeKey) => {
    updateField('kitchenConfig.mode', modeKey);
    const currentModes = settings?.modes ?? [];
    if (modeKey === 'display_only' || modeKey === 'both') {
      if (!currentModes.includes('kds')) {
        updateField('modes', [...currentModes, 'kds']);
      }
    } else if (modeKey === 'disabled') {
      if (currentModes.includes('kds')) {
        updateField('modes', currentModes.filter(m => m !== 'kds'));
      }
    }
    toast.success(`Kitchen workflow updated to: ${
      modeKey === 'both' ? 'Both (Display & Thermal 3" Print)' :
      modeKey === 'display_only' ? 'Display Screen Only (KDS)' :
      modeKey === 'printer_only' ? 'Thermal 3" Printer Only (KOT)' : 'Disabled'
    }`);
  };

  const handleTestKitchenPrint = () => {
    toast.success('Sending test 3-inch kitchen ticket to printer...');
    const testOrder = {
      id: 'KOT-' + Math.floor(1000 + Math.random() * 9000),
      type: 'dine-in',
      tableName: 'Table 5 (Patio)',
      token: '48',
      customerName: 'Alex M.',
      note: 'EXTRA CRISPY FRIES, NO ONIONS ON BURGER please!',
      staffName: 'Sam (Waiter)'
    };
    const testItems = [
      {
        name: 'Smokehouse BBQ Burger',
        qty: 2,
        selectedModifiers: [{ name: 'Medium Well' }, { name: 'Extra Cheddar' }]
      },
      {
        name: 'Truffle Parmesan Fries',
        qty: 1,
        selectedModifiers: [{ name: 'Garlic Aioli Dip' }]
      },
      {
        name: 'Fresh Mint Lime Soda',
        qty: 2
      }
    ];

    printSingleKitchenTicket({
      restaurant: settings,
      order: testOrder,
      items: testItems,
      staffName: 'Sam (Waiter)'
    });
  };

  const isThermalActive = currentMode === 'printer_only' || currentMode === 'both';
  const isScreenActive = currentMode === 'display_only' || currentMode === 'both';
  const allPrinters = settings?.peripheralConfig?.printers ?? [];
  const kitchenPrinters = allPrinters.filter(p => p.type === 'kitchen');

  const getAssignedPrinterForStation = (station) => {
    const lower = station.toLowerCase();
    const explicit = kitchenPrinters.find(p =>
      Array.isArray(p.stations) && p.stations.some(s => String(s).trim().toLowerCase() === lower)
    );
    return explicit?.id || '';
  };

  const handleAssignStationPrinter = (station, targetPrinterId) => {
    const lower = station.toLowerCase();
    const updatedPrinters = allPrinters.map(p => {
      if (p.type !== 'kitchen') return p;
      const cleanedStations = (p.stations || []).filter(s => String(s).trim().toLowerCase() !== lower);
      if (targetPrinterId && p.id === targetPrinterId) {
        return { ...p, stations: [...cleanedStations, station] };
      }
      return { ...p, stations: cleanedStations };
    });
    updateField('peripheralConfig.printers', updatedPrinters);
    const matched = kitchenPrinters.find(p => p.id === targetPrinterId);
    toast.success(matched ? `${station} → ${matched.name}` : `${station} set to All / Default printers`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', maxWidth: 820 }}>
      {/* Main Settings Card */}
      <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ChefHat size={18} color="var(--color-accent)" />
            <h3 className="text-title3" style={{ margin: 0 }}>Kitchen & KOT Routing</h3>
          </div>
          {isThermalActive && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowPreview(prev => !prev)}
                style={{ height: '32px', fontSize: '12px' }}
              >
                {showPreview ? 'Hide Slip' : 'Preview Slip'}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleTestKitchenPrint}
                style={{ display: 'flex', alignItems: 'center', gap: '6px', height: '32px', fontSize: '12px' }}
              >
                <Printer size={14} /> Test Print
              </button>
            </div>
          )}
        </div>

        {/* Mode Selector Cards (Balanced 2x2 Grid) */}
        <div>
          <label className="form-label" style={{ marginBottom: '8px', display: 'block' }}>
            Routing Mode
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px' }}>
            {[
              { key: 'both', label: 'Screen + Printer', desc: 'KDS + 80mm KOT', Icon: Zap },
              { key: 'display_only', label: 'Screen Only', desc: 'KDS tablets (/kds)', Icon: Monitor },
              { key: 'printer_only', label: 'Printer Only', desc: 'Thermal KOTs only', Icon: Printer },
              { key: 'disabled', label: 'No Kitchen', desc: 'Direct billing', Icon: X },
            ].map(({ key, label, desc, Icon }) => {
              const active = currentMode === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleModeSelect(key)}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-md)',
                    border: active ? '2px solid var(--color-accent)' : '1px solid var(--color-separator)',
                    background: active ? 'var(--color-accent-light)' : 'var(--color-bg-secondary)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    minWidth: 0,
                    transition: 'all 0.15s ease'
                  }}
                >
                  <div style={{
                    width: 30,
                    height: 30,
                    borderRadius: 'var(--radius-sm)',
                    background: active ? 'var(--color-accent)' : 'var(--color-bg-tertiary)',
                    color: active ? '#fff' : 'var(--color-label-secondary)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <Icon size={15} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 'var(--weight-bold)', fontSize: '12.5px', color: 'var(--color-label-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {label}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--color-label-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Thermal 3" Printer Detailed Settings (Only visible if printer is used) */}
        {isThermalActive && (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-3)',
            borderTop: '1px solid var(--color-separator)',
            paddingTop: 'var(--space-4)'
          }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 'var(--space-3)' }}>
              <div className="form-group">
                <label className="form-label">Paper Size</label>
                <select
                  className="form-select"
                  value={paperSize}
                  onChange={e => updateField('kitchenConfig.paperSize', e.target.value)}
                >
                  <option value="80mm">80mm (3-Inch)</option>
                  <option value="58mm">58mm (2-Inch)</option>
                </select>
              </div>

              <div className="form-group">
                <label className="form-label">Default Pass</label>
                <input
                  className="form-input"
                  placeholder="Main Kitchen"
                  value={stationName}
                  onChange={e => updateField('kitchenConfig.stationName', e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="form-label">Ticket Title</label>
                <input
                  className="form-input"
                  placeholder="KITCHEN TICKET (KOT)"
                  value={ticketTitle}
                  onChange={e => updateField('kitchenConfig.ticketTitle', e.target.value)}
                />
              </div>
            </div>

            {/* Auto Print Triggers & Sound (Compact 2-Col Grid) */}
            <div style={{
              background: 'var(--color-bg-secondary)',
              padding: 'var(--space-3)',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-separator)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '8px 18px'
            }}>
              {[
                { id: 'toggle-print-dine-in', label: 'Dine-In KOT', checked: autoPrintOnDineIn, field: 'kitchenConfig.autoPrintOnDineIn' },
                { id: 'toggle-print-quick-pay', label: 'Takeaway / Quick Pay', checked: autoPrintOnQuickPay, field: 'kitchenConfig.autoPrintOnQuickPay' },
                { id: 'toggle-print-online', label: 'Online Orders', checked: autoPrintOnOnlineOrder, field: 'kitchenConfig.autoPrintOnOnlineOrder' },
                { id: 'toggle-kitchen-buzzer', label: 'Printer Buzzer', checked: soundBuzzer, field: 'kitchenConfig.soundBuzzer' },
                { id: 'toggle-highlight-notes', label: 'Highlight Notes', checked: highlightNotes, field: 'kitchenConfig.highlightNotes' },
              ].map(t => (
                <div key={t.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 0', gap: 10 }}>
                  <span style={{ fontSize: '12.5px', fontWeight: 'var(--weight-medium)' }}>{t.label}</span>
                  <ToggleSwitch
                    id={t.id}
                    size="sm"
                    checked={t.checked}
                    onChange={e => updateField(t.field, e.target.checked)}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Kitchen Stations, Screens & Printers Routing */}
        {currentMode !== 'disabled' && (
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-3)',
            borderTop: '1px solid var(--color-separator)',
            paddingTop: 'var(--space-4)'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '13px', fontWeight: 'var(--weight-bold)', color: 'var(--color-label-primary)' }}>
                Stations, Screens & Printers
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {isThermalActive && onOpenPrinters && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onOpenPrinters()}
                    style={{ fontSize: '11.5px', padding: '3px 10px', height: '28px', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                  >
                    <Printer size={12} /> Manage Printers ({kitchenPrinters.length})
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleResetStations}
                  style={{ fontSize: '11.5px', color: 'var(--color-label-tertiary)', padding: '2px 8px', height: 'auto' }}
                  title="Restore default stations"
                >
                  <RotateCcw size={12} style={{ marginRight: 4 }} /> Reset
                </button>
              </div>
            </div>

            {/* Station Routing Rows */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {activeStations.map(station => {
                const assignedPrinterId = getAssignedPrinterForStation(station);
                return (
                  <div
                    key={station}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '8px',
                      padding: '8px 10px',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-bg-secondary)',
                      border: '1px solid var(--color-separator)'
                    }}
                  >
                    <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-label-primary)', minWidth: 96 }}>
                      {station}
                    </span>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginLeft: 'auto' }}>
                      {isScreenActive && (
                        <a
                          href={`/kds?station=${encodeURIComponent(station)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-ghost btn-sm"
                          style={{
                            height: '28px',
                            padding: '0 8px',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            color: 'var(--color-accent)',
                            background: 'var(--color-accent-light)',
                            borderRadius: '7px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            textDecoration: 'none'
                          }}
                          title={`Open ${station} KDS Screen (/kds?station=${station})`}
                        >
                          <Monitor size={12} />
                          <span>Screen</span>
                          <ExternalLink size={10} />
                        </a>
                      )}

                      {isThermalActive && (
                        kitchenPrinters.length > 0 ? (
                          <select
                            className="form-select"
                            value={assignedPrinterId}
                            onChange={e => handleAssignStationPrinter(station, e.target.value)}
                            style={{ height: '28px', fontSize: '11.5px', padding: '0 8px', width: 'auto', minWidth: 145 }}
                            title={`Assign thermal printer for ${station}`}
                          >
                            <option value="">All / Default Printer</option>
                            {kitchenPrinters.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.name}{p.ipAddress ? ` (${p.ipAddress})` : ''}
                              </option>
                            ))}
                          </select>
                        ) : onOpenPrinters ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => onOpenPrinters(station)}
                            style={{
                              height: '28px',
                              padding: '0 8px',
                              fontSize: '11.5px',
                              fontWeight: 600,
                              color: 'var(--color-label-secondary)',
                              border: '1px dashed var(--color-separator)',
                              borderRadius: '7px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4
                            }}
                          >
                            <Plus size={11} /> Add Printer
                          </button>
                        ) : null
                      )}

                      {activeStations.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleRemoveStation(station)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            padding: '4px',
                            display: 'flex',
                            alignItems: 'center',
                            color: 'var(--color-label-tertiary)',
                            lineHeight: 1
                          }}
                          title={`Remove ${station}`}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Input to add custom station */}
            <div style={{ display: 'flex', gap: '8px', marginTop: 4 }}>
              <input
                className="form-input"
                style={{ height: '36px', fontSize: '13px' }}
                placeholder="Add custom station (e.g. Pizza Oven, Sushi Bar)..."
                value={newStationInput}
                onChange={e => setNewStationInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddStation(newStationInput);
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handleAddStation(newStationInput)}
                style={{ flexShrink: 0, height: '36px', display: 'flex', alignItems: 'center', gap: '4px' }}
              >
                <Plus size={14} /> Add Station
              </button>
            </div>

            {/* Suggestions */}
            {availableSuggestions.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: 2 }}>
                <span style={{ fontSize: '11px', color: 'var(--color-label-tertiary)', fontWeight: 500 }}>
                  Suggestions:
                </span>
                {availableSuggestions.slice(0, 5).map(sugg => (
                  <button
                    key={sugg}
                    type="button"
                    onClick={() => handleAddStation(sugg)}
                    style={{
                      border: '1px dashed var(--color-separator)',
                      background: 'transparent',
                      borderRadius: '12px',
                      padding: '2px 8px',
                      fontSize: '11px',
                      color: 'var(--color-accent)',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px'
                    }}
                  >
                    <Plus size={10} /> {sugg}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Optional Collapsible KOT Slip Preview */}
      {isThermalActive && showPreview && (
        <div className="card card-padded" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', background: 'var(--color-bg-secondary)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '13px', fontWeight: 'var(--weight-bold)' }}>
              {paperSize === '80mm' ? '80mm (3-Inch)' : '58mm (2-Inch)'} KOT Preview
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowPreview(false)}
              style={{ height: '26px', padding: '0 8px', fontSize: '12px' }}
            >
              Close
            </button>
          </div>
          <div style={{
            background: '#fff',
            color: '#111',
            borderRadius: '4px',
            padding: paperSize === '58mm' ? '14px 10px' : '20px 16px',
            fontFamily: '"Courier New", Courier, monospace',
            fontSize: paperSize === '58mm' ? '11px' : '13px',
            boxShadow: '0 4px 14px rgba(0,0,0,0.1)',
            maxWidth: paperSize === '58mm' ? '240px' : '320px',
            margin: '0 auto',
            width: '100%',
            lineHeight: 1.3
          }}>
            <div style={{ textAlign: 'center', fontWeight: 'bold', fontSize: paperSize === '58mm' ? '14px' : '18px', letterSpacing: '-0.5px' }}>
              {ticketTitle || 'KITCHEN TICKET'}
            </div>
            <div style={{ textAlign: 'center', fontWeight: 'bold', fontSize: paperSize === '58mm' ? '11px' : '13px', marginTop: '2px', color: '#444' }}>
              Station: {stationName || 'Main Kitchen'}
            </div>
            <div style={{ borderTop: '1.5px dashed #333', margin: '8px 0' }} />

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <span style={{ fontSize: paperSize === '58mm' ? '13px' : '16px', fontWeight: 900 }}>
                Table: Table 5 (Patio)
              </span>
              <span style={{ fontSize: '11px', fontWeight: 'bold', color: '#555' }}>
                Token #48
              </span>
            </div>
            <div style={{ fontSize: '11px', color: '#666', marginTop: '2px' }}>
              Time: {new Date().toLocaleTimeString()}
            </div>
            <div style={{ fontSize: '11px', color: '#666' }}>
              Server: Sam (Waiter)
            </div>

            <div style={{ borderTop: '1.5px dashed #333', margin: '8px 0' }} />

            {/* Items Table */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: paperSize === '58mm' ? '13px' : '15px' }}>
                  <span>Smokehouse BBQ Burger</span>
                  <span style={{ fontWeight: 900 }}>×2</span>
                </div>
                <div style={{ fontSize: '11px', color: '#555', paddingLeft: '6px' }}>
                  + Medium Well, Extra Cheddar
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: paperSize === '58mm' ? '13px' : '15px' }}>
                  <span>Truffle Parmesan Fries</span>
                  <span style={{ fontWeight: 900 }}>×1</span>
                </div>
                <div style={{ fontSize: '11px', color: '#555', paddingLeft: '6px' }}>
                  + Garlic Aioli Dip
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: paperSize === '58mm' ? '13px' : '15px' }}>
                  <span>Fresh Mint Lime Soda</span>
                  <span style={{ fontWeight: 900 }}>×2</span>
                </div>
              </div>
            </div>

            <div style={{ borderTop: '1.5px dashed #333', margin: '8px 0' }} />

            {/* Special Instructions Note */}
            {highlightNotes && (
              <div style={{
                background: '#fef08a',
                border: '1px solid #eab308',
                color: '#854d0e',
                borderRadius: '3px',
                padding: '5px 8px',
                fontSize: paperSize === '58mm' ? '10.5px' : '12px',
                fontWeight: 'bold',
                margin: '6px 0'
              }}>
                Special Note: EXTRA CRISPY FRIES, NO ONIONS ON BURGER please!
              </div>
            )}

            <div style={{ textAlign: 'center', fontSize: '10px', color: '#777', marginTop: '6px' }}>
              Order #9482 · DineOS Kitchen Engine
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
