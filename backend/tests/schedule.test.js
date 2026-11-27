import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';
import { addDays } from '../src/lib/dates.js';

// Reference numbers produced by the prototype's own JavaScript (week Mon 12 - Sun 18 Oct 2026), hours: [expected, worked]
const PLAIN = {
  totals: { delphine: [28, 28], eliott: [33, 33], admin: [4, 4], alice: [12, 20], bob: [8, 13], charlie: [12, 12] },
  ledger: { delphine: [4, 4], eliott: [3.5, 3.5], admin: [4, 4], alice: [4, 8], bob: [4, 9], charlie: [8, 8] },
};
const SCENARIO = {   // + Alice swaps Structure Nord->Usine Sud on Mon 12, Bob takes a recup on Wed 14, Eliott's Thu 15 slot is cancelled
  totals: { delphine: [28, 28], eliott: [33, 31.5], admin: [4, 4], alice: [12, 20], bob: [8, 9], charlie: [12, 12] },
  ledger: { delphine: [4, 4], eliott: [3.5, 2], admin: [4, 4], alice: [4, 4], bob: [4, 5], charlie: [8, 8] },
};
const W = '?from=2026-10-12&to=2026-10-18';

async function overview(s, who) {
  const r = await s.as(who).get(`/api/recap/overview${W}`);
  assert.equal(r.status, 200);
  return Object.fromEntries(r.json.rows.map((x) => [x.name.toLowerCase(), [x.baselineMinutes / 60, x.workedMinutes / 60]]));
}
async function ledger(s) {
  const r = await s.as('nord').get(`/api/recap${W}`);
  assert.equal(r.status, 200);
  return Object.fromEntries(r.json.rows.map((x) => [x.name.toLowerCase(), [x.baselineMinutes / 60, x.workedMinutes / 60]]));
}

test('the API reproduces the prototype\'s recap, employee by employee (plain seed)', async () => {
  const s = await startServer({ logins: ['admin', 'nord', 'delphine'] });
  assert.deepEqual(await overview(s, 'admin'), PLAIN.totals);
  assert.deepEqual(await ledger(s), PLAIN.ledger, 'co-employeur ledger, built from the masked views only');
  const c = (await s.as('delphine').get(`/api/recap${W.replace('?', '?user=1&')}`)).json;
  assert.equal(c.kind, 'employee');
  assert.equal(c.totals.baselineMinutes / 60, 28);
  assert.equal(c.totals.balance, 'equilibre');
  await s.close();
});

test('swap + récup + cancellation scenario, created through the API, matches the prototype', async () => {
  const s = await startServer({ logins: ['admin', 'nord'] });
  const a = s.as('admin');
  const mk = (userId, activityId, date, start, end, status, replacesId) => a.post('/api/events', {
    userId, mode: 'ponctual', date, start, end, activityId, locationId: 1, status, comment: 'secret note', replaces: { eventId: replacesId, date } });
  assert.equal((await mk(ID.alice, ACT.Sud, '2026-10-12', '08:30', '12:30', 'active', 23)).status, 201);
  assert.equal((await mk(ID.bob, ACT.Nord, '2026-10-14', '08:00', '12:00', 'recup', 30)).status, 201);
  assert.equal((await mk(ID.eliott, ACT.Nord, '2026-10-15', '13:30', '15:00', 'cancelled', 19)).status, 201);
  assert.deepEqual(await overview(s, 'admin'), SCENARIO.totals);
  assert.deepEqual(await ledger(s), SCENARIO.ledger);
  const bob = (await a.get(`/api/schedule?user=${ID.bob}&from=2026-10-14&to=2026-10-14`)).json.days[0];
  assert.equal(bob.items.find((i) => i.status === 'recup').counted, false, 'récup is displayed but not counted');
  assert.equal(bob.workedMinutes, 0);
  assert.equal(bob.baselineMinutes, 240);
  await s.close();
});

test('Récup and cancellation cannot be confused: both are uncounted, only récup stays displayed as such', async () => {
  const s = await startServer({ logins: ['admin'] });
  const a = s.as('admin');
  await a.post('/api/events', { userId: ID.eliott, mode: 'ponctual', date: '2026-10-15', start: '13:30', end: '15:00', activityId: ACT.Nord, locationId: 1, status: 'cancelled', replaces: { eventId: 19, date: '2026-10-15' } });
  await a.post('/api/events', { userId: ID.eliott, mode: 'ponctual', date: '2026-10-14', start: '15:15', end: '17:15', activityId: ACT.Nord, locationId: 1, status: 'recup', replaces: { eventId: 17, date: '2026-10-14' } });
  const week = (await a.get(`/api/schedule?user=${ID.eliott}&from=2026-10-12&to=2026-10-18`)).json;
  const byDate = Object.fromEntries(week.days.map((d) => [d.date, d]));
  assert.deepEqual(byDate['2026-10-15'].items.filter((i) => i.status === 'cancelled').map((i) => i.counted), [false]);
  assert.deepEqual(byDate['2026-10-14'].items.filter((i) => i.status === 'recup').map((i) => i.counted), [false]);
  assert.equal(byDate['2026-10-14'].items.some((i) => i.kind === 'recurring' && i.start === '15:15'), false, 'the replaced slot is gone');
  assert.equal((week.days.reduce((t, d) => t + d.workedMinutes, 0)) / 60, 33 - 1.5 - 2);
  await s.close();
});

test('week view carries real dates, ISO week numbers and parity so the UI can drop "Jour 1 ... Jour 7"', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const r = (await s.as('delphine').get('/api/schedule?from=2026-10-26&to=2026-11-01')).json;
  assert.deepEqual(r.days.map((d) => d.date), ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']);
  assert.deepEqual(r.days.map((d) => d.weekday), [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(r.days.every((d) => d.isoWeek === 44 && d.parity === 'even'));
  assert.equal(r.weeks.length, 1);
  assert.equal(r.weeks[0].start, '2026-10-26');
  await s.close();
});

test('template view = the recurring slots as if nothing had been changed, over two real weeks', async () => {
  const s = await startServer({ logins: ['admin'] });
  const a = s.as('admin');
  await a.post('/api/events', { userId: ID.alice, mode: 'ponctual', date: '2026-10-12', start: '08:30', end: '12:30', activityId: ACT.Sud, locationId: 2, replaces: { eventId: 23, date: '2026-10-12' } });
  const actual = (await a.get(`/api/schedule?user=${ID.alice}&from=2026-10-12&to=2026-10-12`)).json.days[0];
  const tpl = (await a.get(`/api/schedule?user=${ID.alice}&from=2026-10-12&to=2026-10-25&view=template`)).json;
  assert.equal(tpl.days.length, 14);
  assert.deepEqual(tpl.days[0].items.map((i) => [i.eventId, i.kind]), [[23, 'recurring']]);
  assert.equal(actual.items.some((i) => i.eventId === 23), false);
  assert.equal(tpl.days.flatMap((d) => d.items).every((i) => i.kind === 'recurring'), true);
  // alternating weeks are visible: Thursday's odd slot (25) only in the odd week (19-25 Oct), Friday's even slot (26) only in the even one
  const where = (id) => tpl.days.filter((d) => d.items.some((i) => i.eventId === id)).map((d) => d.date);
  assert.deepEqual(where(25), ['2026-10-22']);
  assert.deepEqual(where(26), ['2026-10-16']);
  await s.close();
});

test('bi-weekly slots alternate strictly across the 53-week year boundary (2026 -> 2027), with the swap flagged', async () => {
  const s = await startServer({ logins: ['admin'], now: '2026-10-26T10:00:00Z' });
  const a = s.as('admin');
  // Looking at week 44 (even), create "semaine paire" for Delphine on Tuesdays
  const created = await a.post('/api/events', { userId: ID.delphine, mode: 'biweekly_even', dayOfWeek: 1, start: '18:00', end: '19:00', activityId: ACT.Delta, locationId: 2, referenceDate: '2026-10-28' });
  assert.equal(created.status, 201);
  assert.equal(created.json.event.cycle_anchor, '2026-10-26');
  assert.equal(created.json.event.valid_from, '2026-10-26');
  // (ranges are capped at 70 days, so read the 19 weeks in two calls)
  const part1 = (await a.get(`/api/schedule?user=${ID.delphine}&from=2026-10-26&to=2026-12-27&view=template`)).json;
  const part2 = (await a.get(`/api/schedule?user=${ID.delphine}&from=2026-12-28&to=2027-03-07&view=template`)).json;
  const sched = { days: [...part1.days, ...part2.days], weeks: [...part1.weeks, ...part2.weeks] };
  const tuesdays = sched.days.filter((d) => d.items.some((i) => i.start === '18:00'));
  const label = (d) => `${d.isoYear}-W${String(d.isoWeek).padStart(2, '0')}`;
  assert.deepEqual(tuesdays.map(label), [
    '2026-W44', '2026-W46', '2026-W48', '2026-W50', '2026-W52', '2027-W01', '2027-W03', '2027-W05', '2027-W07', '2027-W09']);
  // exactly 14 days apart, no matter what the week numbers say
  for (let i = 1; i < tuesdays.length; i++) assert.equal(tuesdays[i].date, addDays(tuesdays[i - 1].date, 14));
  // the slot is labelled with the parity of the week it APPEARS in (what the user sees on the calendar)
  assert.equal(tuesdays[0].items.find((i) => i.start === '18:00').editMode, 'biweekly_even');
  assert.equal(tuesdays[5].items.find((i) => i.start === '18:00').editMode, 'biweekly_odd', 'after the swap it shows up in odd weeks');
  // the weeks are flagged: only 2027-W01 repeats the parity of the week before it
  assert.deepEqual(sched.weeks.filter((w) => w.cycleSwap).map((w) => w.start), ['2027-01-04']);
  assert.equal(sched.weeks.find((w) => w.start === '2026-12-28').isoWeek, 53);
  await s.close();
});

test('seeded legacy bi-weekly slots keep alternating through the year change too (and swap names)', async () => {
  const s = await startServer({ logins: ['admin'] });
  const tpl = (await s.as('admin').get(`/api/schedule?user=${ID.delphine}&from=2026-12-01&to=2027-01-31&view=template`)).json;
  const wed = tpl.days.filter((d) => d.items.some((i) => i.eventId === 7)).map((d) => d.date);        // "even weeks", Wednesday
  const fri = tpl.days.filter((d) => d.items.some((i) => i.eventId === 9)).map((d) => d.date);        // "odd weeks", Friday
  // worked out by hand from the calendar: even weeks 50 and 52, then the rhythm continues two weeks later in
  // 2027-W01 (which is odd by number: the two kinds of weeks have swapped names), then 2027-W03
  assert.deepEqual(wed, ['2026-12-09', '2026-12-23', '2027-01-06', '2027-01-20']);
  // odd weeks 49, 51, 53, then 2027-W02 and 2027-W04
  assert.deepEqual(fri, ['2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15', '2027-01-29']);
  const gaps = (a) => a.slice(1).map((d, i) => (Date.parse(d) - Date.parse(a[i])) / 86400000);
  assert.deepEqual(gaps(wed), [14, 14, 14]);
  assert.deepEqual(gaps(fri), [14, 14, 14, 14]);
  await s.close();
});

test('month view: a 6-week grid in one call; ranges are bounded', async () => {
  const s = await startServer({ logins: ['delphine'] });
  const c = s.as('delphine');
  assert.equal((await c.get('/api/schedule?from=2026-10-26&to=2026-12-06')).json.days.length, 42);
  assert.equal((await c.get('/api/schedule?from=2026-01-01&to=2026-12-31')).json.error.code, 'RANGE_TOO_LARGE');
  assert.equal((await c.get('/api/schedule?from=2026-10-26&to=2026-10-01')).json.error.code, 'INVALID_RANGE');
  await s.close();
});

test('recap over a whole month and a year works and is arithmetic on minutes (no float drift)', async () => {
  const s = await startServer({ logins: ['eliott'] });
  const m = (await s.as('eliott').get('/api/recap?from=2026-10-01&to=2026-10-31')).json;
  assert.ok(Number.isInteger(m.totals.baselineMinutes) && Number.isInteger(m.totals.workedMinutes));
  const y = (await s.as('eliott').get('/api/recap?from=2026-01-01&to=2026-12-31')).json;
  assert.ok(y.totals.baselineMinutes > m.totals.baselineMinutes * 8);
  assert.equal(y.rows.reduce((t, r) => t + r.baselineMinutes, 0), y.totals.baselineMinutes);
  await s.close();
});
