import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useTableStore } from '../../stores/tableStore';
import { formatCurrency } from '../../utils/formatCurrency';
import { compareTables, getTableFloor } from '../../utils/tableSort';
import { X, Search, Armchair, AlertTriangle } from 'lucide-react';

function getOrderItemCount(order) {
  if (!order || !Array.isArray(order.items)) return 0;
  return order.items.reduce((sum, item) => sum + (Number(item?.qty) || 1), 0);
}

export default function TableSelectModal({
  restaurantId,
  currency = 'INR',
  tableOrders = {},
  selectedTableName = null,
  pendingItemCount = 0,
  pendingTotal = 0,
  confirmActionLabel = null,
  onClearTable,
  onSelect,
  onClose,
  onOpenFloorMap,
}) {
  const { tables, subscribe } = useTableStore();
  const [filterStatus, setFilterStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedZone, setSelectedZone] = useState('all');
  const [confirmBusyTarget, setConfirmBusyTarget] = useState(null);
  const modalBodyRef = useRef(null);

  useEffect(() => {
    if (!confirmBusyTarget) return;
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setConfirmBusyTarget(null);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [confirmBusyTarget]);

  useEffect(() => {
    if (!restaurantId) return;
    const unsub = subscribe(restaurantId);
    return unsub;
  }, [restaurantId, subscribe]);

  // Derive effective status to guarantee 100% sync with active orders
  const getEffectiveStatus = useCallback((tbl) => {
    const activeOrder = tableOrders[tbl.id];
    const hasActiveOrder = activeOrder && !['billed', 'cancelled', 'void', 'completed'].includes(activeOrder.status);
    if (hasActiveOrder) return 'occupied';
    if (tbl.status === 'reserved') return 'reserved';
    return tbl.status || 'free';
  }, [tableOrders]);

  // Overall counts based on real-time operational status
  const counts = useMemo(() => {
    let free = 0, occupied = 0, reserved = 0;
    tables.forEach(t => {
      const st = getEffectiveStatus(t);
      if (st === 'occupied') occupied++;
      else if (st === 'reserved') reserved++;
      else free++;
    });
    return { all: tables.length, free, occupied, reserved };
  }, [tables, getEffectiveStatus]);

  // Group by actual floor / room so POS Table Picker matches Floor Plan 1-to-1
  const zones = useMemo(() => {
    const map = new Map();
    tables.forEach(t => {
      const floorName = getTableFloor(t);
      map.set(floorName, (map.get(floorName) || 0) + 1);
    });

    if (map.size >= 2) {
      return Array.from(map.entries()).map(([name, count]) => ({
        id: name,
        label: name,
        count
      }));
    }
    return [];
  }, [tables]);

  // Filter and sort tables using shared sortOrder + natural numeric order
  const filteredTables = useMemo(() => {
    return tables
      .filter(tbl => {
        const effectiveStatus = getEffectiveStatus(tbl);
        if (filterStatus !== 'all' && effectiveStatus !== filterStatus) return false;

        if (selectedZone !== 'all' && getTableFloor(tbl) !== selectedZone) return false;

        if (search.trim() && !tbl.name.toLowerCase().includes(search.toLowerCase())) return false;

        return true;
      })
      .sort(compareTables);
  }, [tables, filterStatus, selectedZone, search, getEffectiveStatus]);

  // Floor-grouped continuous scroll matching Floor Plan sections
  const groupedSections = useMemo(() => {
    if (zones.length < 2 || selectedZone !== 'all') return null;

    const groups = new Map();
    zones.forEach(z => {
      groups.set(z.id, { id: z.id, label: z.label, tables: [] });
    });

    filteredTables.forEach(t => {
      const floorName = getTableFloor(t);
      if (groups.has(floorName)) {
        groups.get(floorName).tables.push(t);
      }
    });

    return Array.from(groups.values()).filter(g => g.tables.length > 0);
  }, [zones, selectedZone, filteredTables]);

  const handleZoneClick = useCallback((zoneId) => {
    if (zoneId === 'all') {
      setSelectedZone('all');
      if (modalBodyRef.current) {
        modalBodyRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    if (selectedZone === 'all') {
      const el = document.getElementById(`table-zone-section-${zoneId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    setSelectedZone(zoneId);
  }, [selectedZone]);

  const handleCardClick = useCallback((table, activeOrder) => {
    if (activeOrder && pendingItemCount > 0) {
      setConfirmBusyTarget({ id: table.id, name: table.name, table });
      return;
    }
    onSelect(table.id, table.name, activeOrder, table);
  }, [pendingItemCount, onSelect]);

  const renderCompactCard = useCallback((table) => {
    const activeOrder = tableOrders[table.id];
    const baseStatus = getEffectiveStatus(table);
    const isFoodReady = activeOrder?.status === 'ready';
    const status = isFoodReady ? 'ready' : baseStatus;
    const activeItemCount = activeOrder ? getOrderItemCount(activeOrder) : 0;

    return (
      <button
        key={table.id}
        id={`table-select-${table.id}`}
        type="button"
        className={`table-compact-card ${status}`}
        onClick={() => handleCardClick(table, activeOrder)}
        title={`${table.name} · ${table.capacity || 4} seats · ${isFoodReady ? 'Food Ready' : status}${activeItemCount > 0 ? ` · ${activeItemCount} ${activeItemCount === 1 ? 'item' : 'items'}` : ''}`}
      >
        <div className="table-compact-card-top">
          <span className="table-compact-name">{table.name}</span>
          {activeItemCount > 0 ? (
            <span className="table-compact-item-count">
              {activeItemCount} {activeItemCount === 1 ? 'item' : 'items'}
            </span>
          ) : (
            <span className="table-compact-capacity">
              {table.capacity || 4}p
            </span>
          )}
        </div>

        <div className="table-compact-bottom">
          <span className="table-compact-status-badge">
            <span className={`table-compact-status-dot ${status}`} />
            <span className={`table-compact-status-text ${status}`}>
              {isFoodReady ? 'Ready' : (status === 'occupied' && activeOrder?.total ? 'Seated' : status)}
            </span>
          </span>

          {activeOrder?.total ? (
            <span className="table-compact-order-total">
              {formatCurrency(activeOrder.total, currency)}
            </span>
          ) : null}
        </div>
      </button>
    );
  }, [getEffectiveStatus, tableOrders, handleCardClick, currency]);

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal table-select-modal">
        {/* Minimal Top Bar */}
        <div className="table-select-controls">
          <div className="table-select-search-wrap">
            <Search size={14} className="table-select-search-icon" />
            <input
              type="text"
              className="form-input table-select-search-input"
              placeholder="Search table..."
              value={search}
              inputMode="search"
              enterKeyHint="search"
              onChange={e => {
                setConfirmBusyTarget(null);
                setSearch(e.target.value);
              }}
            />
            {search && (
              <button
                type="button"
                className="table-select-search-clear"
                onClick={() => setSearch('')}
                title="Clear search"
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="table-select-actions-row">
            <button
              type="button"
              className={`table-filter-pill free ${filterStatus === 'free' ? 'active' : ''}`}
              onClick={() => {
                setConfirmBusyTarget(null);
                setFilterStatus(prev => prev === 'free' ? 'all' : 'free');
              }}
              title="Show only free tables"
            >
              Free ({counts.free})
            </button>

            <button
              type="button"
              className={`table-filter-pill occupied ${filterStatus === 'occupied' ? 'active' : ''}`}
              onClick={() => {
                setConfirmBusyTarget(null);
                setFilterStatus(prev => prev === 'occupied' ? 'all' : 'occupied');
              }}
              title="Show only busy tables"
            >
              Busy ({counts.occupied})
            </button>

            {selectedTableName && onClearTable && (
              <button
                type="button"
                className="table-filter-pill"
                style={{ color: '#ef4444', borderColor: 'rgba(239, 68, 68, 0.35)' }}
                onClick={onClearTable}
                title={`Remove Table ${selectedTableName} from cart`}
              >
                Clear ({selectedTableName})
              </button>
            )}

            {onOpenFloorMap && (
              <button
                type="button"
                className="table-filter-pill"
                onClick={onOpenFloorMap}
                title="Open full visual Floor Map"
              >
                Floor Map
              </button>
            )}
          </div>

          <button
            type="button"
            className="modal-close-touch table-select-close-btn"
            onClick={onClose}
            id="table-modal-close"
            title="Close table selection"
            aria-label="Close table selection"
          >
            <X size={18} strokeWidth={2.2} />
          </button>
        </div>

        {/* Banner when cart already has new unsent items */}
        {pendingItemCount > 0 && !confirmBusyTarget && (
          <div className="table-select-assign-banner" role="status">
            Assigning <strong>{pendingItemCount} new {pendingItemCount === 1 ? 'item' : 'items'}</strong>
            {pendingTotal > 0 ? ` (${formatCurrency(pendingTotal, currency)})` : ''} — tap a <strong>Free</strong> table, or tap a <strong>Busy</strong> table to add to it.
          </div>
        )}

        {/* Busy-Table Merge Confirmation View */}
        {confirmBusyTarget ? (() => {
          const { id, name, table } = confirmBusyTarget;
          const activeOrder = tableOrders[id] || null;
          const activeItemCount = getOrderItemCount(activeOrder);
          const actionLabel = confirmActionLabel || `Add to ${name}`;
          return (
            <div className="table-busy-confirm-panel" role="alertdialog" aria-modal="true" aria-labelledby="table-busy-confirm-title">
              <div className="table-busy-confirm-icon">
                <AlertTriangle size={28} />
              </div>
              <h3 id="table-busy-confirm-title" className="table-busy-confirm-title">
                Table {name} is already busy
              </h3>
              <p className="table-busy-confirm-subtitle">
                Confirm you want to add these new items to the existing running bill on <strong>Table {name}</strong>.
              </p>

              <div className="table-busy-confirm-summary">
                <div className="table-busy-confirm-row">
                  <span className="table-busy-confirm-label">Current bill on {name}</span>
                  <span className="table-busy-confirm-val">
                    {activeItemCount > 0 ? `${activeItemCount} ${activeItemCount === 1 ? 'item' : 'items'} · ` : ''}
                    {formatCurrency(activeOrder?.total || 0, currency)}
                  </span>
                </div>
                <div className="table-busy-confirm-row is-adding">
                  <span className="table-busy-confirm-label">Adding now</span>
                  <span className="table-busy-confirm-val">
                    +{pendingItemCount} new {pendingItemCount === 1 ? 'item' : 'items'}
                    {pendingTotal > 0 ? ` · ${formatCurrency(pendingTotal, currency)}` : ''}
                  </span>
                </div>
              </div>

              <div className="table-busy-confirm-actions">
                <button
                  type="button"
                  id="table-busy-confirm-cancel"
                  className="btn btn-secondary table-busy-confirm-btn"
                  onClick={() => setConfirmBusyTarget(null)}
                >
                  Pick Another Table
                </button>
                <button
                  type="button"
                  id="table-busy-confirm-proceed"
                  className="btn btn-primary table-busy-confirm-btn is-confirm"
                  onClick={() => {
                    setConfirmBusyTarget(null);
                    onSelect(id, name, activeOrder, table);
                  }}
                >
                  {actionLabel}
                </button>
              </div>
            </div>
          );
        })() : (
          <>
            {/* Minimal Zone Strip */}
            {zones.length > 0 && (
              <div className="table-select-zones-strip">
                <button
                  type="button"
                  className={`table-zone-chip ${selectedZone === 'all' ? 'active' : ''}`}
                  onClick={() => handleZoneClick('all')}
                >
                  All ({tables.length})
                </button>
                {zones.map(z => (
                  <button
                    key={z.id}
                    type="button"
                    className={`table-zone-chip ${selectedZone === z.id ? 'active' : ''}`}
                    onClick={() => handleZoneClick(z.id)}
                  >
                    {z.label} ({z.count})
                  </button>
                ))}
              </div>
            )}

            {/* Modal Body: Tables Rendering */}
            <div ref={modalBodyRef} className="modal-body table-select-body">
              <div key={`${selectedZone}_${filterStatus}`} className="table-select-grid-animated">
                {groupedSections && groupedSections.length > 0 ? (
                  <div className="table-select-sections-container">
                    {groupedSections.map(sec => (
                        <div key={sec.id} className="table-select-section-group" id={`table-zone-section-${sec.id}`}>
                          <div className="table-select-section-header">
                            <span className="table-select-section-name">{sec.label}</span>
                            <span className="table-select-sec-count">{sec.tables.length}</span>
                          </div>

                          <div className="table-compact-grid">
                            {sec.tables.map(renderCompactCard)}
                          </div>
                        </div>
                      ))}
                  </div>
                ) : (
                  <div className="table-compact-grid">
                    {filteredTables.map(renderCompactCard)}
                  </div>
                )}

                {filteredTables.length === 0 && (
                  <div style={{ textAlign: 'center', color: 'var(--color-label-tertiary)', padding: '40px 20px' }}>
                    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}>
                      <Armchair size={32} color="var(--color-label-tertiary)" />
                    </div>
                    <div style={{ fontWeight: 600 }}>No tables matching your criteria</div>
                    <div style={{ fontSize: 12, marginTop: 4 }}>Try clearing search, changing zone, or adjusting party size.</div>
                  </div>
                )}
              </div>
            </div>
          </>
        )}

      </div>
    </div>
  );
}
