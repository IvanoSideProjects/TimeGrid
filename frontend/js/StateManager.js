// The client's single source of truth: who is signed in, what the user is looking at, and the last data the
// server gave us. Components read `state` and call the load* methods; they never touch fetch() themselves.
//
// Local Fallback Mode: every successful read is remembered (memory + localStorage snapshot). When the server
// cannot be reached, the same read returns the remembered copy flagged `stale: true`, so the screen keeps
// showing the last known data instead of going blank. The snapshot is wiped on sign-out (shared computers).

import { NetworkError } from './ApiClient.js';
import { addDays, mondayOf } from './util.js';

const SNAP_KEY = 'tg_snapshot_v1';
const PREF_KEY = 'tg_prefs_v1';
const MAX_SNAP_ENTRIES = 14;

const safe = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked: the app works without it */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

export class StateManager {
  constructor({ api }) {
    this.api = api;
    this.listeners = new Set();
    this.reads = new Map();            // key -> last good response (memory)
    this.state = {
      user: null, meta: null, employees: [],
      page: 'timetable',               // timetable | recap | global | history | admin
      mode: 'ponctual',                // ponctual | weekly | biweekly
      view: 'week',                    // week | workweek | month
      date: null,                      // any civil date inside the period on screen
      targetUserId: null,              // whose timetable is shown (admin / co-employeur may pick)
      recapPeriod: 'week', recapDate: null,
      offline: false,
      sidebarCollapsed: false,
      globalColorBy: 'activity',       // Vue Globale: colour bars by employer (activity) or by place
      globalGroup: 'all',              // Vue Globale: 'all' | 'byEmployer' (one section per co-employeur) | 'a:<activityId>'
    };
    const prefs = safe.get(PREF_KEY) || {};
    if (['week', 'workweek', 'month'].includes(prefs.view)) this.state.view = prefs.view;
    if (typeof prefs.sidebarCollapsed === 'boolean') this.state.sidebarCollapsed = prefs.sidebarCollapsed;
    if (['week', 'month'].includes(prefs.recapPeriod)) this.state.recapPeriod = prefs.recapPeriod;
    if (['activity', 'location'].includes(prefs.globalColorBy)) this.state.globalColorBy = prefs.globalColorBy;
    if (typeof prefs.globalGroup === 'string' && /^(all|byEmployer|[ag]:\d+)$/.test(prefs.globalGroup)) this.state.globalGroup = prefs.globalGroup;
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  set(patch) {
    Object.assign(this.state, patch);
    if ('view' in patch || 'sidebarCollapsed' in patch || 'recapPeriod' in patch || 'globalColorBy' in patch || 'globalGroup' in patch) {
      safe.set(PREF_KEY, { view: this.state.view, sidebarCollapsed: this.state.sidebarCollapsed, recapPeriod: this.state.recapPeriod, globalColorBy: this.state.globalColorBy, globalGroup: this.state.globalGroup });
    }
    for (const fn of this.listeners) fn(this.state, patch);
  }

  get today() { return this.state.meta?.today; }
  get isCoemployeur() { return this.state.user?.role === 'coemployeur'; }
  get isAdmin() { return this.state.user?.role === 'admin'; }
  get isOwnTimetable() { return this.state.targetUserId === this.state.user?.id; }
  /** May the signed-in account change the timetable on screen? (offline is handled separately: read-only) */
  get mayEditTarget() { return !this.isCoemployeur && (this.isOwnTimetable || this.isAdmin); }
  get canEdit() { return this.mayEditTarget && !this.state.offline; }
  employee(id) { return this.state.employees.find((e) => e.id === id) || null; }
  get target() { return this.employee(this.state.targetUserId); }

  /* ---------- reading with remembered fallback ---------- */
  async read(key, fetcher) {
    try {
      const data = await fetcher();
      this.reads.set(key, data);
      this.persistSnapshot();
      return { data, stale: false };
    } catch (e) {
      if (e instanceof NetworkError) {
        const kept = this.reads.get(key);
        if (kept !== undefined) return { data: kept, stale: true };
      }
      throw e;
    }
  }

  persistSnapshot() {
    const u = this.state.user;
    if (!u) return;
    const entries = [...this.reads.entries()].slice(-MAX_SNAP_ENTRIES);
    safe.set(SNAP_KEY, { userId: u.id, savedAt: Date.now(), user: u, meta: this.state.meta, employees: this.state.employees, reads: entries });
  }

  /** Called when /auth/me cannot be reached at page load: rebuild the screen from the last snapshot, if any. */
  restoreSnapshot() {
    const s = safe.get(SNAP_KEY);
    if (!s || !s.user) return null;
    this.reads = new Map(s.reads || []);
    this.set({ user: s.user, meta: s.meta, employees: s.employees || [], offline: true });
    this.initNavigation();
    return { user: s.user, savedAt: s.savedAt };
  }

  clearAll() {
    this.reads.clear(); safe.del(SNAP_KEY);
    this.set({ user: null, meta: null, employees: [], targetUserId: null, page: 'timetable', mode: 'ponctual', date: null, recapDate: null });
  }

  /* ---------- session start ---------- */
  async bootstrap(user) {
    this.set({ user });
    const [{ data: meta }, { data: emp }] = await Promise.all([
      this.read('meta', () => this.api.get('/meta')),
      this.read('employees', () => this.api.get('/employees')),
    ]);
    this.set({ meta, employees: emp.employees });
    this.initNavigation();
  }

  initNavigation() {
    const { user, employees } = this.state;
    let target = this.state.targetUserId;
    if (!target || !employees.some((e) => e.id === target)) {
      target = user.role === 'coemployeur' ? (employees[0]?.id ?? null) : user.id;
    }
    this.set({ targetUserId: target, date: this.state.date || this.today, recapDate: this.state.recapDate || this.today });
  }

  async refreshMeta() {
    const [{ data: meta }, { data: emp }] = await Promise.all([
      this.read('meta', () => this.api.get('/meta')),
      this.read('employees', () => this.api.get('/employees')),
    ]);
    this.set({ meta, employees: emp.employees });
    this.initNavigation();
  }

  /* ---------- data loaders ---------- */
  /** `date` is any day in the period; `template` = recurring slots only (weekly / bi-weekly editing). */
  schedule({ userId, from, to, template = false }) {
    const key = `schedule|${userId}|${from}|${to}|${template ? 't' : 'a'}`;
    return this.read(key, () => this.api.get('/schedule', { user: userId, from, to, view: template ? 'template' : undefined }));
  }
  global(date) { return this.read(`global|${mondayOf(date)}`, () => this.api.get('/global', { date })); }
  recap({ from, to, userId }) { return this.read(`recap|${from}|${to}|${userId ?? ''}`, () => this.api.get('/recap', { from, to, user: userId })); }
  overview({ from, to }) { return this.read(`overview|${from}|${to}`, () => this.api.get('/recap/overview', { from, to })); }
  history({ userId, before, limit = 50 } = {}) { return this.read(`history|${userId ?? ''}|${before ?? ''}`, () => this.api.get('/history', { user: userId, before, limit })); }

  /** After any successful write: forget cached reads so nothing stale is ever shown as fresh. */
  invalidateReads() { for (const k of [...this.reads.keys()]) if (!['meta', 'employees'].includes(k)) this.reads.delete(k); }

  /* ---------- colours: ONE per employer and ONE per place, set by an administrator, the same for everybody ---------- */
  /** Lists from /employees use `activityId`, the catalogue in /meta uses `id`: one accessor for both. */
  static aid(a) { return a.activityId ?? a.id; }
  activity(activityId) {
    return this.state.meta?.activities?.find((x) => StateManager.aid(x) === activityId)
      || this.state.employees.flatMap((e) => e.activities || []).find((x) => StateManager.aid(x) === activityId) || null;
  }
  colorForActivity(activityId) { return this.activity(activityId)?.color || '#6b7280'; }
  activityName(activityId) { return this.activity(activityId)?.name || 'Activité'; }
  locationOf(locationId) { return this.state.meta?.locations?.find((l) => l.id === locationId) || null; }
  /* ---------- v1.3: « Privé », absence types, groups, the association's rules ---------- */
  get privateId() { return this.state.meta?.privateActivityId ?? null; }
  isPrivate(activityId) { return activityId != null && activityId === this.privateId; }
  absenceType(id) { return this.state.meta?.absenceTypes?.find((t) => t.id === id) || null; }
  get absenceTypes() { return (this.state.meta?.absenceTypes || []).filter((t) => t.isActive); }
  get groups() { return this.state.meta?.groups || []; }
  get rules() { return this.state.meta?.rules || { noteRequired: false, alerts: null, halfDayCut: '13:00' }; }
  colorForLocation(locationId) { return this.locationOf(locationId)?.color || '#6b7280'; }

  /** The week on screen for the template editor etc. */
  get weekStart() { return mondayOf(this.state.date); }
  get weekEnd() { return addDays(this.weekStart, 6); }
}
