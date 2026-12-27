// One clock for the whole server. Business dates ("today", "overdue", report ranges) are the
// owner's calendar date in their own time zone, never the host machine's and never UTC.

export const DEFAULT_TIME_ZONE = 'Asia/Manila';

const formatters = new Map();
const clocks = new WeakMap();

function formatterFor(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }));
  }
  return formatters.get(timeZone);
}

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || timeZone.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(timeZone)) return false;
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

function parts(instant, timeZone) {
  return Object.fromEntries(formatterFor(timeZone).formatToParts(instant).map((p) => [p.type, p.value]));
}

/** The calendar date at an instant, in a time zone, as YYYY-MM-DD. */
export function dateIn(timeZone, instant) {
  const p = parts(instant, timeZone);
  return `${p.year}-${p.month}-${p.day}`;
}

export function timeIn(timeZone, instant) {
  const p = parts(instant, timeZone);
  return `${p.hour}:${p.minute}`;
}

/** Gives a database its clock. Tests pass their own; everything else uses the system time. */
export function bindClock(db, now = () => new Date()) {
  clocks.set(db, now);
}

export const nowFor = (db) => (clocks.get(db) || (() => new Date()))();

/** The current instant as a UTC timestamp, for created, updated and audit columns. */
export const nowIso = (db) => nowFor(db).toISOString();

export function ownerTimeZone(db, ownerId) {
  const row = db.prepare('SELECT timezone FROM owner_preferences WHERE owner_id = ?').get(ownerId);
  return row && isValidTimeZone(row.timezone) ? row.timezone : DEFAULT_TIME_ZONE;
}

/** Today's date for this owner. */
export const ownerToday = (db, ownerId) => dateIn(ownerTimeZone(db, ownerId), nowFor(db));

/** Today's date where no owner is involved, such as a shared card. */
export const defaultToday = (db) => dateIn(DEFAULT_TIME_ZONE, nowFor(db));
