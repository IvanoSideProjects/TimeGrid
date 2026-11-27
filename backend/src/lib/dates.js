// Civil-date arithmetic, with NO time zone involved.
//
// A date is the string 'YYYY-MM-DD'. It is converted to a day number (days since 1970-01-01) with
// Date.UTC purely as a calendar calculator: no local time, no daylight-saving hour, ever. This is
// the fix for the prototype's `new Date('2026-10-12')` bug (parsed as UTC, shown in local time,
// which moves the date by one day west of Greenwich).
//
// Weekdays: 0 = Monday ... 6 = Sunday (same as the database and the front end).

const MS_DAY = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function isDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1900 || y > 2999) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function dayNumber(s) {
  const m = DATE_RE.exec(s);
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) / MS_DAY;
}

export function fromDayNumber(n) {
  const d = new Date(n * MS_DAY);
  const p = (x, w = 2) => String(x).padStart(w, '0');
  return `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

export const addDays = (s, n) => fromDayNumber(dayNumber(s) + n);

/** 0 = Monday ... 6 = Sunday.  (1970-01-01, day 0, was a Thursday = 3.) */
export const weekday = (s) => (((dayNumber(s) + 3) % 7) + 7) % 7;

export const mondayOf = (s) => addDays(s, -weekday(s));

export function daysBetween(a, b) { return dayNumber(b) - dayNumber(a); }

/** Every date from `from` to `to` inclusive. */
export function dateRange(from, to) {
  const out = [];
  for (let n = dayNumber(from), end = dayNumber(to); n <= end; n++) out.push(fromDayNumber(n));
  return out;
}

// ---- ISO 8601 weeks (the French convention: weeks start Monday, week 1 holds 4 January) ----

export function isoWeek(s) {
  const n = dayNumber(s);
  const thursday = n - weekday(s) + 3;                 // the Thursday decides which year the week belongs to
  const year = new Date(thursday * MS_DAY).getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1) / MS_DAY;
  return { year, week: Math.floor((thursday - jan1) / 7) + 1 };
}

export const isoParity = (s) => (isoWeek(s).week % 2 === 0 ? 'even' : 'odd');

/** 52 or 53. 28 December is always in the last ISO week of its year. */
export const weeksInIsoYear = (year) => isoWeek(`${String(year).padStart(4, '0')}-12-28`).week;

// ---- the strictly alternating two-week cycle ---------------------------------------------
//
// A bi-weekly slot stores `cycle_anchor`: the Monday of one week in which it happens. It then
// happens in that week, every second week before it and every second week after it, FOREVER,
// whatever the ISO week numbers say. That is what guarantees strict alternation.
//
// Plain ISO parity breaks at the end of a 53-week year (2026, 2032, 2037, ...): week 53 is odd
// and week 1 of the next year is odd as well, so "odd weeks" would happen twice in a row. With an
// anchor the slot simply carries on (2026-W53, skip 2027-W1, 2027-W2): the two kinds of weeks swap
// names at that boundary and the rhythm never breaks.

export function weeksBetween(mondayA, mondayB) { return daysBetween(mondayA, mondayB) / 7; }

/** Does a slot anchored on `anchor` (a Monday) happen in the week containing `date`? */
export function cycleOccurs(anchor, date) {
  return weeksBetween(anchor, mondayOf(date)) % 2 === 0;
}

/**
 * First week, starting from the reference week, whose ISO parity (the number the user sees on the
 * calendar) equals the wanted parity. This is how "semaine paire" typed while looking at a given
 * week is turned into an anchor: if the week on screen already has that parity, it IS the anchor,
 * otherwise the following one is.
 */
export function anchorFor(referenceDate, parity) {
  const monday = mondayOf(referenceDate);
  return isoParity(monday) === parity ? monday : addDays(monday, 7);
}

/** True when this week has the same ISO parity as the previous one (the 53 -> 1 boundary). */
export function isCycleBreak(date) {
  const monday = mondayOf(date);
  return isoParity(monday) === isoParity(addDays(monday, -7));
}

// ---- times ----------------------------------------------------------------------------------

export const isTime = (s) => typeof s === 'string' && (TIME_RE.test(s) || s === '24:00');

/** 'HH:MM' -> minutes since midnight ('24:00' -> 1440). */
export function toMinutes(hhmm) {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

export const durationMinutes = (start, end) => toMinutes(end) - toMinutes(start);

// ---- "today" -------------------------------------------------------------------------------

const formatters = new Map();
/** The civil date 'now' in a given IANA time zone (the association's, not the server's). */
export function todayIn(timeZone, now = new Date()) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(timeZone, f);
  }
  return f.format(now);          // en-CA -> 'YYYY-MM-DD'
}

const zoneFormatters = new Map();
/**
 * The instant (epoch ms) at which the clocks of `timeZone` show `date` `hhmm` ('24:00' = next day 00:00).
 * Used only to publish timetables to calendar applications, which want absolute times. A wall time that does not
 * exist (spring-forward night) resolves to the instant one hour later, one that exists twice to the first.
 */
export function zonedToEpoch(date, hhmm, timeZone) {
  let f = zoneFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    zoneFormatters.set(timeZone, f);
  }
  const wall = dayNumber(date) * MS_DAY + toMinutes(hhmm) * 60_000;         // the wall clock read as if it were UTC
  const offsetAt = (t) => {
    const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);                                                    // second pass settles days with a clock change
  return t;
}

export const WEEKDAY_FR =['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

/** 2026-10-26 -> '26/10/2026' */
export function formatFr(s) { return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`; }
