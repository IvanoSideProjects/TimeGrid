import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ID, ACT } from './helpers.js';
import { zonedToEpoch } from '../src/lib/dates.js';
import { foldLine } from '../src/services/ical.js';

// v1.0 — lien d'agenda (D1), import (D3), récap : récup et heures par lieu (B2, B4). Server "today" = Monday 26 Oct 2026.
// Alice (4): Mon 08:30–12:30 Structure Nord (Sur_Site) · Tue 13:00–17:00 Usine Sud (Hors_Site) · Fri 14–18 Forge Delta even weeks (Teletravail)

const iso = (ms) => new Date(ms).toISOString();

test('zonedToEpoch: Paris wall time to UTC, winter, summer and the two clock changes', () => {
  assert.equal(iso(zonedToEpoch('2026-11-09', '08:30', 'Europe/Paris')), '2026-11-09T07:30:00.000Z');
  assert.equal(iso(zonedToEpoch('2026-07-01', '08:30', 'Europe/Paris')), '2026-07-01T06:30:00.000Z');
  assert.equal(iso(zonedToEpoch('2026-07-01', '24:00', 'Europe/Paris')), '2026-07-01T22:00:00.000Z');
  assert.equal(iso(zonedToEpoch('2026-10-25', '09:00', 'Europe/Paris')), '2026-10-25T08:00:00.000Z', 'the day clocks go back');
  assert.equal(iso(zonedToEpoch('2026-03-29', '09:00', 'Europe/Paris')), '2026-03-29T07:00:00.000Z', 'the day clocks go forward');
  assert.equal(iso(zonedToEpoch('2026-11-09', '08:30', 'UTC')), '2026-11-09T08:30:00.000Z');
});

test('iCalendar lines are folded at 75 octets without cutting an accented character', () => {
  const long = 'SUMMARY:' + 'é'.repeat(80);
  const folded = foldLine(long).split('\r\n');
  assert.ok(folded.length > 1 && folded.every((l) => Buffer.byteLength(l) <= 75));
  assert.ok(folded.slice(1).every((l) => l.startsWith(' ')));
  assert.equal(folded.map((l, i) => (i ? l.slice(1) : l)).join(''), long);
});

test('lien d\'agenda (D1): private link, expanded occurrences, levels of detail, regenerate and revoke', async () => {
  const s = await startServer({ logins: ['alice', 'bob', 'nord', 'admin'] });
  try {
    const alice = s.as('alice');
    assert.equal((await alice.get('/api/me/calendar-feed')).json.feed, null);
    assert.equal((await s.as('nord').post('/api/me/calendar-feed', {})).status, 403, 'a co-employeur has no timetable');
    const created = await alice.post('/api/me/calendar-feed', { detail: 'full' });
    assert.equal(created.status, 200, created.text);
    const path = created.json.feed.path;
    assert.match(path, /^\/api\/ical\/[A-Za-z0-9_-]{43}\.ics$/);

    // things worth seeing in the feed: a note, a Privé slot, a congé, a cancellation
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-28', start: '10:00', end: '11:00', activityId: 13, locationId: 1, comment: 'médecin' });
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-29', start: '09:00', end: '10:30', activityId: ACT.Nord, locationId: 2, comment: 'Point; équipe, à distance' });
    await alice.post('/api/leave', { from: '2026-11-03', to: '2026-11-03' });
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-11-02', status: 'cancelled', start: '08:30', end: '12:30', activityId: 1, locationId: 1, replaces: { eventId: 23, date: '2026-11-02' } });

    const res = await s.request('GET', path);                     // no cookie: what a calendar application does
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/calendar; charset=utf-8/);
    const text = res.text;
    assert.ok(text.startsWith('BEGIN:VCALENDAR\r\n') && text.endsWith('END:VCALENDAR\r\n'));
    assert.ok(text.split('\r\n').every((l) => Buffer.byteLength(l) <= 75), 'folded lines');
    const unfolded = text.replace(/\r\n /g, '');
    const events = unfolded.split('BEGIN:VEVENT').slice(1);
    const on = (day) => events.filter((e) => e.includes(`DTSTART:${day}`));
    // Monday 26 Oct 08:30 Paris (UTC+1 since the 25th) = 07:30Z; the week before was still summer time
    assert.equal(on('20261026T073000Z').length, 1);
    assert.match(on('20261026T073000Z')[0], /SUMMARY:Structure Nord\r\n[\s\S]*LOCATION:Sur_Site/);
    assert.equal(on('20261019T063000Z').length, 1, 'past weeks (31 days back), summer time');
    assert.equal(on('20261102T').length, 0, 'a cancelled slot is not published');
    assert.match(on('20261103T120000Z')[0], /SUMMARY:Congé · Usine Sud\r\nTRANSP:TRANSPARENT/);
    assert.match(on('20261028T090000Z')[0], /SUMMARY:Privé\r\n/);
    assert.ok(!/LOCATION/.test(on('20261028T090000Z')[0]), 'no place on a Privé slot');
    assert.match(on('20261029T080000Z')[0], /DESCRIPTION:Point\\; équipe\\, à distance/, 'text escaped');
    assert.ok(events.length > 100, 'a year ahead, every occurrence written out');
    const uids = events.map((e) => /UID:(.*)\r\n/.exec(e)[1]);
    assert.equal(new Set(uids).size, uids.length, 'unique, stable identifiers');
    assert.ok((await alice.get('/api/me/calendar-feed')).json.feed.lastReadAt, 'the person can see that the calendar reads it');

    // discreet mode: nothing but « Occupé »
    assert.equal((await alice.post('/api/me/calendar-feed', { detail: 'busy' })).json.feed.path, path, 'same link');
    const busy = (await s.request('GET', path)).text;
    assert.ok(/SUMMARY:Occupé/.test(busy) && !/Structure Nord|Usine Sud|Forge Delta|médecin|LOCATION|DESCRIPTION/.test(busy));
    assert.match(busy, /SUMMARY:Congé\r\n/);

    // regenerate: the old link dies at once; unknown / malformed tokens give nothing away
    const next = (await alice.post('/api/me/calendar-feed', { regenerate: true })).json.feed.path;
    assert.notEqual(next, path);
    assert.equal((await s.request('GET', path)).status, 404);
    assert.equal((await s.request('GET', next)).status, 200);
    assert.equal((await s.request('GET', '/api/ical/short.ics')).status, 404);
    assert.equal((await s.request('POST', next, { body: {} })).status, 405);
    // a deactivated account's link stops working; deleting it too
    await s.as('admin').patch(`/api/admin/users/${ID.alice}`, { isActive: false });
    assert.equal((await s.request('GET', next)).status, 404);
    await s.as('admin').patch(`/api/admin/users/${ID.alice}`, { isActive: true });
    await s.login('alice');
    assert.equal((await alice.del('/api/me/calendar-feed')).json.feed, null);
    assert.equal((await s.request('GET', next)).status, 404);
    assert.equal(s.db.get("SELECT count(*) AS n FROM audit_log WHERE action LIKE 'feed.%'").n, 3);
  } finally { await s.close(); }
});

test('import d\'agenda (D3): one-off entries, duplicates skipped, one journal line, undone in one click', async () => {
  const s = await startServer({ logins: ['alice', 'bob', 'admin'] });
  try {
    const alice = s.as('alice');
    const items = [
      { date: '2026-10-05', start: '09:00', end: '11:15', activityId: ACT.Nord, locationId: 1, comment: 'Réunion importée' },
      { date: '2026-12-01', start: '14:00', end: '16:00', activityId: ACT.Sud, locationId: 3 },
      { date: '2026-12-01', start: '14:00', end: '16:00', activityId: ACT.Sud, locationId: 3 },
    ];
    const r = await alice.post('/api/import', { items });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.json.created, r.json.skipped], [2, 1], 'the repeated line is skipped');
    const past = (await alice.get(`/api/schedule?user=${ID.alice}&from=2026-10-05&to=2026-10-05`)).json.days[0].items;
    assert.deepEqual(past.filter((i) => i.kind === 'ponctual').map((i) => [i.start, i.end, i.status, i.comment]), [['09:00', '11:15', 'active', 'Réunion importée']], 'a past date is fine: one-off entries');
    const again = await alice.post('/api/import', { items });
    assert.deepEqual([again.json.created, again.json.skipped, again.json.auditId], [0, 3, null], 'importing the same file twice changes nothing');

    assert.equal((await alice.post('/api/import', { items: [] })).json.error.code, 'NOTHING_TO_IMPORT');
    assert.equal((await alice.post('/api/import', { items: [{ ...items[0], activityId: ACT.Omega }] })).json.error.code, 'ACTIVITY_NOT_IN_LIST');
    assert.equal((await alice.post('/api/import', { items: [{ ...items[0], end: '08:00' }] })).json.error.code, 'INVALID_TIMES');
    assert.equal((await alice.post('/api/import', { userId: ID.bob, items })).status, 403);
    assert.equal((await alice.post('/api/import', { items: Array.from({ length: 501 }, () => items[0]) })).json.error.code, 'TOO_MANY_ITEMS');
    assert.equal((await s.as('admin').post('/api/import', { userId: ID.alice, items: [{ ...items[0], date: '2026-10-06', activityId: 13 }] })).status, 403, 'nobody imports a Privé slot for somebody else');

    assert.equal((await alice.post(`/api/history/${r.json.auditId}/revert`)).status, 200);
    assert.equal(s.db.get("SELECT count(*) AS n FROM events WHERE comment = 'Réunion importée'").n, 0);

    // with the « note obligatoire » rule, an imported entry without a note gets one
    await s.as('admin').put('/api/admin/settings', { noteRequired: true });
    await alice.post('/api/import', { items: [items[1]] });
    assert.equal(s.db.get("SELECT comment FROM events WHERE specific_date = '2026-12-01' AND user_id = ?", ID.alice).comment, 'Importé d\'un agenda');
  } finally { await s.close(); }
});

test('recap: récup shown but not counted (B2), hours really worked per place (B4)', async () => {
  const s = await startServer({ logins: ['alice', 'nord'] });
  try {
    const alice = s.as('alice');
    // week of 26 Oct: Monday Structure Nord becomes a récup; Tuesday Usine Sud worked at home instead of Hors_Site; Friday congé
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-26', status: 'recup', start: '08:30', end: '12:30', activityId: 1, locationId: 1, replaces: { eventId: 23, date: '2026-10-26' } });
    await alice.post('/api/events', { mode: 'ponctual', date: '2026-10-27', start: '13:00', end: '17:00', activityId: ACT.Sud, locationId: 2, replaces: { eventId: 24, date: '2026-10-27' } });
    await alice.post('/api/leave', { from: '2026-10-30', to: '2026-10-30' });
    const recap = (await alice.get('/api/recap?from=2026-10-26&to=2026-11-01')).json;
    const row = (id) => recap.rows.find((r) => r.activityId === id);
    assert.deepEqual([row(1).baselineMinutes, row(1).workedMinutes, row(1).recupMinutes, row(1).deltaMinutes], [240, 0, 240, -240]);
    assert.equal(recap.totals.recupMinutes, 240);
    assert.deepEqual(recap.locations.map((l) => [l.name, l.minutes]), [['Teletravail', 240]], 'only the hours really worked: no récup, no congé');
    const year = (await alice.get('/api/recap?from=2026-01-01&to=2026-11-01')).json;
    assert.ok(year.locations.find((l) => l.name === 'Sur_Site').minutes > 240, 'the yearly counter uses the same call');
    const led = (await s.as('nord').get('/api/recap?from=2026-10-26&to=2026-11-01')).json;
    assert.equal(led.rows.find((r) => r.userId === ID.alice).recupMinutes, 240);
    assert.ok(led.locations.every((l) => l.minutes > 0));
  } finally { await s.close(); }
});
