// Jours fériés. The French national holidays are COMPUTED (nothing to maintain, valid for any year); an
// administrator can add association-specific days off ("ponts", closing days) or mark a national holiday as
// worked here. Those adjustments live in the `holidays` table (migration 003).
//
// Effect on the timetable (services/occurrences.js): on a holiday, every planned (recurring) slot is shown as
// « Férié » and its hours are COUNTED, so the recap shows no deficit. A one-off entry made that day is real
// work and counts normally; to record that a planned slot was actually worked, edit it in Ponctuel mode.
import { addDays } from './dates.js';

/** Easter Sunday (Gregorian calendar, anonymous algorithm, valid for 1583-4099). */
export function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The 11 national public holidays of mainland France for one year: [{ date, name }] sorted by date. */
export function frenchHolidays(year) {
  const y = String(year).padStart(4, '0');
  const easter = easterSunday(year);
  return [
    { date: `${y}-01-01`, name: 'Jour de l\'An' },
    { date: addDays(easter, 1), name: 'Lundi de Pâques' },
    { date: `${y}-05-01`, name: 'Fête du Travail' },
    { date: `${y}-05-08`, name: 'Victoire 1945' },
    { date: addDays(easter, 39), name: 'Ascension' },
    { date: addDays(easter, 50), name: 'Lundi de Pentecôte' },
    { date: `${y}-07-14`, name: 'Fête nationale' },
    { date: `${y}-08-15`, name: 'Assomption' },
    { date: `${y}-11-01`, name: 'Toussaint' },
    { date: `${y}-11-11`, name: 'Armistice 1918' },
    { date: `${y}-12-25`, name: 'Noël' },
  ].sort((p, q) => (p.date < q.date ? -1 : 1));
}

/**
 * Effective holidays between two dates (inclusive): national ones, minus those an admin marked as worked,
 * plus the association's extra days. Returns Map(date -> { name, source: 'national' | 'extra' }).
 */
export function holidaysBetween(db, from, to) {
  const out = new Map();
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const h of frenchHolidays(y)) if (h.date >= from && h.date <= to) out.set(h.date, { name: h.name, source: 'national' });
  }
  for (const r of db.all('SELECT date, name, kind FROM holidays WHERE date BETWEEN ? AND ?', from, to)) {
    if (r.kind === 'removed') out.delete(r.date);
    else out.set(r.date, { name: r.name || 'Jour férié', source: 'extra' });
  }
  return out;
}
