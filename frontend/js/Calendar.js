// « Agenda » dialog — the two bridges to other calendar applications:
//   D1  lien d'abonnement : a private link Outlook / Google / Apple re-read by themselves (TimeGrid → agenda, one way)
//   D3  import            : a .ics or .csv file becomes one-off entries, after a review screen (agenda → TimeGrid, once)
// Parsing happens here, in the browser; the server only receives the entries the person kept (POST /api/import).

import { NetworkError } from './ApiClient.js';
import { esc, addDays, isoToFr, frToIso, timeToMinutes, fmtDuration, weekdayOf, DAY_NAMES } from './util.js';
import { openModal, toast, confirmDialog, dateField, readDate } from './Ui.js';
import { StateManager } from './StateManager.js';

const sel = 'bg-slate-50 border border-slate-300 rounded-lg px-2 py-1.5 text-xs text-slate-800';
const errText = (e) => (e instanceof NetworkError ? 'Le serveur est injoignable : rien n\'a été enregistré.' : e.message || 'Erreur inattendue.');
export const MAX_IMPORT = 500;

/* ====================================================================================================
 * Parsing (pure functions, exported for the tests)
 * ================================================================================================== */
const p2 = (n) => String(n).padStart(2, '0');
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** An instant (UTC) as the civil date and time shown by the clocks of `timeZone`. */
function utcToZone(ms, timeZone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** 'DTSTART;TZID=Europe/Paris:20261109T083000' value -> { date, time, allDay } in the association's time zone. */
function icsDate(value, params, timeZone) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined || /VALUE=DATE(?!-)/i.test(params)) return { date, time: null, allDay: true };
  if (m[7]) return { ...utcToZone(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), timeZone), allDay: false };
  return { date, time: `${m[4]}:${m[5]}`, allDay: false };          // local or TZID time: taken as the clock time it shows
}
const icsText = (s) => String(s ?? '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
const BYDAY = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 };

/**
 * @returns {{ events: Array<{date,start,end,title,place,note,flag?}>, skipped: string[] }}
 * Repeating events (RRULE, daily or weekly) are written out date by date inside [from, to]; other rules keep their
 * first date only (flagged). All-day and multi-day events have no usable times: they are listed in `skipped`.
 */
export function parseIcs(text, { timeZone = 'Europe/Paris', from, to } = {}) {
  const lines = String(text).replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const events = [], skipped = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) { cur = {}; continue; }
    if (/^END:VEVENT/i.test(line)) {
      if (cur) finish(cur);
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [name, ...rest] = line.slice(0, i).split(';');
    cur[name.toUpperCase()] = { value: line.slice(i + 1), params: rest.join(';') };
  }
  function finish(e) {
    const title = icsText(e.SUMMARY?.value) || '(sans titre)';
    const s = e.DTSTART && icsDate(e.DTSTART.value, e.DTSTART.params, timeZone);
    if (!s) { skipped.push(`${title} : date illisible`); return; }
    if (s.allDay) { skipped.push(`${title} (${isoToFr(s.date)}) : journée entière, sans horaires`); return; }
    let end = e.DTEND && icsDate(e.DTEND.value, e.DTEND.params, timeZone);
    if (!end && e.DURATION) {
      const d = /PT(?:(\d+)H)?(?:(\d+)M)?/.exec(e.DURATION.value);
      const mins = timeToMinutes(s.time) + (d ? (+d[1] || 0) * 60 + (+d[2] || 0) : 60);
      end = { date: s.date, time: mins >= 1440 ? '24:00' : `${p2(Math.floor(mins / 60))}:${p2(mins % 60)}` };
    }
    if (!end) end = { date: s.date, time: `${p2(Math.min(23, +s.time.slice(0, 2) + 1))}:${s.time.slice(3)}` };
    let endTime = end.time;
    if (end.date === addDays(s.date, 1) && end.time === '00:00') endTime = '24:00';
    else if (end.date !== s.date) { skipped.push(`${title} (${isoToFr(s.date)}) : sur plusieurs jours`); return; }
    const base = { start: s.time, end: endTime, title, place: icsText(e.LOCATION?.value), note: icsText(e.DESCRIPTION?.value) };
    const dates = e.RRULE ? expandRule(e.RRULE.value, s.date, from, to) : { dates: [s.date] };
    for (const date of dates.dates) events.push({ date, ...base, ...(dates.flag ? { flag: dates.flag } : {}) });
  }
  const inWindow = events.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
  inWindow.sort((a, b) => (a.date + a.start < b.date + b.start ? -1 : 1));
  return { events: inWindow, skipped, outside: events.length - inWindow.length };
}

/** Daily / weekly repetition written out date by date inside the window (at most 400 dates). */
function expandRule(rule, first, from, to) {
  const r = Object.fromEntries(rule.split(';').map((kv) => kv.split('=').map((x) => x.toUpperCase())));
  if (!['DAILY', 'WEEKLY'].includes(r.FREQ) || !to) return { dates: [first], flag: 'répétition non reprise : première date seulement' };
  const interval = Math.max(1, Number(r.INTERVAL) || 1);
  const until = r.UNTIL ? `${r.UNTIL.slice(0, 4)}-${r.UNTIL.slice(4, 6)}-${r.UNTIL.slice(6, 8)}` : null;
  const last = until && until < to ? until : to;
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  const days = r.FREQ === 'WEEKLY' && r.BYDAY ? r.BYDAY.split(',').map((d) => BYDAY[d.slice(-2)]).filter((d) => d !== undefined) : null;
  const weekStart = addDays(first, -weekdayOf(first));
  const out = [];
  let n = 0;
  for (let d = first; d <= last && n < count && out.length < 400; d = addDays(d, 1)) {
    let hit;
    if (r.FREQ === 'DAILY') hit = (Math.round((Date.parse(d) - Date.parse(first)) / 864e5)) % interval === 0;
    else {
      const week = Math.floor(Math.round((Date.parse(d) - Date.parse(weekStart)) / 864e5) / 7);
      hit = week % interval === 0 && (days ? days.includes(weekdayOf(d)) : weekdayOf(d) === weekdayOf(first));
    }
    if (!hit) continue;
    n++;
    if (!from || d >= from) out.push(d);
  }
  return { dates: out };
}

/** One CSV line -> cells (quotes, doubled quotes, the delimiter inside quotes). */
function csvCells(line, delim) {
  const out = []; let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c; }
    else if (c === '"') quoted = true;
    else if (c === delim) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}
function csvTime(s) {
  const m = /^(\d{1,2})[:hH](\d{2})?(?::\d{2})?\s*(AM|PM)?$/i.exec(String(s).trim());
  if (!m) return null;
  let h = +m[1]; const min = +(m[2] || 0);
  if (m[3]) { if (/pm/i.test(m[3]) && h < 12) h += 12; if (/am/i.test(m[3]) && h === 12) h = 0; }
  return h > 24 || min > 59 ? null : `${p2(h)}:${p2(min)}`;
}
const COLS = {
  date: ['date', 'start date', 'date de debut', 'jour du'], start: ['debut', 'start', 'start time', 'heure de debut'], end: ['fin', 'end', 'end time', 'heure de fin'],
  title: ['activite', 'co-employeur', 'titre', 'objet', 'subject', 'summary', 'sujet'], place: ['lieu', 'location', 'emplacement'], note: ['commentaire', 'description', 'note'], status: ['statut'],
};

/** TimeGrid's own CSV export, an Outlook export, or any table with Date / Début / Fin / Activité columns. */
export function parseCsv(text, { from, to } = {}) {
  const rows = String(text).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (rows.length < 2) return { events: [], skipped: ['Fichier vide.'], outside: 0 };
  const delim = [';', '\t', ','].map((d) => [d, rows[0].split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const head = csvCells(rows[0], delim).map(plain);
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
  if (col.date < 0 || col.start < 0 || col.end < 0) return { events: [], skipped: ['Colonnes introuvables : il faut au moins « Date », « Début » et « Fin ».'], outside: 0 };
  const events = [], skipped = [];
  rows.slice(1).forEach((line, i) => {
    const c = csvCells(line, delim), get = (k) => (col[k] >= 0 ? c[col[k]] || '' : '');
    const date = frToIso(get('date')), start = csvTime(get('start')), end = csvTime(get('end'));
    if (!date || !start || !end) { skipped.push(`Ligne ${i + 2} : date ou horaires illisibles`); return; }
    const status = plain(get('status'));
    if (status && status !== 'travail') { skipped.push(`Ligne ${i + 2} (${isoToFr(date)}) : ${get('status')}, non repris`); return; }
    events.push({ date, start, end: end === '00:00' ? '24:00' : end, title: get('title') || '(sans titre)', place: get('place'), note: get('note') });
  });
  const inWindow = events.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
  inWindow.sort((a, b) => (a.date + a.start < b.date + b.start ? -1 : 1));
  return { events: inWindow, skipped, outside: events.length - inWindow.length };
}

/* ====================================================================================================
 * The dialog
 * ================================================================================================== */
export function openCalendarDialog({ store, api, onChanged }) {
  const self = store.state.user.id, target = store.state.targetUserId;
  const own = target === self;
  const canImport = store.canEdit;
  const modal = openModal({ width: 'max-w-xl', html: `
    <div class="px-6 py-4 border-b border-slate-100"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-calendar-plus text-indigo-600 mr-2"></i>Agenda (Outlook, Google, Apple…)</h3></div>
    <div class="p-6 space-y-5">
      <section class="space-y-2"><h4 class="text-sm font-bold text-slate-800"><i class="fa-solid fa-link text-indigo-600 mr-1.5"></i>Voir mon planning dans mon agenda</h4>
        <p class="text-xs text-slate-500">Un lien privé à coller <b>une seule fois</b> dans votre agenda : il se met ensuite à jour tout seul (comptez quelques heures de délai, c'est l'agenda qui décide). Dans un seul sens : ce que vous changez dans l'agenda ne revient pas dans TimeGrid.</p>
        <div id="feedBox" class="text-xs text-slate-400">Chargement…</div></section>
      <section class="space-y-2 border-t border-slate-100 pt-4"><h4 class="text-sm font-bold text-slate-800"><i class="fa-solid fa-file-import text-indigo-600 mr-1.5"></i>Importer un fichier d'agenda</h4>
        <p class="text-xs text-slate-500">Un fichier <b>.ics</b> (exporté d'Outlook, Google Agenda, Apple) ou <b>.csv</b>. Rien n'est enregistré avant l'écran de vérification. Les créneaux importés sont des saisies ponctuelles${own ? '' : ` dans le planning de <b>${esc(store.target?.name || '')}</b>`}.</p>
        ${canImport ? `<div class="grid grid-cols-2 gap-3"><div><label class="block text-xs font-semibold text-slate-600 mb-1" for="imFrom">Créneaux du</label>${dateField('imFrom', addDays(store.today, -31), { cls: `w-full ${sel}` })}</div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="imTo">au (inclus)</label>${dateField('imTo', addDays(store.today, 92), { cls: `w-full ${sel}` })}</div></div>
        <label class="block text-xs font-semibold text-slate-600" for="imFile">Fichier</label>
        <input id="imFile" type="file" accept=".ics,.csv,text/calendar,text/csv" class="block w-full text-xs text-slate-600">` : '<p class="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">Vous ne pouvez importer que dans un planning que vous pouvez modifier.</p>'}
        <div id="imError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div></section>
    </div>
    <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end rounded-b-2xl"><button type="button" id="calClose" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Fermer</button></div>` });
  const $ = (id) => modal.el.querySelector('#' + id);
  $('calClose').addEventListener('click', () => modal.close());

  /* ---- D1: the subscription link ---- */
  const paintFeed = (feed) => {
    const box = $('feedBox');
    if (store.isCoemployeur) { box.innerHTML = '<p class="text-xs text-slate-500">Un compte co-employeur n\'a pas de planning à publier.</p>'; return; }
    if (!feed) {
      box.innerHTML = `<button type="button" id="feedCreate" data-write class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg">Créer mon lien d'agenda</button>`;
      $('feedCreate').addEventListener('click', () => save({ detail: 'full' }, 'Lien créé'));
      return;
    }
    const url = location.origin + feed.path;
    box.innerHTML = `<div class="flex items-center gap-2"><input id="feedUrl" readonly value="${esc(url)}" aria-label="Lien d'agenda" class="flex-1 min-w-0 font-mono ${sel}">
        <button type="button" id="feedCopy" class="px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg whitespace-nowrap"><i class="fa-regular fa-copy mr-1"></i>Copier</button></div>
      <label class="flex items-center gap-2 text-xs text-slate-600 mt-2" for="feedDetail">Ce que montre l'agenda
        <select id="feedDetail" class="${sel}"><option value="full" ${feed.detail === 'full' ? 'selected' : ''}>Co-employeur, lieu et commentaire</option><option value="busy" ${feed.detail === 'busy' ? 'selected' : ''}>Seulement « Occupé » et les horaires</option></select></label>
      <p class="text-[0.6875rem] text-slate-500 mt-1">${feed.lastReadAt ? `Dernière lecture par un agenda : ${esc(isoToFr(feed.lastReadAt.slice(0, 10)))} à ${esc(feed.lastReadAt.slice(11, 16))} UTC.` : 'Pas encore lu par un agenda.'}
        <b>Google Agenda</b> : Autres agendas → À partir de l'URL. <b>Outlook</b> : Ajouter un calendrier → S'abonner à partir du web. <b>Apple</b> : Fichier → Nouvel abonnement.</p>
      <p class="text-[0.6875rem] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 mt-2"><i class="fa-solid fa-key mr-1"></i>Toute personne qui a ce lien voit votre planning. Ne le partagez pas ; en cas de doute, régénérez-le.</p>
      <div class="flex gap-2 mt-2"><button type="button" id="feedRegen" data-write class="px-3 py-1.5 text-xs font-semibold border border-slate-200 rounded-lg hover:bg-slate-50">Régénérer le lien</button>
        <button type="button" id="feedDelete" data-write class="px-3 py-1.5 text-xs font-semibold border border-red-200 text-red-700 rounded-lg hover:bg-red-50">Supprimer le lien</button></div>`;
    $('feedCopy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(url); toast('Lien copié', 'success'); }
      catch { $('feedUrl').focus(); $('feedUrl').select(); toast('Lien sélectionné : copiez-le avec Ctrl+C.', 'info'); }
    });
    $('feedDetail').addEventListener('change', (e) => save({ detail: e.target.value }, 'Réglage enregistré'));
    $('feedRegen').addEventListener('click', async () => {
      if (await confirmDialog({ title: 'Régénérer le lien ?', message: 'L\'ancien lien cesse de fonctionner tout de suite : il faudra coller le nouveau dans votre agenda.', confirmLabel: 'Régénérer', danger: true })) save({ regenerate: true }, 'Nouveau lien créé');
    });
    $('feedDelete').addEventListener('click', async () => {
      if (!(await confirmDialog({ title: 'Supprimer le lien ?', message: 'Votre agenda ne recevra plus votre planning.', confirmLabel: 'Supprimer', danger: true }))) return;
      try { paintFeed((await api.del('/me/calendar-feed')).feed); toast('Lien supprimé', 'success'); } catch (e) { toast(errText(e), 'error'); }
    });
  };
  const save = async (body, msg) => { try { paintFeed((await api.post('/me/calendar-feed', body)).feed); toast(msg, 'success'); } catch (e) { toast(errText(e), 'error'); } };
  if (store.isCoemployeur) paintFeed(null);
  else api.get('/me/calendar-feed').then((r) => paintFeed(r.feed)).catch((e) => { $('feedBox').textContent = errText(e); });

  /* ---- D3: read the file, then the review screen ---- */
  $('imFile')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0]; if (!file) return;
    const err = $('imError'); err.classList.add('hidden');
    const from = readDate($('imFrom')), to = readDate($('imTo'));
    if (!from || !to || to < from) { err.textContent = 'Vérifiez les deux dates (jj/mm/aaaa).'; err.classList.remove('hidden'); e.target.value = ''; return; }
    let parsed;
    try {
      const text = await file.text();
      parsed = /BEGIN:VCALENDAR/i.test(text) ? parseIcs(text, { timeZone: store.state.meta?.timeZone, from, to }) : parseCsv(text, { from, to });
    } catch { parsed = { events: [], skipped: ['Fichier illisible.'], outside: 0 }; }
    if (!parsed.events.length) {
      err.textContent = `Aucun créneau à importer entre ces dates.${parsed.outside ? ` ${parsed.outside} créneau(x) sont en dehors.` : ''} ${parsed.skipped.slice(0, 3).join(' · ')}`;
      err.classList.remove('hidden'); e.target.value = ''; return;
    }
    modal.close();
    openImportReview({ store, api, onChanged, parsed, fileName: file.name });
  });
  return modal;
}

/** The review screen: nothing is saved until « Importer ». */
export function openImportReview({ store, api, onChanged, parsed, fileName }) {
  const userId = store.state.targetUserId, self = store.state.user.id;
  const acts = (store.target?.activities || []).filter((a) => a.isActive !== false && (!a.isPrivate || userId === self));
  const locs = store.state.meta.locations;
  const events = parsed.events.slice(0, MAX_IMPORT);
  const guessAct = (title) => acts.find((a) => !a.isPrivate && plain(title).includes(plain(a.name))) || null;
  const guessLoc = (e, act) => locs.find((l) => e.place && plain(e.place).includes(plain(l.name)))?.id ?? act?.defaultLocationId ?? locs[0]?.id;
  const valid = (e) => timeToMinutes(e.end) > timeToMinutes(e.start);
  const rows = events.map((e, i) => {
    const act = guessAct(e.title), ok = valid(e);
    return `<tr data-row="${i}" class="${ok ? '' : 'opacity-50'}">
      <td class="p-2"><input type="checkbox" data-keep ${ok ? 'checked' : 'disabled'} aria-label="Importer ce créneau"></td>
      <td class="p-2 whitespace-nowrap">${DAY_NAMES[weekdayOf(e.date)]} ${esc(isoToFr(e.date))}</td>
      <td class="p-2 whitespace-nowrap">${esc(e.start)}–${esc(e.end)} <span class="text-slate-400">(${ok ? fmtDuration(timeToMinutes(e.end) - timeToMinutes(e.start)) : 'horaires invalides'})</span></td>
      <td class="p-2 max-w-[14rem]"><div class="font-semibold text-slate-800 truncate" title="${esc(e.title)}">${esc(e.title)}</div>${e.flag ? `<div class="text-[0.625rem] text-amber-700">${esc(e.flag)}</div>` : ''}</td>
      <td class="p-2"><select data-act aria-label="Co-employeur" class="${sel} ${act ? '' : 'border-amber-400'}">${acts.map((a) => `<option value="${StateManager.aid(a)}" ${act && StateManager.aid(a) === StateManager.aid(act) ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></td>
      <td class="p-2"><select data-loc aria-label="Lieu" class="${sel}">${locs.map((l) => `<option value="${l.id}" ${l.id === guessLoc(e, act) ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></td></tr>`;
  }).join('');
  const unmatched = events.filter((e) => !guessAct(e.title)).length;
  const modal = openModal({ width: 'max-w-5xl', html: `
    <div class="px-6 py-4 border-b border-slate-100"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-file-import text-indigo-600 mr-2"></i>Vérifier avant d'importer</h3>
      <p class="text-[0.6875rem] text-slate-500">${esc(fileName)} · ${events.length} créneau(x) trouvé(s)${parsed.events.length > MAX_IMPORT ? ` (les ${MAX_IMPORT} premiers : importez le reste ensuite)` : ''}${parsed.outside ? ` · ${parsed.outside} hors de la période choisie` : ''}${userId !== self ? ` · planning de ${esc(store.target?.name || '')}` : ''}</p></div>
    <div class="p-6 space-y-3">
      ${acts.length ? '' : '<p class="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">Aucun co-employeur dans la liste de cette personne : un administrateur doit en ajouter un avant d\'importer.</p>'}
      ${unmatched ? `<div class="flex flex-wrap items-center gap-2 text-xs bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-2.5"><span><b>${unmatched}</b> créneau(x) dont le titre ne correspond à aucun co-employeur (cadre orange) : choisissez-le ligne par ligne, ou</span>
        <label class="flex items-center gap-1.5">pour tous <select id="rvAll" class="${sel}"><option value="">—</option>${acts.map((a) => `<option value="${StateManager.aid(a)}">${esc(a.name)}</option>`).join('')}</select></label></div>` : ''}
      <div class="overflow-auto max-h-[50vh] border border-slate-200 rounded-xl"><table class="w-full text-xs" data-import-table><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider sticky top-0"><tr><th class="p-2 text-left"><input type="checkbox" id="rvToggle" checked aria-label="Tout cocher"></th><th class="p-2 text-left">Date</th><th class="p-2 text-left">Horaires</th><th class="p-2 text-left">Titre dans le fichier</th><th class="p-2 text-left">Co-employeur</th><th class="p-2 text-left">Lieu</th></tr></thead>
        <tbody class="divide-y divide-slate-100">${rows}</tbody></table></div>
      ${parsed.skipped.length ? `<details class="text-xs text-slate-500"><summary class="cursor-pointer font-semibold">${parsed.skipped.length} élément(s) du fichier non repris</summary><ul class="list-disc pl-5 mt-1 space-y-0.5">${parsed.skipped.slice(0, 40).map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details>` : ''}
      <p class="text-[0.6875rem] text-slate-500">Le titre du fichier devient le commentaire du créneau. Un créneau déjà présent (même jour, mêmes horaires, même co-employeur) n'est pas importé deux fois. Une seule ligne dans l'historique : tout s'annule en un clic.</p>
      <div id="rvError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
    </div>
    <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between rounded-b-2xl"><span id="rvCount" class="text-xs font-semibold text-slate-600"></span>
      <span class="flex gap-2"><button type="button" id="rvCancel" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Annuler</button>
      <button type="button" id="rvSave" data-write class="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 rounded-lg shadow-md" ${acts.length ? '' : 'disabled'}>Importer</button></span></div>` });
  const $ = (id) => modal.el.querySelector('#' + id);
  const trs = [...modal.el.querySelectorAll('[data-row]')];
  const kept = () => trs.filter((tr) => tr.querySelector('[data-keep]').checked);
  const count = () => { $('rvCount').textContent = `${kept().length} créneau(x) à importer`; };
  trs.forEach((tr) => tr.querySelector('[data-keep]').addEventListener('change', count));
  $('rvToggle').addEventListener('change', (e) => { trs.forEach((tr) => { const c = tr.querySelector('[data-keep]'); if (!c.disabled) c.checked = e.target.checked; }); count(); });
  $('rvAll')?.addEventListener('change', (e) => { if (e.target.value) trs.forEach((tr) => { const s = tr.querySelector('[data-act]'); if (s.classList.contains('border-amber-400')) s.value = e.target.value; }); });
  count();
  $('rvCancel').addEventListener('click', () => modal.close());
  $('rvSave').addEventListener('click', async () => {
    const items = kept().map((tr) => {
      const e = events[Number(tr.dataset.row)];
      return { date: e.date, start: e.start, end: e.end, activityId: Number(tr.querySelector('[data-act]').value), locationId: Number(tr.querySelector('[data-loc]').value),
        comment: [e.title === '(sans titre)' ? '' : e.title, e.note].filter(Boolean).join(' — ').slice(0, 500) };
    });
    const err = $('rvError'); err.classList.add('hidden');
    if (!items.length) { err.textContent = 'Cochez au moins un créneau.'; err.classList.remove('hidden'); return; }
    const btn = $('rvSave'); btn.disabled = true;
    try {
      const r = await api.post('/import', { ...(userId !== self ? { userId } : {}), items });
      modal.close();
      await onChanged();
      toast(`Import terminé : ${r.created} créneau(x) ajouté(s)${r.skipped ? `, ${r.skipped} déjà présent(s)` : ''}`, 'success', 6500);
    } catch (e) { btn.disabled = false; err.textContent = errText(e); err.classList.remove('hidden'); }
  });
  return modal;
}
