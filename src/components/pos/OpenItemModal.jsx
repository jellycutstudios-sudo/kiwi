import { useState, useEffect, useRef } from 'react';
import { X, Plus, Minus, Delete, Clock } from 'lucide-react';
import toast from 'react-hot-toast';
import { hapticTap } from '../../utils/soundNotifications';

const RECENT_ITEMS_KEY = 'dineos_recent_custom_items_v1';
const RECENT_NOTES_KEY = 'dineos_recent_custom_notes_v1';
const MAX_SAVED = 6;

function loadSavedList(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SAVED) : [];
  } catch {
    return [];
  }
}

function saveRecentItem(item) {
  try {
    const existing = loadSavedList(RECENT_ITEMS_KEY);
    const normName = item.name.trim().toLowerCase();
    const filtered = existing.filter((x) => (x?.name || '').trim().toLowerCase() !== normName);
    const next = [{ name: item.name.trim(), price: item.price, note: item.note || '' }, ...filtered].slice(0, MAX_SAVED);
    localStorage.setItem(RECENT_ITEMS_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

function saveRecentNote(noteText) {
  const trimmed = (noteText || '').trim();
  if (!trimmed) return loadSavedList(RECENT_NOTES_KEY);
  try {
    const existing = loadSavedList(RECENT_NOTES_KEY);
    const norm = trimmed.toLowerCase();
    const filtered = existing.filter((x) => String(x || '').trim().toLowerCase() !== norm);
    const next = [trimmed, ...filtered].slice(0, MAX_SAVED);
    localStorage.setItem(RECENT_NOTES_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

export default function OpenItemModal({ isOpen, onClose, onAdd, currency = 'INR' }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const [activeField, setActiveField] = useState('price'); // 'price' | 'qty'
  const [qtyReplaceOnNextTap, setQtyReplaceOnNextTap] = useState(true);
  const [routing, setRouting] = useState('Kitchen'); // 'Kitchen' | 'Bar' | 'Counter'
  const [recentItems, setRecentItems] = useState([]);
  const [recentNotes, setRecentNotes] = useState([]);
  const priceInputRef = useRef(null);
  const category = 'Custom Items';

  useEffect(() => {
    if (isOpen) {
      setRecentItems(loadSavedList(RECENT_ITEMS_KEY));
      setRecentNotes(loadSavedList(RECENT_NOTES_KEY));
      setActiveField('price');
      setQtyReplaceOnNextTap(true);
      setRouting('Kitchen');
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const currencySymbol = currency === 'INR' ? '₹' : (currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency);
  const parsedPrice = parseFloat(price) || 0;
  const parsedQty = Math.max(1, parseInt(qty, 10) || 1);
  const lineTotal = parsedPrice * parsedQty;

  const handleKeypadPress = (key) => {
    hapticTap('light');
    if (activeField === 'price') {
      if (key === 'CLEAR') {
        setPrice('');
        return;
      }
      if (key === 'BACK') {
        setPrice((prev) => prev.slice(0, -1));
        return;
      }
      if (key === '.') {
        setPrice((prev) => (prev.includes('.') ? prev : (prev ? `${prev}.` : '0.')));
        return;
      }
      setPrice((prev) => {
        if (prev === '0' && key !== '.') return key;
        const parts = prev.split('.');
        if (parts[1] && parts[1].length >= 2) return prev;
        if (prev.length >= 9) return prev;
        return `${prev}${key}`;
      });
    } else {
      if (key === 'CLEAR') {
        setQty(1);
        setQtyReplaceOnNextTap(true);
        return;
      }
      if (key === 'BACK') {
        setQty((prev) => {
          const s = String(prev);
          if (s.length <= 1) {
            setQtyReplaceOnNextTap(true);
            return 1;
          }
          return Math.max(1, parseInt(s.slice(0, -1), 10) || 1);
        });
        return;
      }
      if (key === '.') return;
      setQty((prev) => {
        const nextStr = qtyReplaceOnNextTap ? key : `${prev}${key}`;
        setQtyReplaceOnNextTap(false);
        return Math.min(999, Math.max(1, parseInt(nextStr, 10) || 1));
      });
    }
  };

  const handleQuickAddAmount = (amt) => {
    hapticTap('light');
    setActiveField('price');
    setPrice(String(amt));
  };

  const handleRemoveSavedItem = (e, itemName) => {
    e.stopPropagation();
    try {
      const next = recentItems.filter((x) => x.name !== itemName);
      localStorage.setItem(RECENT_ITEMS_KEY, JSON.stringify(next));
      setRecentItems(next);
    } catch {}
  };

  const handleRemoveSavedNote = (e, noteText) => {
    e.stopPropagation();
    try {
      const next = recentNotes.filter((x) => x !== noteText);
      localStorage.setItem(RECENT_NOTES_KEY, JSON.stringify(next));
      setRecentNotes(next);
    } catch {}
  };

  const handlePriceInputChange = (raw) => {
    const cleaned = raw.replace(/[^0-9.]/g, '');
    const dotIdx = cleaned.indexOf('.');
    let normalized = cleaned;
    if (dotIdx !== -1) {
      const intPart = cleaned.slice(0, dotIdx);
      const decPart = cleaned.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2);
      normalized = `${intPart}.${decPart}`;
    }
    if (normalized.length > 9) return;
    setPrice(normalized);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const numPrice = parseFloat(price);
    if (!name.trim()) {
      toast.error('Please enter an item name');
      return;
    }
    if (isNaN(numPrice) || numPrice < 0) {
      toast.error('Please enter a valid price');
      return;
    }

    const trimmedName = name.trim();
    const trimmedNote = note.trim();

    setRecentItems(saveRecentItem({ name: trimmedName, price: numPrice, note: trimmedNote }));
    if (trimmedNote) {
      setRecentNotes(saveRecentNote(trimmedNote));
    }

    const customItem = {
      id: 'open-' + crypto.randomUUID(),
      name: trimmedName,
      price: numPrice,
      qty: parsedQty,
      category: category || 'Custom',
      isOpenItem: true,
      note: trimmedNote,
      itemNote: trimmedNote,
      notes: trimmedNote,
      selectedModifiers: [],
      course: 'Mains',
      courseStage: 'Mains',
      station: routing === 'Bar' ? 'Bar' : routing === 'Counter' ? 'Counter' : 'Kitchen',
      skipKitchen: routing === 'Counter',
      emoji: '✨'
    };

    onAdd(customItem);
    toast.success(`Added "${trimmedName}" to cart!`);
    onClose();
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal animate-slide-up open-item-modal">
        <div className="modal-header" style={{ padding: '18px 26px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <div style={{ width: 42, height: 42, borderRadius: 12, background: 'var(--accent-primary-tint)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Plus size={22} color="var(--accent-primary)" strokeWidth={2.8} />
            </div>
            <div>
              <h2 className="modal-title" style={{ fontSize: 20, fontWeight: 800, margin: 0, letterSpacing: '-0.01em' }}>
                Add Custom / Open Item
              </h2>
              <div style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 2 }}>
                Charge for off-menu specials, merchandise, or variable items
              </div>
            </div>
          </div>
          <button className="btn btn-secondary btn-icon" onClick={onClose} type="button" style={{ width: 38, height: 38, borderRadius: 10 }}>
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="modal-body open-item-split">
            {/* LEFT PANE: Name, Saved Items, Price/Qty Fields, Note & Saved Messages */}
            <div className="open-item-form-col">
              {/* Item Name */}
              <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: 7, margin: 0 }}>
                <label className="form-label" style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Item / Service Name *
                </label>
                <input
                  autoFocus
                  className="form-input open-item-text-input"
                  placeholder="e.g. Water Bottle, Chef Special, Corkage Fee"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
                {recentItems.length > 0 && (
                  <div className="open-item-recent-row">
                    <span className="open-item-recent-label">
                      <Clock size={11} /> Recent:
                    </span>
                    {recentItems.map((saved) => (
                      <div
                        key={saved.name}
                        role="button"
                        tabIndex={0}
                        className={`open-item-recent-chip ${name.trim().toLowerCase() === saved.name.toLowerCase() ? 'active' : ''}`}
                        onClick={() => {
                          hapticTap('light');
                          setName(saved.name);
                          setPrice(saved.price > 0 ? String(saved.price) : '');
                          if (saved.note) setNote(saved.note);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setName(saved.name);
                            setPrice(saved.price > 0 ? String(saved.price) : '');
                            if (saved.note) setNote(saved.note);
                          }
                        }}
                        title={saved.note ? `${saved.name} (${saved.note})` : saved.name}
                      >
                        <span>{saved.name}</span>
                        <span className="open-item-recent-price">{currencySymbol}{saved.price}</span>
                        <button
                          type="button"
                          className="open-item-recent-del"
                          onClick={(e) => handleRemoveSavedItem(e, saved.name)}
                          aria-label={`Remove ${saved.name}`}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Price & Quantity Split Row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1.15fr 1fr', gap: 14 }}>
                {/* Price Field */}
                <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: 7, margin: 0 }}>
                  <label className="form-label" style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Price ({currency}) *
                  </label>
                  <div
                    className={`open-item-num-box ${activeField === 'price' ? 'is-active' : ''}`}
                    onClick={() => {
                      setActiveField('price');
                      priceInputRef.current?.focus();
                    }}
                  >
                    <span className="open-item-currency">{currencySymbol}</span>
                    <input
                      ref={priceInputRef}
                      type="text"
                      inputMode="decimal"
                      className="open-item-num-input"
                      placeholder="0.00"
                      value={price}
                      onFocus={() => setActiveField('price')}
                      onChange={(e) => handlePriceInputChange(e.target.value)}
                      required
                    />
                    {price && (
                      <button
                        type="button"
                        className="open-item-inline-clear"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPrice('');
                          setActiveField('price');
                          priceInputRef.current?.focus();
                        }}
                        aria-label="Clear price"
                        title="Clear price"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Quantity Stepper */}
                <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: 7, margin: 0 }}>
                  <label className="form-label" style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Quantity
                  </label>
                  <div
                    className={`open-item-qty-box ${activeField === 'qty' ? 'is-active' : ''}`}
                    onClick={() => {
                      setActiveField('qty');
                      setQtyReplaceOnNextTap(true);
                    }}
                  >
                    <button
                      type="button"
                      className="open-item-qty-step"
                      onClick={(e) => {
                        e.stopPropagation();
                        setQty((q) => Math.max(1, q - 1));
                        hapticTap('light');
                      }}
                      disabled={parsedQty <= 1}
                      aria-label="Decrease quantity"
                    >
                      <Minus size={17} strokeWidth={2.5} />
                    </button>
                    <span className="open-item-qty-val">{parsedQty}</span>
                    <button
                      type="button"
                      className="open-item-qty-step"
                      onClick={(e) => {
                        e.stopPropagation();
                        setQty((q) => Math.min(999, q + 1));
                        hapticTap('light');
                      }}
                      aria-label="Increase quantity"
                    >
                      <Plus size={17} strokeWidth={2.5} />
                    </button>
                  </div>
                </div>
              </div>

              {/* Special Request or Note (Optional) + Saved Messages */}
              <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: 7, margin: 0 }}>
                <label className="form-label" style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Special Request or Note (Optional)
                </label>
                <input
                  className="form-input open-item-text-input"
                  placeholder="e.g. Extra spicy, No ice, Gift wrap"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
                {recentNotes.length > 0 && (
                  <div className="open-item-recent-row">
                    <span className="open-item-recent-label">Saved notes:</span>
                    {recentNotes.map((savedNote) => (
                      <div
                        key={savedNote}
                        role="button"
                        tabIndex={0}
                        className={`open-item-recent-chip ${note.trim().toLowerCase() === savedNote.toLowerCase() ? 'active' : ''}`}
                        onClick={() => {
                          hapticTap('light');
                          setNote(savedNote);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setNote(savedNote);
                          }
                        }}
                      >
                        <span>{savedNote}</span>
                        <button
                          type="button"
                          className="open-item-recent-del"
                          onClick={(e) => handleRemoveSavedNote(e, savedNote)}
                          aria-label={`Remove ${savedNote}`}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Kitchen / Station Routing */}
              <div className="form-group" style={{ display: 'flex', flexDirection: 'column', gap: 7, margin: 0 }}>
                <label className="form-label" style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Send To
                </label>
                <div className="open-item-routing-row" role="radiogroup" aria-label="Send item to">
                  {[
                    { id: 'Kitchen', label: 'Kitchen' },
                    { id: 'Bar', label: 'Bar / Drinks' },
                    { id: 'Counter', label: 'Counter (No KDS)' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={routing === opt.id}
                      className={`open-item-routing-btn ${routing === opt.id ? 'active' : ''}`}
                      onClick={() => {
                        hapticTap('light');
                        setRouting(opt.id);
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Live Line Summary */}
              <div className="open-item-summary">
                <div className="open-item-summary-left">
                  <span className="open-item-summary-title">
                    {name.trim() || 'Custom Item'}
                  </span>
                  <span className="open-item-summary-meta">
                    {parsedQty} × {currencySymbol}{parsedPrice.toFixed(2)}
                    {note.trim() ? ` · "${note.trim()}"` : ''}
                  </span>
                </div>
                <div className="open-item-summary-total">
                  {currencySymbol}{lineTotal.toFixed(2)}
                </div>
              </div>
            </div>

            {/* RIGHT PANE: Tactile Touchpad */}
            <div className="open-item-pad-col">
              <div className="open-item-pad-header">
                <div className="open-item-pad-tabs" role="tablist" aria-label="Touchpad target">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeField === 'price'}
                    className={`open-item-pad-tab ${activeField === 'price' ? 'active' : ''}`}
                    onClick={() => {
                      hapticTap('light');
                      setActiveField('price');
                      priceInputRef.current?.focus();
                    }}
                  >
                    Price ({currencySymbol})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeField === 'qty'}
                    className={`open-item-pad-tab ${activeField === 'qty' ? 'active' : ''}`}
                    onClick={() => {
                      hapticTap('light');
                      setActiveField('qty');
                      setQtyReplaceOnNextTap(true);
                    }}
                  >
                    Qty
                  </button>
                </div>
                <button
                  type="button"
                  className="open-item-clear-btn"
                  onClick={() => handleKeypadPress('CLEAR')}
                >
                  Clear
                </button>
              </div>

              {/* Quick Preset Strip */}
              <div className="open-item-presets">
                {activeField === 'price'
                  ? [20, 50, 100, 200, 500].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        className={`open-item-preset-btn ${parsedPrice === amt ? 'active' : ''}`}
                        onClick={() => handleQuickAddAmount(amt)}
                      >
                        {currencySymbol}{amt}
                      </button>
                    ))
                  : [1, 2, 3, 5, 10].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={`open-item-preset-btn ${parsedQty === n ? 'active' : ''}`}
                        onClick={() => {
                          hapticTap('light');
                          setQty(n);
                          setQtyReplaceOnNextTap(true);
                        }}
                      >
                        {n}×
                      </button>
                    ))}
              </div>

              {/* 3x4 Tactile Keypad */}
              <div className="open-item-keypad">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'BACK'].map((key) => {
                  const isDisabled = key === '.' && activeField === 'qty';
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={isDisabled}
                      className={`open-item-key ${key === 'BACK' ? 'is-action' : ''}`}
                      onClick={() => handleKeypadPress(key)}
                      aria-label={key === 'BACK' ? 'Backspace' : key}
                    >
                      {key === 'BACK' ? <Delete size={20} /> : key}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="modal-footer" style={{ padding: '16px 26px', gap: 14 }}>
            <button className="btn btn-secondary" onClick={onClose} type="button" style={{ height: 52, padding: '0 24px', fontSize: 15, fontWeight: 700, borderRadius: 12 }}>
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" style={{ height: 52, padding: '0 26px', fontSize: 15.5, fontWeight: 800, borderRadius: 12, flex: 1 }}>
              <Plus size={19} strokeWidth={2.5} />
              <span>
                Add{lineTotal > 0 ? ` · ${currencySymbol}${lineTotal.toFixed(2).replace(/\.00$/, '')}` : ''}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
