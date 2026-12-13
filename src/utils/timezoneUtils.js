/**
 * Timezone and Date Utility
 * Automatically resolves timezone based on country or browser environment.
 */

const COUNTRY_TIMEZONE_MAP = {
  IN: 'Asia/Kolkata',
  AE: 'Asia/Dubai',
  SA: 'Asia/Riyadh',
  QA: 'Asia/Qatar',
  OM: 'Asia/Muscat',
  KW: 'Asia/Kuwait',
  BH: 'Asia/Bahrain',
  GB: 'Europe/London',
  US: 'America/New_York',
  CA: 'America/Toronto',
  AU: 'Australia/Sydney',
  SG: 'Asia/Singapore',
  MY: 'Asia/Kuala_Lumpur',
};

export function resolveTimezone(restaurantOrCountry) {
  if (typeof restaurantOrCountry === 'string') {
    const code = restaurantOrCountry.toUpperCase();
    if (COUNTRY_TIMEZONE_MAP[code]) return COUNTRY_TIMEZONE_MAP[code];
  } else if (restaurantOrCountry && typeof restaurantOrCountry === 'object') {
    if (restaurantOrCountry.timezone) return restaurantOrCountry.timezone;
    if (restaurantOrCountry.timeZone) return restaurantOrCountry.timeZone;
    if (restaurantOrCountry.country && COUNTRY_TIMEZONE_MAP[restaurantOrCountry.country.toUpperCase()]) {
      return COUNTRY_TIMEZONE_MAP[restaurantOrCountry.country.toUpperCase()];
    }
  }

  try {
    const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (sysTz) return sysTz;
  } catch {
    // fallback
  }

  return 'Asia/Kolkata';
}

export function getTodayKey(restaurantOrTimezone) {
  const tz = typeof restaurantOrTimezone === 'string' && restaurantOrTimezone.includes('/')
    ? restaurantOrTimezone
    : resolveTimezone(restaurantOrTimezone);

  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(new Date()); // Formats as YYYY-MM-DD
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Reliably extracts unix epoch milliseconds from any order or timestamp representation.
 * Handles:
 * - Firestore Timestamp instances (.toDate())
 * - Serialized Firestore Timestamps ({ seconds, nanoseconds } / { _seconds, _nanoseconds })
 * - ISO string or Date strings
 * - Epoch numbers (seconds or milliseconds)
 * - Order objects with createdAt, offlineQueuedAt, prepStartedAt, updatedAt
 * - Embedded timestamps in order IDs (e.g. offline_1741234567890_abc)
 */
export function getOrderTimestampMs(orderOrTimestamp) {
  if (!orderOrTimestamp) return null;

  let target = orderOrTimestamp;
  let fallbackId = null;

  // If input is an object (not Date) with order-like properties
  if (typeof orderOrTimestamp === 'object' && !(orderOrTimestamp instanceof Date)) {
    if (
      'createdAt' in orderOrTimestamp ||
      'offlineQueuedAt' in orderOrTimestamp ||
      'prepStartedAt' in orderOrTimestamp ||
      'updatedAt' in orderOrTimestamp ||
      'id' in orderOrTimestamp
    ) {
      fallbackId = orderOrTimestamp.id;
      target = orderOrTimestamp.createdAt ||
               orderOrTimestamp.offlineQueuedAt ||
               orderOrTimestamp.prepStartedAt ||
               orderOrTimestamp.updatedAt;
    }
  }

  // 1. Firestore Timestamp instance with toDate()
  if (target && typeof target.toDate === 'function') {
    try {
      const ms = target.toDate().getTime();
      if (!isNaN(ms) && ms > 0) return ms;
    } catch {}
  }

  // 2. Serialized Firestore Timestamp { seconds, nanoseconds } or { _seconds, _nanoseconds }
  if (target && typeof target === 'object' && !(target instanceof Date)) {
    const secs = target.seconds ?? target._seconds;
    if (typeof secs === 'number' && !isNaN(secs)) {
      return Math.floor(secs * 1000 + ((target.nanoseconds ?? target._nanoseconds ?? 0) / 1000000));
    }
  }

  // 3. Epoch number (seconds or milliseconds)
  if (typeof target === 'number' && !isNaN(target) && target > 0) {
    return target < 1e11 ? target * 1000 : target;
  }

  // 4. ISO or date string, or numeric string
  if (typeof target === 'string' && target.trim()) {
    const trimmed = target.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      return num < 1e11 ? num * 1000 : num;
    }
    const parsed = new Date(trimmed).getTime();
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }

  // 5. Native Date instance
  if (target instanceof Date) {
    const ms = target.getTime();
    if (!isNaN(ms) && ms > 0) return ms;
  }

  // 6. Embedded timestamp in order ID (e.g. offline_1741234567890_abc)
  if (fallbackId && typeof fallbackId === 'string') {
    const match = fallbackId.match(/(?:offline|ord)_?(\d{10,13})/i);
    if (match) {
      const num = Number(match[1]);
      const ms = num < 1e11 ? num * 1000 : num;
      if (!isNaN(ms) && ms > 0) return ms;
    }
  }

  return null;
}

/**
 * Returns elapsed seconds since order placement / timestamp.
 * Clamps negative values (clock skew) to 0.
 */
export function getOrderElapsedSeconds(orderOrTimestamp, nowMs = Date.now()) {
  const timeMs = getOrderTimestampMs(orderOrTimestamp);
  if (!timeMs || isNaN(timeMs) || timeMs <= 0) return 0;
  return Math.max(0, Math.floor((nowMs - timeMs) / 1000));
}

/**
 * Formats stopwatch elapsed time as MM:SS (or M:SS).
 */
export function formatOrderStopwatch(orderOrTimestamp, nowMs = Date.now()) {
  const totalSecs = getOrderElapsedSeconds(orderOrTimestamp, nowMs);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

/**
 * Returns the epoch ms for the start of the current restaurant Business Day.
 * Restaurants operating past midnight use a day-close cutoff hour (default 4 AM)
 * so 12:00 AM–3:59 AM orders stay in the same evening shift rather than splitting.
 */
export function getBusinessDayStartMs(cutoffHour = 4, now = new Date()) {
  const hour = Number.isFinite(Number(cutoffHour))
    ? Math.max(0, Math.min(12, Math.floor(Number(cutoffHour))))
    : 4;
  const start = new Date(now.getTime());
  start.setHours(hour, 0, 0, 0);
  if (now.getTime() < start.getTime()) {
    start.setDate(start.getDate() - 1);
  }
  return start.getTime();
}

export function formatCutoffHourLabel(cutoffHour = 4) {
  const hour = Number.isFinite(Number(cutoffHour))
    ? Math.max(0, Math.min(12, Math.floor(Number(cutoffHour))))
    : 4;
  if (hour === 0) return '12:00 AM';
  if (hour === 12) return '12:00 PM';
  return `${hour}:00 AM`;
}

export function formatElapsedMinutes(totalMins) {
  const mins = Math.max(0, Math.floor(Number(totalMins) || 0));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

export function getTransactionsResetMs(restaurant, field = 'transactionsResetAt') {
  const raw = restaurant?.[field];
  if (!raw) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (raw?.toDate) {
    const ms = raw.toDate().getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof raw?.seconds === 'number') {
    return raw.seconds * 1000;
  }
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function isAfterTransactionReset(record, restaurant, resetField = 'transactionsResetAt') {
  if (!record) return false;
  if (record.resetArchived) return false;
  const resetMs = getTransactionsResetMs(restaurant, resetField);
  if (!resetMs) return true;
  const rawTs = record.createdAt || record.openedAt || record.date || record.timestamp || record.paidAt;
  if (!rawTs) return true;
  const recMs = getOrderTimestampMs(rawTs);
  return !recMs || recMs >= resetMs;
}

function toLocalDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Returns { startMs, endMs, dateKey, label } for a business day offset by `offsetDays`
 * (0 = current shift, -1 = yesterday's shift, -7 = same weekday last week).
 */
export function getBusinessDayRange(cutoffHour = 4, offsetDays = 0, now = new Date()) {
  const todayStartMs = getBusinessDayStartMs(cutoffHour, now);
  const start = new Date(todayStartMs);
  if (offsetDays !== 0) {
    start.setDate(start.getDate() + offsetDays);
  }
  const end = new Date(start.getTime());
  end.setDate(end.getDate() + 1);
  return {
    startMs: start.getTime(),
    endMs: end.getTime() - 1,
    dateKey: toLocalDateKey(start),
  };
}

/**
 * Returns { startMs, endMs } for a specific YYYY-MM-DD business-day key.
 */
export function getBusinessDayRangeForKey(dateKey, cutoffHour = 4) {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const hour = Number.isFinite(Number(cutoffHour))
    ? Math.max(0, Math.min(12, Math.floor(Number(cutoffHour))))
    : 4;
  const [y, m, d] = dateKey.split('-').map(Number);
  const start = new Date(y, m - 1, d, hour, 0, 0, 0);
  const end = new Date(y, m - 1, d + 1, hour, 0, 0, 0);
  return { startMs: start.getTime(), endMs: end.getTime() - 1, dateKey };
}

/**
 * Maps an epoch ms timestamp to its YYYY-MM-DD business-day key using `cutoffHour`.
 * Orders between 12:00 AM and `cutoffHour - 1`:59 belong to the previous evening's business day.
 */
export function getBusinessDayKey(timestampMs, cutoffHour = 4) {
  if (!timestampMs) return null;
  const hour = Number.isFinite(Number(cutoffHour))
    ? Math.max(0, Math.min(12, Math.floor(Number(cutoffHour))))
    : 4;
  const d = new Date(timestampMs);
  if (d.getHours() < hour) {
    d.setDate(d.getDate() - 1);
  }
  return toLocalDateKey(d);
}

/**
 * Returns an array of 24 hour numbers (0-23) ordered by the restaurant's shift
 * starting at `cutoffHour` (e.g., [4, 5, ..., 23, 0, 1, 2, 3]).
 */
export function getShiftOrderedHours(cutoffHour = 4) {
  const hour = Number.isFinite(Number(cutoffHour))
    ? Math.max(0, Math.min(12, Math.floor(Number(cutoffHour))))
    : 4;
  return Array.from({ length: 24 }, (_, i) => (hour + i) % 24);
}
