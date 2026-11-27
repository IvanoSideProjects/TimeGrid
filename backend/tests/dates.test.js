import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/connection.js';
import {
  isDate, addDays, weekday, mondayOf, isoWeek, isoParity, weeksInIsoYear, cycleOccurs, anchorFor, isCycleBreak,
  dateRange, todayIn, toMinutes, durationMinutes, fromDayNumber, dayNumber,
} from '../src/lib/dates.js';

test('calendar arithmetic is pure civil-date arithmetic (no time zone can move a date)', () => {
  assert.equal(weekday('2026-10-26'), 0);                // Monday
  assert.equal(weekday('2026-10-25'), 6);                // Sunday
  assert.equal(weekday('1970-01-01'), 3);                // Thursday
  assert.equal(addDays('2026-10-25', 1), '2026-10-26');  // across the autumn DST change in France
  assert.equal(addDays('2026-03-28', 1), '2026-03-29');  // ... and the spring one
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');  // leap year
  assert.equal(mondayOf('2026-11-01'), '2026-10-26');
  assert.equal(mondayOf('2026-10-26'), '2026-10-26');
  assert.deepEqual(dateRange('2026-10-30', '2026-11-02'), ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02']);
  for (const bad of ['2026-02-30', '2026-13-01', '26-01-01', '2026-1-1', '', null, 20261026, '2026-10-26T00:00:00Z']) assert.equal(isDate(bad), false, String(bad));
  assert.equal(isDate('2028-02-29'), true);
  assert.equal(isDate('2027-02-29'), false);
  assert.equal(fromDayNumber(dayNumber('2026-10-26')), '2026-10-26');
});

test('ISO weeks match the French (ISO 8601) convention', () => {
  assert.deepEqual(isoWeek('2026-10-12'), { year: 2026, week: 42 });
  assert.deepEqual(isoWeek('2026-01-01'), { year: 2026, week: 1 });      // Thursday: week 1 holds 1 January
  assert.deepEqual(isoWeek('2025-12-29'), { year: 2026, week: 1 });      // Monday of 2026-W01
  assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53 });     // Friday: still 2026-W53
  assert.deepEqual(isoWeek('2027-01-03'), { year: 2026, week: 53 });
  assert.deepEqual(isoWeek('2027-01-04'), { year: 2027, week: 1 });
  assert.deepEqual(isoWeek('2021-01-03'), { year: 2020, week: 53 });
  assert.equal(isoParity('2026-10-12'), 'even');
  assert.equal(isoParity('2026-10-19'), 'odd');
  const fiftyThree = []; for (let y = 2000; y <= 2060; y++) if (weeksInIsoYear(y) === 53) fiftyThree.push(y);
  assert.deepEqual(fiftyThree, [2004, 2009, 2015, 2020, 2026, 2032, 2037, 2043, 2048, 2054, 2060]);
});

test('JavaScript ISO week == the SQL formula the database triggers use, for every day 1990-2060', () => {
  const db = openDb(':memory:');
  const sqlWeek = db.raw.prepare("SELECT (CAST(strftime('%j', date(?, '-3 days', 'weekday 4')) AS INTEGER) - 1) / 7 + 1 AS w");
  let n = 0;
  for (let d = dayNumber('1990-01-01'); d <= dayNumber('2060-12-31'); d++) {
    const s = fromDayNumber(d);
    assert.equal(sqlWeek.get(s).w, isoWeek(s).week, s);
    n++;
  }
  assert.ok(n > 25000);
  db.close();
});

test('raw ISO parity DOES break at a 53-week year; the anchored cycle never does', () => {
  // the problem the user described: W53 (odd) is followed by W1 (odd)
  assert.equal(isoParity('2026-12-28'), 'odd');
  assert.equal(isoParity('2027-01-04'), 'odd');
  assert.equal(isCycleBreak('2027-01-04'), true);
  assert.equal(isCycleBreak('2026-12-28'), false);
  assert.equal(isCycleBreak('2027-01-11'), false);

  // an "even weeks" slot anchored on 2026-W44: strictly every second Monday for 25 years, through 2026, 2032, 2037, 2043, 2048
  const anchor = '2026-10-26';
  assert.equal(isoParity(anchor), 'even');
  let previous = null, count = 0;
  for (let monday = '2024-01-01'; monday < '2051-01-01'; monday = addDays(monday, 7)) {
    const on = cycleOccurs(anchor, monday);
    if (previous !== null) assert.notEqual(on, previous, `two identical weeks in a row at ${monday}`);
    previous = on; count++;
  }
  assert.ok(count > 1400);
  // and across the boundary it skips the odd W53 and lands on W1 (which is odd by number): the two kinds swap names
  const occ = []; for (let m = '2026-12-07'; m <= '2027-02-01'; m = addDays(m, 7)) if (cycleOccurs(anchor, m)) occ.push(`${isoWeek(m).year}-W${String(isoWeek(m).week).padStart(2, '0')}`);
  assert.deepEqual(occ, ['2026-W50', '2026-W52', '2027-W01', '2027-W03', '2027-W05']);
});

test('anchorFor: "semaine paire" typed on the week you are looking at', () => {
  // looking at W44 (even)
  assert.equal(anchorFor('2026-10-28', 'even'), '2026-10-26');     // this very week
  assert.equal(anchorFor('2026-10-28', 'odd'), '2026-11-02');      // the next one
  // looking at 2027-W01 (odd, right after W53 which was odd too)
  assert.equal(anchorFor('2027-01-05', 'odd'), '2027-01-04');
  assert.equal(anchorFor('2027-01-05', 'even'), '2027-01-11');
});

test('"today" is the association\'s date, not the server\'s (Europe/Paris)', () => {
  assert.equal(todayIn('Europe/Paris', new Date('2026-10-25T22:30:00Z')), '2026-10-25');   // 23:30 in Paris (still CEST... DST ends 03:00 on the 25th)
  assert.equal(todayIn('Europe/Paris', new Date('2026-10-25T23:30:00Z')), '2026-10-26');   // 00:30 CET on the 26th
  assert.equal(todayIn('Europe/Paris', new Date('2026-12-31T23:30:00Z')), '2027-01-01');
  assert.equal(todayIn('UTC', new Date('2026-12-31T23:30:00Z')), '2026-12-31');
});

test('times', () => {
  assert.equal(toMinutes('08:30'), 510);
  assert.equal(durationMinutes('08:30', '12:30'), 240);
  assert.equal(durationMinutes('20:00', '24:00'), 240);
});
