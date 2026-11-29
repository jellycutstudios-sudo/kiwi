import { useState, useEffect, useMemo, useRef } from 'react';
import { Search, X, Flame, Clock, Plus } from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { isVegMenuItem, parsePosSearchQuery, scoreMenuItemMatch } from '../../utils/posSearch';
import { hapticTap } from '../../utils/soundNotifications';

const RECENT_SEARCHES_KEY = 'kiwi_pos_recent_searches';

function readRecentSearches() {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 5) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(term) {
  const clean = (term || '').trim();
  if (!clean || clean.length < 2) return readRecentSearches();
  try {
    const prev = readRecentSearches().filter(q => q.toLowerCase() !== clean.toLowerCase());
    const next = [clean, ...prev].slice(0, 5);
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

export default function PosSearchModal({
  isOpen,
  onClose,
  categories = [],
  dietaryFilter = 'all',
  onChangeDietaryFilter,
  itemSalesMap = {},
  currency = 'INR',
  onSelectItem,
  waiterLang = 'en',
  transliterateFn,
}) {
  const [query, setQuery] = useState('');
  const [recentSearches, setRecentSearches] = useState(readRecentSearches);
  const inputRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    setRecentSearches(readRecentSearches());
    const id = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);
    return () => clearTimeout(id);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const allItems = useMemo(() => {
    const list = [];
    categories.forEach(cat => {
      (cat.items || []).forEach(item => {
        if (item.available === false) return;
        list.push({ ...item, categoryName: cat.name, _catName: cat.name });
      });
    });
    return list;
  }, [categories]);

  const parsedQuery = useMemo(() => {
    const { qty, cleanQuery, effectiveDietary } = parsePosSearchQuery(query);
    return { qty, cleanQuery, effectiveDietary };
  }, [query]);

  const activeDiet = parsedQuery.effectiveDietary || dietaryFilter;

  const filteredByDiet = useMemo(() => {
    if (activeDiet === 'veg') return allItems.filter(i => isVegMenuItem(i));
    if (activeDiet === 'non-veg') return allItems.filter(i => !isVegMenuItem(i));
    if (activeDiet === 'bestseller') return allItems.filter(i => i.bestseller === true);
    return allItems;
  }, [allItems, activeDiet]);

  // Most ordered / popular items shown when search box is empty
  const popularItems = useMemo(() => {
    return [...filteredByDiet]
      .sort((a, b) => {
        const salesDiff = (itemSalesMap[b.id] || 0) - (itemSalesMap[a.id] || 0);
        if (salesDiff !== 0) return salesDiff;
        const bsDiff = (b.bestseller ? 1 : 0) - (a.bestseller ? 1 : 0);
        if (bsDiff !== 0) return bsDiff;
        return (a.name || '').localeCompare(b.name || '');
      })
      .slice(0, 6);
  }, [filteredByDiet, itemSalesMap]);

  const searchMatches = useMemo(() => {
    const q = parsedQuery.cleanQuery.trim();
    if (!q) return [];
    return filteredByDiet
      .map(item => ({ item, score: scoreMenuItemMatch(item, q, itemSalesMap) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(entry => entry.item);
  }, [filteredByDiet, parsedQuery.cleanQuery, itemSalesMap]);

  if (!isOpen) return null;

  const isSearching = parsedQuery.cleanQuery.trim().length > 0;
  const visibleItems = isSearching ? searchMatches : popularItems;
  const addQty = parsedQuery.qty > 1 ? parsedQuery.qty : 1;

  const handlePickItem = (item, closeAfter = false) => {
    hapticTap('light');
    if (query.trim()) {
      setRecentSearches(saveRecentSearch(parsedQuery.cleanQuery || query));
    }
    const hasMods = Boolean(item.modifierGroups && item.modifierGroups.length > 0);
    onSelectItem(hasMods ? item : { ...item, qty: addQty }, hasMods);
    if (closeAfter || hasMods) {
      setQuery('');
      onClose();
    }
  };

  return (
    <div
      className="modal-overlay pos-spotlight-overlay"
      onClick={e => e.target === e.currentTarget && onClose()}
      style={{ zIndex: 9995, alignItems: 'flex-start', paddingTop: 'min(9vh, 64px)' }}
    >
      <div
        className="modal pos-spotlight-modal animate-slide-up"
        style={{ maxWidth: 500, width: 'min(500px, 94vw)' }}
        role="dialog"
        aria-modal="true"
        aria-label="Search menu items"
      >
        {/* Clean Pill Input Header (Zero browser outline box) */}
        <div className="pos-spotlight-header">
          <div className="pos-spotlight-input-shell">
            <Search size={16} className="pos-spotlight-search-icon" />
            <input
              ref={inputRef}
              id="pos-spotlight-search-input"
              type="text"
              inputMode="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="pos-spotlight-input"
              placeholder="Search dish, #code, or 101*2..."
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && visibleItems.length > 0 && isSearching) {
                  e.preventDefault();
                  handlePickItem(visibleItems[0], true);
                }
              }}
              aria-label="Search dishes by name or code"
            />
            {query && (
              <button
                type="button"
                className="pos-spotlight-inner-clear"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search query"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="pos-spotlight-close-btn"
            onClick={onClose}
            aria-label="Close search"
          >
            <X size={15} />
          </button>
        </div>

        {/* Quiet Filter Track inside Popup */}
        <div className="pos-spotlight-filters" role="toolbar" aria-label="Filter items">
          {[
            { key: 'all', label: 'All' },
            { key: 'veg', label: 'Veg', dot: 'veg' },
            { key: 'non-veg', label: 'Non-Veg', dot: 'nonveg' },
            { key: 'bestseller', label: 'Popular', icon: 'flame' },
          ].map(opt => {
            const isActive = dietaryFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                className={`pos-spotlight-filter-chip is-${opt.key} ${isActive ? 'is-active' : ''}`}
                onClick={() => {
                  hapticTap('light');
                  onChangeDietaryFilter?.(opt.key === dietaryFilter && opt.key !== 'all' ? 'all' : opt.key);
                }}
              >
                {opt.dot && <span className={`pos-diet-dot ${opt.dot}`} />}
                {opt.icon === 'flame' && <Flame size={13} color={isActive ? '#fbbf24' : '#f59e0b'} />}
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body: Recent Searches (if idle) + Popular / Live Matches */}
        <div className="pos-spotlight-body">
          {!isSearching && recentSearches.length > 0 && (
            <div className="pos-spotlight-recent-row">
              <span className="pos-spotlight-section-label">
                <Clock size={11} /> Recent
              </span>
              <div className="pos-spotlight-recent-chips">
                {recentSearches.map(term => (
                  <button
                    key={term}
                    type="button"
                    className="pos-spotlight-recent-chip"
                    onClick={() => {
                      hapticTap('light');
                      setQuery(term);
                      inputRef.current?.focus();
                    }}
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="pos-spotlight-section-header">
            <span>{isSearching ? `Matches (${visibleItems.length})` : 'Most Ordered'}</span>
            {addQty > 1 && (
              <span className="pos-spotlight-qty-badge">Adding {addQty}×</span>
            )}
          </div>

          {visibleItems.length === 0 ? (
            <div className="pos-spotlight-empty">
              No dishes match {isSearching ? `"${parsedQuery.cleanQuery}"` : 'this filter'}.
            </div>
          ) : (
            <div className="pos-spotlight-results">
              {visibleItems.map((item, idx) => {
                const displayName = waiterLang !== 'en' && transliterateFn
                  ? transliterateFn(item.name, waiterLang)
                  : item.name;
                const isVegItem = isVegMenuItem(item);
                const formattedPrice = String(formatCurrency(item.price, currency) || '').replace(/\.00$/, '');
                const isTop = isSearching && idx === 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`pos-spotlight-result-row ${isTop ? 'is-top-match' : ''}`}
                    onClick={() => handlePickItem(item, false)}
                  >
                    <div className="pos-spotlight-result-left">
                      <span className={`pos-diet-dot ${isVegItem ? 'veg' : 'nonveg'}`} />
                      <div className="pos-spotlight-result-text">
                        <span className="pos-spotlight-result-name">{displayName}</span>
                        <span className="pos-spotlight-result-meta">
                          {item._catName}
                          {item.code ? ` · #${item.code}` : ''}
                        </span>
                      </div>
                    </div>
                    <div className="pos-spotlight-result-right">
                      <span className="pos-spotlight-result-price">
                        {formattedPrice}
                      </span>
                      <span className={`pos-spotlight-result-plus ${isTop && addQty > 1 ? 'is-qty' : ''}`}>
                        {isTop && addQty > 1 ? `+${addQty}` : <Plus size={14} strokeWidth={2.4} />}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Minimal Footer */}
        <div className="pos-spotlight-footer">
          <span>
            Try <code>101*2</code> + <kbd>Enter</kbd> to add qty
          </span>
          <span>Tap item to add</span>
        </div>
      </div>
    </div>
  );
}
