// Entry point: builds the modules, wires the toolbar, decides what to draw for the current page.
// Data always flows  API → StateManager → renderer ; user actions flow  renderer → EventActions → API → refresh().

import { createApi, NetworkError } from './ApiClient.js';
import { StateManager } from './StateManager.js';
import { AuthManager } from './AuthManager.js';
import { OfflineBanner } from './OfflineBanner.js';
import { GridRenderer } from './GridRenderer.js';
import { MonthRenderer } from './MonthRenderer.js';
import { GlobalViewRenderer } from './GlobalViewRenderer.js';
import { RecapRenderer } from './RecapRenderer.js';
import { ModalController } from './ModalController.js';
import { HistoryPanel } from './HistoryPanel.js';
import { AdminPanel } from './AdminPanel.js';
import { openExportModal } from './ImportExport.js';
import { saveEvent } from './EventActions.js';
import { parityOf } from './EventActions.js';
import { openModal, toast, modalOpen } from './Ui.js';
import { hideTooltips } from './Tooltip.js';
import { openSwapDialog, openCopyWeekDialog, openPeriodsDialog } from './WeekTools.js';
import { ProfilePage } from './ProfilePage.js';
import { Statement, statementMonthStep } from './Statement.js';
import { openCalendarDialog } from './Calendar.js';
import { initDisplay, openDisplayDialog } from './Display.js';
import {
  esc, addDays, mondayOf, addMonths, firstOfMonth, lastOfMonth, daysBetween, frShort, frMonthYear, isoWeekOf, yearOf,
  weekdayOf, minutesToTime, parityLabelFr, roleLabel, planningAlerts,
} from './util.js';

const $ = (id) => document.getElementById(id);
const api = createApi();
const store = new StateManager({ api });

/* ---------- Local Fallback Mode ---------- */
const banner = new OfflineBanner({
  el: $('offlineBanner'), api,
  onRecovered: () => { store.set({ offline: false }); paintServerStatus(); toast('Connexion rétablie', 'success'); refreshAll(); },
});
api.hooks.onUnreachable = () => { store.set({ offline: true }); banner.enter(); paintServerStatus(); };
api.hooks.onReachable = () => { if (banner.offline) banner.leave(); };
api.hooks.onUnauthenticated = (e) => { if (store.state.user) { toast('Votre session a expiré, reconnectez-vous.', 'warn'); signedOut('Votre session a expiré. Veuillez vous reconnecter.'); } };
api.hooks.onPasswordChangeRequired = () => auth.restore();

const auth = new AuthManager({ api, root: $('authRoot'), onSignedIn: (user) => startApp(user), onSignedOut: () => { store.clearAll(); $('app').classList.add('hidden'); hideTooltips(); } });
function signedOut(msg) { store.clearAll(); $('app').classList.add('hidden'); auth.showLogin(msg); }

/* ---------- components ---------- */
const grid = new GridRenderer({
  container: $('timetableContainer'), store,
  onSlotClick: (date, mins) => openCreate(date, mins),
  onItemClick: (item, date) => openEdit(item, date),
  onItemChange: (item, date, newDate, start, end) => commitDrag(item, date, newDate, start, end),
});
const month = new MonthRenderer({ container: $('monthContainer'), store, onDayClick: (date) => openCreate(date, 9 * 60), onItemClick: (item, date) => openEdit(item, date) });
const globalView = new GlobalViewRenderer({
  container: $('globalGridContainer'), legend: $('locationLegendContainer'), store,
  onColorBy: (k) => { store.set({ globalColorBy: k }); refresh(); },
  onGroup: (g) => { store.set({ globalGroup: g }); refresh(); },
  // A5: one's own row (any row for an administrator) is editable from the Vue Globale, in ponctual mode
  canEditRow: (uid) => store.canEdit && (uid === store.state.user.id || store.isAdmin),
  onCellClick: (uid, date, mins) => { store.set({ targetUserId: uid }); modal.open({ appMode: 'ponctual', date, start: minutesToTime(Math.min(mins, 1380)), end: minutesToTime(Math.min(1440, mins + 60)), parity: parityOf(date) }); },
  onBarClick: (uid, item, date) => { store.set({ targetUserId: uid }); openEdit(item, date, { appMode: 'ponctual' }); },
  onProfile: (uid) => openProfile(uid),
});
const recapView = new RecapRenderer({ container: $('recapRoot'), store, onPick: (id) => { store.set({ targetUserId: id }); refresh(); } });
const changed = async ({ refreshMeta } = {}) => { store.invalidateReads(); if (refreshMeta) await store.refreshMeta(); await refresh(); };
const modal = new ModalController({
  store, api, onChanged: changed,
  onRequestPonctualMode: () => setMode('ponctual'),
  onSwap: (date) => openSwap(date),
});
// B5 profile page and B6 monthly statement: which person / month / co-employeur they show (kept for this visit only)
const extra = { profileUserId: null, statementUserId: null, statementDate: null, statementFilter: null, recapFilter: null };
const profile = new ProfilePage({
  root: $('profileRoot'), store, api,
  onTimetable: (uid) => { store.set({ targetUserId: uid }); grid.data = null; setPage('timetable'); },
  onStatement: (uid) => openStatement(uid),
  onCalendar: () => openCalendar(),
});
const statement = new Statement({
  root: $('statementRoot'), store,
  onNav: (dir) => { extra.statementDate = statementMonthStep(extra.statementDate || store.today, dir, store.today); refresh(); },
  onFilter: (id) => { extra.statementFilter = id; refresh(); },
});
function openProfile(uid) { extra.profileUserId = uid ?? store.state.user.id; setPage('profile'); }
function openStatement(uid) {
  extra.statementUserId = store.isAdmin ? (uid ?? store.state.targetUserId) : store.state.user.id;
  if (store.isAdmin && extra.statementUserId != null) store.set({ targetUserId: extra.statementUserId });
  extra.statementFilter = null;
  setPage('statement');
}
function openCalendar() {
  if (store.state.offline) { toast('Mode local de secours : indisponible tant que le serveur est injoignable.', 'warn'); return; }
  openCalendarDialog({ store, api, onChanged: changed });
}
const history = new HistoryPanel({ root: $('historyRoot'), store, api, onChanged: async () => { store.invalidateReads(); await store.refreshMeta().catch(() => {}); } });
const admin = new AdminPanel({ root: $('adminRoot'), store, api, onChanged: async () => { store.invalidateReads(); await store.refreshMeta().catch(() => {}); } });

/* ---------- navigation model ---------- */
function navItems() {
  const role = store.state.user.role;
  const items = [['timetable', 'Grille d\'Emploi du Temps', 'fa-calendar-week'], ['recap', 'Rapport Récapitulatif', 'fa-chart-pie'], ['statement', 'Relevé mensuel', 'fa-file-lines'], ['global', 'Vue Globale', 'fa-users']];
  if (role !== 'coemployeur') items.splice(1, 0, ['profile', 'Mon profil', 'fa-id-badge']);
  if (role !== 'coemployeur') items.push(['history', 'Historique', 'fa-clock-rotate-left']);
  if (role === 'admin') items.push(['admin', 'Administration', 'fa-user-gear']);
  return items;
}
const PAGE_TITLES = { timetable: ['Grille d\'Emploi du Temps', ''], recap: ['Rapport Récapitulatif', 'Heures du modèle et heures effectuées'],
  profile: ['Profil', 'Planning, co-employeurs, heures et modifications'], statement: ['Relevé mensuel', 'Feuille A4 à imprimer ou enregistrer en PDF'], global: ['Vue Globale', 'Toute l\'équipe sur une semaine'], history: ['Historique', 'Journal des modifications et annulations'], admin: ['Administration', 'Comptes, listes de co-employeurs, activités et lieux'] };

function paintNav() {
  const cur = store.state.page;
  $('navList').innerHTML = navItems().map(([k, label, ic]) => `<button data-nav="${k}" class="w-full flex items-center space-x-3 px-3.5 py-3 rounded-xl font-semibold text-xs ${k === cur ? 'bg-brand-600 text-white shadow-md shadow-brand-600/30' : 'text-slate-400 hover:text-white hover:bg-slate-800'}"><i class="fa-solid ${ic} text-base flex-none"></i><span class="sidebar-text-element whitespace-nowrap">${label}</span></button>`).join('');
  $('navList').querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.nav;
    if (k === 'profile') openProfile(store.state.user.id);
    else if (k === 'statement') openStatement();
    else setPage(k);
  }));
}

function paintChrome() {
  const { user, page, sidebarCollapsed } = store.state;
  $('sidebar').classList.toggle('sidebar-collapsed', sidebarCollapsed);
  $('sidebarToggleIcon').className = `fa-solid ${sidebarCollapsed ? 'fa-angles-right' : 'fa-angles-left'} text-sm`;
  $('sideAvatar').textContent = (user.name || '?').charAt(0).toUpperCase(); $('sideAvatar').style.backgroundColor = user.color;
  $('sideUserName').textContent = user.name; $('sideUserRole').textContent = roleLabel(user.role);
  paintNav(); paintServerStatus();
  for (const p of ['timetable', 'recap', 'profile', 'statement', 'global', 'history', 'admin']) $(`page-${p}`).classList.toggle('hidden', p !== page);
  $('pageTitle').textContent = page === 'profile' && extra.profileUserId !== user.id ? `Profil de ${store.employee(extra.profileUserId)?.name ?? ''}` : PAGE_TITLES[page][0];
  $('pageSubtitle').textContent = page === 'timetable'
    ? (store.isOwnTimetable ? '' : `Planning de ${store.target?.name ?? ''}${store.mayEditTarget ? '' : ' — lecture seule'}`)
    : PAGE_TITLES[page][1];
  $('calendarBtn').classList.toggle('hidden', store.isCoemployeur);
  // employee picker: everybody may look at any colleague's timetable; the recap and statement of others stay with admins
  const showPicker = page === 'timetable' || (['recap', 'statement'].includes(page) && store.isAdmin);
  $('targetWrap').classList.toggle('hidden', !showPicker);
  if (showPicker) {
    $('targetSelect').innerHTML = store.state.employees.map((e) => `<option value="${e.id}" ${e.id === store.state.targetUserId ? 'selected' : ''}>${esc(e.name)}</option>`).join('');
  }
}

function paintServerStatus() {
  $('serverStatus').innerHTML = store.state.offline
    ? '<span class="w-2 h-2 rounded-full bg-amber-400"></span><span>Mode local de secours</span>'
    : '<span class="w-2 h-2 rounded-full bg-emerald-400"></span><span>Connecté au serveur</span>';
}

/* ---------- toolbar (timetable) ---------- */
function paintToolbar() {
  const { mode, view } = store.state;
  const editable = store.mayEditTarget;
  $('modeTabs').classList.toggle('hidden', !editable);
  $('leaveBtn').classList.toggle('hidden', !editable);
  $('periodsBtn').classList.toggle('hidden', store.isCoemployeur);
  $('swapBtn').classList.toggle('hidden', !editable || mode !== 'ponctual');
  $('copyWeekBtn').classList.toggle('hidden', !editable || mode !== 'ponctual' || view === 'month');
  $('modeTabs').innerHTML = [['ponctual', 'Ponctuel'], ['weekly', 'Hebdomadaire'], ['biweekly', 'Bi-hebdomadaire']].map(([k, l]) =>
    `<button data-mode="${k}" class="px-3.5 py-1.5 rounded-lg ${mode === k ? 'bg-white text-indigo-700 shadow' : 'text-slate-500 hover:text-slate-800'}">${l}</button>`).join('');
  $('modeTabs').querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('viewTabs').innerHTML = [['week', 'Semaine'], ['workweek', 'Semaine de travail'], ['month', 'Mois']].map(([k, l]) =>
    `<button data-view="${k}" class="px-3 py-1.5 rounded-lg ${view === k ? 'bg-white text-indigo-700 shadow' : 'text-slate-500 hover:text-slate-800'}">${l}</button>`).join('');
  $('viewTabs').querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  paintDateLabel('dateLabel', 'weekBadge');
}

function weekBadgeInfo(date) {
  const w = isoWeekOf(date), p = parityOf(date);
  return { text: `Semaine ${w.isoWeek} · ${parityLabelFr(p)}`, cls: p === 'odd' ? 'bg-amber-100 text-amber-800' : 'bg-sky-100 text-sky-800' };
}
function paintDateLabel(labelId, badgeId) {
  const { view, date, page } = store.state;
  const el = $(labelId), badge = $(badgeId);
  if (page === 'timetable' && view === 'month') { el.textContent = frMonthYear(date); badge.classList.add('hidden'); return; }
  const mon = mondayOf(date), sun = addDays(mon, 6);
  const end = (page === 'timetable' && view === 'workweek') ? addDays(mon, 4) : sun;
  el.textContent = `${frShort(mon)} – ${frShort(end)} ${yearOf(end)}`;
  const info = weekBadgeInfo(date);
  badge.classList.remove('hidden'); badge.textContent = info.text; badge.className = `text-[0.625rem] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${info.cls}`;
}

function setPage(page) { hideTooltips(); store.set({ page }); paintChrome(); refresh(); }
function setMode(mode) {
  const patch = { mode };
  if (mode !== 'ponctual' && store.state.view === 'month') patch.view = 'week';   // recurring slots are edited week by week
  store.set(patch); paintToolbar(); refresh();
}
function setView(view) {
  const patch = { view };
  if (view === 'month' && store.state.mode !== 'ponctual') patch.mode = 'ponctual';
  store.set(patch); paintToolbar(); refresh();
}
function navigate(dir) {
  const { page, view, date } = store.state;
  if (page === 'timetable' && view === 'month') store.set({ date: dir === 0 ? store.today : addMonths(date, dir) });
  else store.set({ date: dir === 0 ? store.today : addDays(date, 7 * dir) });
  paintToolbar(); refresh();
}

/* ---------- ranges ---------- */
function weekRange(date) { const from = mondayOf(date); return { from, to: addDays(from, 6) }; }
function monthGridRange(date) {
  const first = firstOfMonth(date), from = mondayOf(first), last = lastOfMonth(first);
  const weeks = Math.ceil((daysBetween(from, last) + 1) / 7);
  return { from, to: addDays(from, weeks * 7 - 1) };
}
function recapRange() {
  const { recapPeriod, recapDate } = store.state;
  if (recapPeriod === 'month') { const f = firstOfMonth(recapDate); return { from: f, to: lastOfMonth(f), label: frMonthYear(f) }; }
  const r = weekRange(recapDate); return { ...r, label: `${frShort(r.from)} – ${frShort(r.to)} ${yearOf(r.to)} (semaine ${isoWeekOf(r.from).isoWeek})` };
}

/* ---------- drawing ---------- */
let token = 0;
let lastTimetable = null;      // { data, range } for export / drag
let alertsNow = { byDate: new Map(), week: [] };   // A8 warnings of the week on screen

async function refresh() {
  if (!store.state.user) return;
  const my = ++token, page = store.state.page;
  try {
    if (page === 'timetable') await drawTimetable(my);
    else if (page === 'recap') await drawRecap(my);
    else if (page === 'global') await drawGlobal(my);
    else if (page === 'profile') { paintChrome(); await profile.load(extra.profileUserId ?? store.state.user.id); }
    else if (page === 'statement') { paintChrome(); await statement.load({ date: extra.statementDate || store.today, userId: extra.statementUserId ?? store.state.user.id, filterId: extra.statementFilter }); }
    else if (page === 'history') await history.load();
    else if (page === 'admin') await admin.load();
  } catch (e) {
    if (my !== token) return;
    if (e instanceof NetworkError) {                             // the banner explains; period-based pages must not show another period's data
      if (['timetable', 'recap', 'global', 'profile', 'statement'].includes(page)) showUnavailable(page);
      return;
    }
    showPageError(page, e);
  }
}
function refreshAll() { store.invalidateReads(); store.refreshMeta().catch(() => {}).finally(() => { paintChrome(); refresh(); }); }

function showUnavailable(page) {
  const box = { timetable: store.state.view === 'month' ? $('monthContainer') : $('timetableContainer'), recap: $('recapRoot'), global: $('globalGridContainer'), profile: $('profileRoot'), statement: $('statementRoot') }[page];
  if (!box) return;
  box.innerHTML = `<div class="p-10 text-center space-y-2"><i class="fa-solid fa-cloud-slash text-3xl text-amber-400"></i>
    <p class="text-sm font-semibold text-slate-700">Cette période n'avait pas encore été chargée.</p>
    <p class="text-xs text-slate-500">Le serveur est injoignable : seules les périodes déjà consultées sont disponibles en mode local. Revenez à une période déjà affichée ou attendez le retour de la connexion (elle est retentée automatiquement).</p></div>`;
  if (page === 'timetable') { grid.data = null; paintToolbar(); }
  if (page !== 'timetable') paintChrome();
}

function showPageError(page, e) {
  const box = { timetable: $('timetableContainer'), recap: $('recapRoot'), global: $('globalGridContainer'), profile: $('profileRoot'), statement: $('statementRoot'), history: $('historyRoot'), admin: $('adminRoot') }[page];
  if (!box) return;
  box.innerHTML = `<div class="p-10 text-center space-y-3"><i class="fa-solid fa-circle-exclamation text-3xl text-red-400"></i><p class="text-sm text-slate-700">${esc(e.message || 'Erreur inattendue.')}</p><button id="retryBtn" class="px-4 py-2 text-xs font-semibold border border-slate-200 rounded-xl hover:bg-slate-50">Réessayer</button></div>`;
  box.querySelector('#retryBtn').addEventListener('click', refresh);
}

function paintModeBanner(data) {
  const el = $('modeBanner'), { mode, view } = store.state;
  const notes = [];
  let tone = 'bg-indigo-50 border-indigo-100 text-indigo-900';
  const today = store.today, weekEnd = addDays(mondayOf(store.state.date), 6);
  if (!store.mayEditTarget) {
    notes.push(store.isCoemployeur
      ? '<i class="fa-solid fa-eye mr-1.5"></i>Lecture seule : vous voyez le planning de toute l\'équipe. Choisissez un salarié dans la liste « Planning de ».'
      : `<i class="fa-solid fa-eye mr-1.5"></i>Lecture seule : planning de <b>${esc(store.target?.name || '')}</b>. Vous ne pouvez modifier que le vôtre.`);
  } else if (mode === 'weekly' || mode === 'biweekly') {
    if (weekEnd < today) { tone = 'bg-amber-50 border-amber-100 text-amber-900'; notes.push('<i class="fa-solid fa-triangle-exclamation mr-1.5"></i>Semaine passée : une modification du modèle faite ici s\'applique <b>à partir du lundi de cette semaine</b> et recalcule les heures des jours passés. Une confirmation vous sera demandée. Pour une seule date, utilisez le mode <b>Ponctuel</b>.'); }
    else {
      const info = weekBadgeInfo(store.state.date);
      notes.push(mode === 'weekly'
        ? '<i class="fa-solid fa-repeat mr-1.5"></i>Modèle <b>hebdomadaire</b> : un créneau créé ou modifié ici se répète chaque semaine, <b>à partir d\'aujourd\'hui ou de la semaine affichée</b>.'
        : `<i class="fa-solid fa-repeat mr-1.5"></i>Modèle <b>bi-hebdomadaire</b> : un créneau créé ici se répète <b>une semaine sur deux, à partir de la semaine affichée (${esc(info.text.toLowerCase())})</b>. Les créneaux hebdomadaires sont estompés.`);
    }
  } else if (store.isAdmin && !store.isOwnTimetable) notes.push(`<i class="fa-solid fa-user-pen mr-1.5"></i>Vous modifiez le planning de <b>${esc(store.target?.name || '')}</b>.`);
  if ((data?.weeks || []).some((w) => w.cycleSwap)) {
    notes.push('<i class="fa-solid fa-arrows-rotate mr-1.5"></i>Passage 53 → 1 : après une année à 53 semaines, les semaines paires et impaires <b>échangent leur nom</b> pour que l\'alternance une semaine sur deux ne soit jamais rompue.');
  }
  // A2: which timetable the week on screen follows
  const inPeriods = [...new Set((data?.days || []).map((d) => d.periodId).filter(Boolean))].map((id) => data.periods?.find((p) => p.id === id)).filter(Boolean);
  if (inPeriods.length) {
    const p = inPeriods.map((x) => `« ${esc(x.name)} » (${esc(frShort(x.from))} – ${esc(frShort(x.to))})`).join(', ');
    notes.push(`<i class="fa-solid fa-calendar-days mr-1.5"></i>Période ${p} : ${mode === 'ponctual' ? 'cette semaine suit le planning de la période.' : 'en mode Hebdomadaire ou Bi-hebdomadaire, vous modifiez <b>le planning de la période</b>, pas le planning habituel.'}`);
  }
  // A8: planning alerts (warnings only, thresholds set by an administrator)
  if (alertsNow.week.length || alertsNow.byDate.size) {
    tone = 'bg-amber-50 border-amber-100 text-amber-900';
    const daysWith = [...alertsNow.byDate.entries()].map(([d, list]) => `${esc(frShort(d))} : ${list.map(esc).join(', ')}`);
    notes.push(`<span data-alerts><i class="fa-solid fa-triangle-exclamation mr-1.5"></i><b>À vérifier</b> — ${[...alertsNow.week.map(esc), ...daysWith].join(' · ')}</span>`);
  }
  el.classList.toggle('hidden', !notes.length);
  el.className = `flex-none px-6 py-2 text-xs border-b space-y-1 ${tone} ${notes.length ? '' : 'hidden'}`;
  el.innerHTML = notes.map((n) => `<div>${n}</div>`).join('');
}

async function drawTimetable(my) {
  const { view, targetUserId } = store.state;
  const mode = store.mayEditTarget ? store.state.mode : 'ponctual';      // someone else's timetable: the real week only
  if (targetUserId == null) { $('timetableContainer').innerHTML = '<div class="p-10 text-center text-slate-400 text-sm">Aucun planning à afficher.</div>'; return; }
  const isMonth = view === 'month', template = !isMonth && mode !== 'ponctual';
  const range = isMonth ? monthGridRange(store.state.date) : weekRange(store.state.date);
  const { data } = await store.schedule({ userId: targetUserId, ...range, template });
  if (my !== token) return;
  lastTimetable = { data, range, template };
  alertsNow = isMonth || template || !store.mayEditTarget ? { byDate: new Map(), week: [] } : planningAlerts(data.days, store.rules.alerts);
  $('timetableContainer').classList.toggle('hidden', isMonth);
  $('monthContainer').classList.toggle('hidden', !isMonth);
  paintChrome(); paintToolbar(); paintModeBanner(data);
  const editable = store.canEdit, clickable = store.mayEditTarget;
  if (isMonth) month.render(data, { monthPrefix: store.state.date.slice(0, 7), editable, clickable });
  else {
    const first = !grid.data;
    grid.render(data, { workweek: view === 'workweek', userId: targetUserId, editable, clickable, template, alerts: alertsNow.byDate, dim: (it) => mode === 'biweekly' && it.mode === 'weekly' });
    if (first) grid.scrollToWorkingHours();
  }
}

async function drawGlobal(my) {
  const { data } = await store.global(store.state.date);
  if (my !== token) return;
  paintChrome(); paintDateLabel('gLabel', 'gBadge');
  globalView.render(data);
}

async function drawRecap(my) {
  const { from, to, label } = recapRange();
  const { recapPeriod } = store.state;
  const isAdmin = store.isAdmin, masked = store.isCoemployeur;
  const userId = masked ? null : (isAdmin ? store.state.targetUserId : store.state.user.id);
  const who = isAdmin ? userId : undefined;
  const yearFrom = `${to.slice(0, 4)}-01-01`;                   // B4: hours per place since 1 January
  const [r0, rYear, rOver, rSched] = await Promise.all([
    store.recap({ from, to, userId: who }),
    masked ? null : store.recap({ from: yearFrom, to, userId: who }),
    isAdmin ? store.overview({ from, to }) : null,
    !masked && userId != null ? store.schedule({ userId, from, to, template: false }) : null,
  ]);
  if (my !== token) return;
  paintChrome();
  recapView.render({
    recap: r0.data, yearRecap: rYear?.data, overview: rOver?.data ?? null, schedule: rSched?.data ?? null, userId, label, period: recapPeriod,
    filterId: extra.recapFilter, onFilter: (id) => { extra.recapFilter = id; refresh(); },
    onPeriod: (p) => { store.set({ recapPeriod: p }); refresh(); },
    onNav: recapNav,
  });
}
function recapNav(dir) {
  const d = store.state.recapDate;
  store.set({ recapDate: dir === 0 ? store.today : (store.state.recapPeriod === 'month' ? addMonths(d, dir) : addDays(d, 7 * dir)) });
  refresh();
}

/* ---------- editing ---------- */
function guardEdit() {
  if (store.state.offline) { toast('Mode local de secours : lecture seule tant que le serveur est injoignable.', 'warn'); return false; }
  if (!store.canEdit) return false;
  return true;
}
function parityFor(date) { return lastTimetable?.data.days.find((d) => d.date === date)?.parity || parityOf(date); }

/** A2: the period whose timetable applies on this date of the week on screen, or null. */
function periodOn(date) {
  const d = lastTimetable?.data.days.find((x) => x.date === date);
  return d?.periodId ? lastTimetable.data.periods?.find((p) => p.id === d.periodId) || null : null;
}

function openCreate(date, mins) {
  if (!guardEdit()) return;
  const start = minutesToTime(Math.min(mins, 1380)), end = minutesToTime(Math.min(1440, mins + 60));
  const template = store.state.mode !== 'ponctual' && store.state.view !== 'month';
  modal.open({ appMode: store.state.mode, date, start, end, parity: parityFor(date), period: template ? periodOn(date) : null });
}
function openEdit(item, date, override = {}) {
  if (!store.mayEditTarget) return;
  if (item.masked) {
    toast(item.masked === 'private' ? `Créneau « Privé » : seule ${store.target?.name || 'la personne concernée'} peut le modifier.` : 'Détail non partagé avec vous.', 'info');
    return;
  }
  if (store.state.offline) { toast('Mode local de secours : lecture seule.', 'warn'); }
  const holiday = lastTimetable?.data.days.find((d) => d.date === date)?.holiday || null;
  const appMode = override.appMode || (store.state.view === 'month' ? 'ponctual' : store.state.mode);
  modal.open({ appMode, date, item, parity: parityFor(date), holiday, period: appMode !== 'ponctual' ? periodOn(date) : null, ...override });
}
function openLeave() {
  if (!guardEdit()) return;
  const mon = mondayOf(store.state.date);
  modal.openLeave({ from: mon, to: addDays(mon, 4) });
}
function openSwap(date) {
  if (!guardEdit()) return;
  openSwapDialog({ store, api, onChanged: changed, date: date || (lastTimetable?.data.days.some((d) => d.date === store.today) ? store.today : mondayOf(store.state.date)) });
}
function openCopyWeek() { if (guardEdit()) openCopyWeekDialog({ store, api, onChanged: changed }); }
function openPeriods() {
  openPeriodsDialog({
    store, api, onChanged: changed,
    onGoTo: (p) => { store.set({ date: p.from, mode: store.mayEditTarget ? (store.state.mode === 'ponctual' ? 'weekly' : store.state.mode) : 'ponctual', view: store.state.view === 'month' ? 'week' : store.state.view }); paintToolbar(); refresh(); },
  });
}
async function commitDrag(item, date, newDate, start, end) {
  if (!guardEdit()) { refresh(); return; }
  const appMode = store.state.mode;
  const userId = store.state.targetUserId, self = store.state.user.id;
  // A7: when a note is required on one-off changes, a drag opens the dialog (pre-filled) instead of saving silently
  if (appMode === 'ponctual' && store.rules.noteRequired && ['active', 'recup'].includes(item.status) && !store.isPrivate(item.activityId) && !item.comment) {
    toast('Un commentaire est obligatoire : complétez la fenêtre.', 'info');
    refresh();
    modal.open({ appMode, date, item: { ...item, start, end }, parity: parityFor(date), dayValue: newDate });
    return;
  }
  try {
    const res = await saveEvent({
      api, userId, selfId: self, appMode, item, date, parity: parityFor(date), periodId: periodOn(date)?.id ?? null,
      fields: { start, end, activityId: item.activityId, locationId: item.locationId, comment: item.comment || '', commentVisibility: item.commentVisibility, status: item.status,
        absenceTypeId: item.absenceTypeId, date: newDate, dayOfWeek: weekdayOf(newDate), recurrence: item.mode === 'weekly' ? 'weekly' : 'biweekly' },
    });
    if (res !== null) {                                   // null = declined to change past days: the card snaps back
      store.invalidateReads();
      toast(appMode !== 'ponctual' && res?.effectiveFrom ? `Enregistré — à partir du ${frShort(res.effectiveFrom)}` : 'Enregistré', 'success');
    }
  } catch (e) {
    toast(e instanceof NetworkError ? 'Serveur injoignable : le déplacement n\'a pas été enregistré.' : e.message, 'error', 6000);
  }
  refresh();
}

/* ---------- export ---------- */
function openExport() {
  const isMonth = store.state.view === 'month';
  const range = isMonth ? { from: firstOfMonth(store.state.date), to: lastOfMonth(store.state.date) } : weekRange(store.state.date);
  openExportModal({
    store, rangeLabel: `${frShort(range.from)} – ${frShort(range.to)} ${yearOf(range.to)}`,
    getBlocksFor: async (all) => {
      const ids = all ? store.state.employees.map((e) => e.id) : [store.state.targetUserId];
      const out = [];
      for (const id of ids) {
        const { data } = await store.schedule({ userId: id, ...range, template: false });
        out.push({ userId: id, name: data.user.name, days: data.days.map((d) => ({ ...d, items: d.items.filter((i) => i.status !== 'cancelled') })) });
      }
      return out;
    },
  });
}

/* ---------- static wiring ---------- */
$('datePrev').addEventListener('click', () => navigate(-1));
$('dateNext').addEventListener('click', () => navigate(1));
$('dateToday').addEventListener('click', () => navigate(0));
$('gPrev').addEventListener('click', () => navigate(-1));
$('gNext').addEventListener('click', () => navigate(1));
$('gToday').addEventListener('click', () => navigate(0));
$('exportBtn').addEventListener('click', openExport);
$('leaveBtn').addEventListener('click', openLeave);
$('swapBtn').addEventListener('click', () => openSwap());
$('copyWeekBtn').addEventListener('click', openCopyWeek);
$('periodsBtn').addEventListener('click', openPeriods);
$('targetSelect').addEventListener('change', (e) => {
  const id = Number(e.target.value);
  store.set({ targetUserId: id }); grid.data = null;
  extra.recapFilter = null; extra.statementFilter = null;            // a co-employeur of the previous person
  if (store.state.page === 'statement') extra.statementUserId = id;
  refresh();
});
$('sidebarToggle').addEventListener('click', () => { store.set({ sidebarCollapsed: !store.state.sidebarCollapsed }); paintChrome(); });
$('logoutBtn').addEventListener('click', () => auth.logout());
$('kbdBtn').addEventListener('click', () => openShortcutsHelp());
$('calendarBtn').addEventListener('click', () => openCalendar());
$('displayBtn').addEventListener('click', () => openDisplayDialog());
// B1 / F3 / F6: a new display choice redraws the page (durations, colours of the charts drawn in JS)
initDisplay(() => { if (store.state.user) { grid.data = null; paintChrome(); if (store.state.page === 'timetable') paintToolbar(); refresh(); } });
$('pwBtn').addEventListener('click', () => {
  const m = openModal({ width: 'max-w-sm', html: '<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-key text-indigo-600 mr-2"></i>Changer le mot de passe</h3><div id="pwHost"></div></div>' });
  auth.showPasswordForm({ forced: false, container: m.el.querySelector('#pwHost'), onDone: (ok) => { m.close(); if (ok) { toast('Mot de passe modifié. Les autres appareils sont déconnectés.', 'success'); } } });
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTooltips(); });

/* ---------- keyboard shortcuts (off while a dialog is open or while typing in a field) ---------- */
const SHORTCUTS = [
  ['← / →', 'Période précédente / suivante (grille, Vue Globale, récapitulatif)'],
  ['T', 'Revenir à aujourd\'hui'],
  ['N', 'Nouvelle saisie (grille, sur votre planning)'],
  ['Tab', 'Passer d\'un élément à l\'autre ; Entrée ouvre le créneau sélectionné'],
  ['Entrée', 'Dans une fenêtre : valider et enregistrer'],
  ['Échap', 'Fermer la fenêtre sans enregistrer'],
  ['↑ / ↓', 'Dans un champ date : jour suivant / précédent'],
  ['?', 'Afficher cette aide'],
];
function openShortcutsHelp() {
  const m = openModal({ width: 'max-w-md', html: `<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-regular fa-keyboard text-indigo-600 mr-2"></i>Raccourcis clavier</h3>
    <table class="w-full text-xs"><tbody>${SHORTCUTS.map(([k, v]) => `<tr class="border-t border-slate-100"><td class="py-2 pr-3 whitespace-nowrap"><kbd class="px-1.5 py-0.5 rounded border border-slate-300 bg-slate-50 font-mono font-semibold text-slate-700">${esc(k)}</kbd></td><td class="py-2 text-slate-600">${esc(v)}</td></tr>`).join('')}</tbody></table>
    <div class="flex justify-end"><button data-yes class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg">Fermer</button></div></div>` });
  m.el.querySelector('[data-yes]').addEventListener('click', () => m.close());
}
function typingIn(el) {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el?.isContentEditable;
}
document.addEventListener('keydown', (e) => {
  if (!store.state.user || $('app').classList.contains('hidden') || modalOpen()) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || typingIn(e.target)) return;
  const page = store.state.page;
  const periodic = page === 'timetable' || page === 'global';
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const dir = e.key === 'ArrowLeft' ? -1 : 1;
    if (periodic) { e.preventDefault(); hideTooltips(); navigate(dir); } else if (page === 'recap') { e.preventDefault(); recapNav(dir); } else if (page === 'statement') { e.preventDefault(); statement.onNav(dir); }
  } else if (e.key === 't' || e.key === 'T') {
    if (periodic) navigate(0); else if (page === 'recap') recapNav(0); else if (page === 'statement') statement.onNav(0);
  } else if ((e.key === 'n' || e.key === 'N') && page === 'timetable' && store.canEdit) {
    e.preventDefault();
    const shown = lastTimetable?.data.days.map((d) => d.date) || [];
    openCreate(shown.includes(store.today) ? store.today : (shown[0] || store.state.date), 9 * 60);
  } else if (e.key === '?') {
    e.preventDefault(); openShortcutsHelp();
  }
});

/* ---------- boot ---------- */
async function startApp(user) {
  try { await store.bootstrap(user); }
  catch (e) {
    if (e instanceof NetworkError) { if (!store.restoreSnapshot()) { signedOut('Le serveur est injoignable pour le moment.'); return; } }
    else { signedOut(e.message); return; }
  }
  $('app').classList.remove('hidden');
  grid.data = null;
  paintChrome(); paintToolbar(); refresh();
}

(async function boot() {
  const r = await auth.restore();
  if (r === 'anonymous') auth.showLogin();
  else if (r === 'unreachable') {
    const snap = store.restoreSnapshot();
    if (snap) { banner.enter(); auth.hide(); $('app').classList.remove('hidden'); paintChrome(); paintToolbar(); refresh(); }
    else auth.showLogin('Le serveur est injoignable pour le moment. Réessayez dans un instant.');
  }
})();
