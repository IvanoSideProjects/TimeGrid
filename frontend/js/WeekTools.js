// Three dialogs that act on whole days or weeks (v1.3):
//   openSwapDialog     A1 — exchange two days, times adjustable, with a mini recap of the hours per co-employeur
//   openCopyWeekDialog A4 — copy the week on screen to another week (and, for an admin, another person)
//   openPeriodsDialog  A2 — a person's periods (seasonal timetables): list, create, change, end / delete
// Each server call is ONE journal entry, undone in one click from the history.

import { NetworkError } from './ApiClient.js';
import { esc, isoToFr, frLong, frShort, addDays, mondayOf, minutesToTime, timeToMinutes, fmtDuration, fmtSigned, isoWeekOf, statusName, itemTitle, itemColor } from './util.js';
import { openModal, toast, confirmDialog, dateField, readDate } from './Ui.js';
import { withPastConfirm } from './EventActions.js';

const sel = 'w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800';
const errText = (e) => (e instanceof NetworkError ? 'Le serveur est injoignable : rien n\'a été enregistré.' : e.message || 'Erreur inattendue.');
const timeOpts = (cur) => {
  const out = []; for (let m = 0; m <= 1440; m += 30) out.push(minutesToTime(m));
  if (!out.includes(cur)) { out.push(cur); out.sort(); }
  return out.map((t) => `<option ${t === cur ? 'selected' : ''}>${t}</option>`).join('');
};

/* ======================================================================================================
 * A1 — Échanger 2 créneaux (between two days, or within one day: the same date twice)
 * ==================================================================================================== */
export function openSwapDialog({ store, api, onChanged, date }) {
  const userId = store.state.targetUserId, self = store.state.user.id;
  const rules = store.rules;
  const modal = openModal({ width: 'max-w-3xl', html: `
    <div class="px-6 py-4 border-b border-slate-100"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-right-left text-violet-600 mr-2"></i>Échanger 2 créneaux</h3>
      <p class="text-[0.6875rem] text-slate-500">${userId !== self ? esc(store.employee(userId)?.name || '') + ' · ' : ''}Les créneaux cochés du premier jour passent au second, et inversement. Le même jour deux fois : les deux créneaux cochés échangent leurs horaires. Vous pouvez ajuster les horaires.</p></div>
    <div class="p-6 space-y-4">
      <div class="grid grid-cols-2 gap-3">
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="swA">Premier jour</label>${dateField('swA', date, { cls: sel })}</div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="swB">Second jour</label>${dateField('swB', addDays(date, 1), { cls: sel })}</div></div>
      <div id="swBody" class="grid md:grid-cols-2 gap-3"><div class="text-xs text-slate-400 p-4">Chargement…</div></div>
      <div id="swRecap"></div>
      <div class="space-y-1.5"><label class="block text-xs font-semibold text-slate-600" for="swComment">Commentaire ${rules.noteRequired ? '<span class="text-red-600">(obligatoire)</span>' : '(facultatif)'}</label>
        <input id="swComment" maxlength="500" class="${sel}" placeholder="ex. réunion avec Usine Sud le lundi">
        <div class="flex items-center gap-2 text-[0.6875rem] text-slate-500"><label for="swVis"><i class="fa-solid fa-eye mr-1"></i>Note visible par</label><select id="swVis" class="bg-slate-50 border border-slate-300 rounded-lg px-2 py-1 text-[0.6875rem]">
          <option value="private">Privée (moi et les administrateurs)</option><option value="team">Toute l'équipe</option>${store.groups.map((g) => `<option value="group:${g.id}">Groupe ${esc(g.name)}</option>`).join('')}</select></div></div>
      <div id="swError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
    </div>
    <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end space-x-2 rounded-b-2xl">
      <button type="button" id="swCancel" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Fermer</button>
      <button type="button" id="swSave" data-write data-primary title="Entrée" class="px-5 py-2 text-xs font-semibold text-white bg-violet-600 hover:bg-violet-700 disabled:bg-slate-300 rounded-lg shadow-md">Échanger</button></div>` });
  const $ = (id) => modal.el.querySelector('#' + id);
  const showErr = (m) => { $('swError').textContent = m; $('swError').classList.remove('hidden'); };
  let days = {};                       // date -> items
  let a = date, b = addDays(date, 1);

  const movable = (it) => it.status === 'active' && !it.masked;
  const rowsOf = (d) => (days[d] || []).filter((i) => i.status !== 'cancelled');

  function column(from, to, { sameDay = false } = {}) {
    const items = rowsOf(from);
    const list = items.map((it) => {
      const key = `${from}|${it.eventId}`;
      if (!movable(it)) return `<div class="flex items-center gap-2 text-xs text-slate-400 px-2 py-1.5"><i class="fa-solid fa-thumbtack w-4"></i><span class="truncate">${esc(itemTitle(store, it))} ${esc(it.start)}–${esc(it.end)} · ${esc(statusName(store, it))} (reste en place)</span></div>`;
      return `<div class="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl px-2 py-1.5" data-mv="${key}" data-start="${esc(it.start)}" data-end="${esc(it.end)}">
        <input type="checkbox" ${sameDay ? '' : 'checked'} aria-label="Échanger ce créneau" data-chk>
        <span class="w-3 h-3 rounded-full flex-none" style="background:${esc(itemColor(store, it))}"></span>
        <span class="text-xs font-bold text-slate-800 flex-1 min-w-[80px] truncate">${esc(itemTitle(store, it))}</span>
        <select data-s class="bg-slate-50 border border-slate-300 rounded-md px-1 py-0.5 text-xs" aria-label="Début le ${esc(frShort(to))}">${timeOpts(it.start)}</select>
        <span class="text-xs text-slate-400">→</span>
        <select data-e class="bg-slate-50 border border-slate-300 rounded-md px-1 py-0.5 text-xs" aria-label="Fin le ${esc(frShort(to))}">${timeOpts(it.end)}</select></div>`;
    }).join('') || '<div class="text-xs text-slate-400 px-2 py-3">Aucun créneau ce jour-là.</div>';
    if (sameDay) {
      return `<div class="bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-2">
      <div class="text-xs font-bold text-slate-700"><span class="capitalize">${esc(frLong(from))}</span> <i class="fa-solid fa-right-left mx-1 text-violet-500"></i> <span class="text-violet-700">même jour</span></div>
      <p class="text-[0.625rem] text-slate-500">Cochez deux créneaux : ils échangent leurs horaires (ajustables).</p>${list}</div>`;
    }
    return `<div class="bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-2">
      <div class="text-xs font-bold text-slate-700"><span class="capitalize">${esc(frLong(from))}</span> <i class="fa-solid fa-arrow-right mx-1 text-violet-500"></i> <span class="text-violet-700">le ${esc(frShort(to))}</span></div>
      <p class="text-[0.625rem] text-slate-500">Horaires appliqués le ${esc(frShort(to))}.</p>${list}</div>`;
  }

  /** The moves the dialog describes right now: [{ eventId, from, to, start, end, it }] */
  function moves() {
    const out = [];
    modal.el.querySelectorAll('[data-mv]').forEach((row) => {
      if (!row.querySelector('[data-chk]').checked) return;
      const [from, id] = row.dataset.mv.split('|');
      const it = (days[from] || []).find((x) => String(x.eventId) === id && movable(x));
      if (it) out.push({ eventId: it.eventId, from, to: from === a ? b : a, start: row.querySelector('[data-s]').value, end: row.querySelector('[data-e]').value, it });
    });
    return out;
  }

  /** Mini recap: counted hours per co-employeur on each day, before and after, and the difference. */
  function recap() {
    const mv = moves();
    const counted = (it) => it.counted && !it.masked && !store.isPrivate(it.activityId);
    const acc = new Map();
    const bucket = (id) => { if (!acc.has(id)) acc.set(id, { id, beforeA: 0, beforeB: 0, afterA: 0, afterB: 0 }); return acc.get(id); };
    const dur = (s, e) => Math.max(0, timeToMinutes(e) - timeToMinutes(s));
    const same = a === b;
    for (const [d, side] of same ? [[a, 'A']] : [[a, 'A'], [b, 'B']]) {
      for (const it of rowsOf(d)) {
        if (!counted(it)) continue;
        bucket(it.activityId)[`before${side}`] += it.minutes;
        const moved = mv.find((m) => m.it === it);
        if (moved) bucket(it.activityId)[`after${same ? 'A' : side === 'A' ? 'B' : 'A'}`] += dur(moved.start, moved.end);
        else bucket(it.activityId)[`after${side}`] += it.minutes;
      }
    }
    const rows = [...acc.values()].filter((r) => r.beforeA || r.beforeB || r.afterA || r.afterB);
    if (!rows.length) { $('swRecap').innerHTML = ''; return; }
    const cell = (x, y) => `${fmtDuration(x)} <span class="text-slate-400">→</span> <b>${fmtDuration(y)}</b>`;
    const diff = (r) => r.afterA + r.afterB - r.beforeA - r.beforeB;
    const sameWeek = mondayOf(a) === mondayOf(b);
    $('swRecap').innerHTML = `<div class="bg-white border border-slate-200 rounded-2xl overflow-hidden">
      <div class="px-4 py-2 border-b border-slate-100 text-xs font-bold text-slate-700"><i class="fa-solid fa-scale-balanced text-violet-600 mr-1.5"></i>Heures par co-employeur</div>
      <div class="overflow-x-auto"><table class="w-full text-xs tabular-nums" data-swap-recap><thead class="bg-slate-50 text-slate-500 text-[0.625rem] uppercase tracking-wider"><tr><th class="text-left p-2">Co-employeur</th><th class="text-right p-2">${esc(frShort(a))}</th>${same ? '' : `<th class="text-right p-2">${esc(frShort(b))}</th>`}<th class="text-right p-2">Écart</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${rows.map((r) => `<tr data-act="${r.id}"><td class="p-2"><span class="inline-flex items-center gap-1.5 font-semibold text-slate-800"><span class="w-2.5 h-2.5 rounded-full" style="background:${esc(store.colorForActivity(r.id))}"></span>${esc(store.activityName(r.id))}</span></td>
        <td class="p-2 text-right">${cell(r.beforeA, r.afterA)}</td>${same ? '' : `<td class="p-2 text-right">${cell(r.beforeB, r.afterB)}</td>`}
        <td class="p-2 text-right font-bold ${diff(r) ? 'text-amber-700' : 'text-emerald-700'}" data-diff="${diff(r)}">${diff(r) ? fmtSigned(diff(r)) : 'équilibré'}</td></tr>`).join('')}</tbody></table></div>
      ${rows.some((r) => diff(r)) ? '<p class="px-4 py-2 text-[0.6875rem] text-amber-800 bg-amber-50 border-t border-amber-100"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Les heures de certains co-employeurs changent : ajustez les horaires si ce n\'est pas voulu.</p>' : ''}
      ${!sameWeek ? `<p class="px-4 py-2 text-[0.6875rem] text-slate-500 border-t border-slate-100">Les deux jours sont dans des semaines différentes (S${isoWeekOf(a).isoWeek} et S${isoWeekOf(b).isoWeek}) : chaque colonne est l'effet sur sa semaine.</p>` : ''}</div>`;
  }

  async function load() {
    $('swError').classList.add('hidden');
    const na = readDate($('swA')), nb = readDate($('swB'));
    if (!na || !nb) return showErr('Date invalide : jj/mm/aaaa.');
    a = na; b = nb;
    try {
      const [ra, rb] = await Promise.all([...new Set([a, b])].map((d) => api.get('/schedule', { user: userId, from: d, to: d })));
      days = { [a]: ra.days[0].items, [b]: (rb ?? ra).days[0].items };
    } catch (e) { return showErr(errText(e)); }
    $('swBody').className = a === b ? 'grid gap-3' : 'grid md:grid-cols-2 gap-3';
    $('swBody').innerHTML = a === b ? column(a, a, { sameDay: true }) : column(a, b) + column(b, a);
    $('swBody').querySelectorAll('select, input[type=checkbox]').forEach((x) => x.addEventListener('change', recap));
    if (a === b) $('swBody').querySelectorAll('[data-chk]').forEach((x) => x.addEventListener('change', exchangeTimes));
    recap();
  }

  /** Same day: when exactly two slots are ticked, each takes the other's times (still adjustable). */
  function exchangeTimes() {
    const rows = [...modal.el.querySelectorAll('[data-mv]')];
    for (const row of rows) {                                     // unticked rows go back to their own times
      if (!row.querySelector('[data-chk]').checked) { row.querySelector('[data-s]').value = row.dataset.start; row.querySelector('[data-e]').value = row.dataset.end; }
    }
    const ticked = rows.filter((row) => row.querySelector('[data-chk]').checked);
    if (ticked.length !== 2) return recap();
    const [x, y] = ticked;
    x.querySelector('[data-s]').value = y.dataset.start; x.querySelector('[data-e]').value = y.dataset.end;
    y.querySelector('[data-s]').value = x.dataset.start; y.querySelector('[data-e]').value = x.dataset.end;
    recap();
  }
  for (const id of ['swA', 'swB']) $(id).addEventListener('change', load);
  load();

  $('swCancel').addEventListener('click', () => modal.close());
  $('swSave').addEventListener('click', async () => {
    $('swError').classList.add('hidden');
    const mv = moves();
    if (!mv.length) return showErr('Cochez au moins un créneau à échanger.');
    if (mv.some((m) => timeToMinutes(m.end) <= timeToMinutes(m.start))) return showErr('Une heure de fin est avant son heure de début.');
    const comment = $('swComment').value.trim();
    if (rules.noteRequired && !comment) { $('swComment').focus(); return showErr('Un commentaire est obligatoire pour un échange de créneaux (règle de l\'association).'); }
    const btn = $('swSave'); btn.disabled = true;
    try {
      await api.post('/swap', { ...(userId !== self ? { userId } : {}), dateA: a, dateB: b, comment, commentVisibility: $('swVis').value,
        moves: mv.map((m) => ({ eventId: m.eventId, from: m.from, start: m.start, end: m.end })) });
      modal.close();
      await onChanged();
      toast(a === b ? `Échange enregistré le ${frShort(a)}` : `Échange enregistré : ${frShort(a)} ⇄ ${frShort(b)}`, 'success');
    } catch (e) { btn.disabled = false; showErr(errText(e)); }
  });
  return modal;
}

/* ======================================================================================================
 * A4 — Copier la semaine
 * ==================================================================================================== */
export function openCopyWeekDialog({ store, api, onChanged }) {
  const fromUser = store.state.targetUserId, self = store.state.user.id, isAdmin = store.isAdmin;
  const fromMon = mondayOf(store.state.date), rules = store.rules;
  const people = isAdmin ? store.state.employees : store.state.employees.filter((e) => e.id === self);
  const modal = openModal({ width: 'max-w-md', html: `
    <div class="px-6 py-4 border-b border-slate-100"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-copy text-indigo-600 mr-2"></i>Copier la semaine</h3>
      <p class="text-[0.6875rem] text-slate-500">Semaine du ${esc(frLong(fromMon))}${fromUser !== self ? ` · ${esc(store.employee(fromUser)?.name || '')}` : ''}</p></div>
    <div class="p-6 space-y-4">
      <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="cwTo">Vers la semaine du (n'importe quel jour de cette semaine)</label>${dateField('cwTo', addDays(fromMon, 7), { cls: sel })}</div>
      ${isAdmin ? `<div><label class="block text-xs font-semibold text-slate-600 mb-1" for="cwUser">Pour</label><select id="cwUser" class="${sel}">${people.map((p) => `<option value="${p.id}" ${p.id === fromUser ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>` : ''}
      <label class="flex items-start gap-2 text-xs text-slate-700"><input id="cwReplace" type="checkbox" class="mt-0.5"><span><b>Remplacer</b> ce qui est déjà prévu cette semaine-là (sinon, les créneaux copiés s'ajoutent). Les jours fériés et les créneaux « Privé » ne sont jamais touchés.</span></label>
      <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="cwComment">Commentaire ${rules.noteRequired ? '<span class="text-red-600">(obligatoire)</span>' : '(facultatif)'}</label><input id="cwComment" maxlength="500" class="${sel}"></div>
      <div class="bg-indigo-50 border border-indigo-200 text-indigo-900 rounded-xl p-3 text-xs">Les créneaux <b>travaillés</b> de la semaine affichée deviennent des créneaux ponctuels de la semaine choisie. Un co-employeur absent de la liste de la personne est ignoré (il vous est signalé). Une seule ligne dans l'historique.</div>
      <div id="cwError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
    </div>
    <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end space-x-2 rounded-b-2xl">
      <button type="button" id="cwCancel" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Fermer</button>
      <button type="button" id="cwSave" data-write data-primary title="Entrée" class="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 rounded-lg shadow-md">Copier</button></div>` });
  const $ = (id) => modal.el.querySelector('#' + id);
  const showErr = (m) => { $('cwError').textContent = m; $('cwError').classList.remove('hidden'); };
  $('cwCancel').addEventListener('click', () => modal.close());
  $('cwSave').addEventListener('click', async () => {
    $('cwError').classList.add('hidden');
    const to = readDate($('cwTo'));
    if (!to) return showErr('Date invalide : jj/mm/aaaa.');
    const comment = $('cwComment').value.trim();
    if (rules.noteRequired && !comment) return showErr('Un commentaire est obligatoire (règle de l\'association).');
    const toUserId = isAdmin ? Number($('cwUser').value) : self;
    const btn = $('cwSave'); btn.disabled = true;
    try {
      const r = await api.post('/copy-week', { fromUserId: fromUser, fromDate: fromMon, toUserId, toDate: to, replace: $('cwReplace').checked, comment });
      modal.close();
      await onChanged();
      toast(`Semaine copiée : ${r.count} créneau${r.count > 1 ? 'x' : ''}${r.skipped?.length ? ` (ignoré : ${r.skipped.join(', ')})` : ''}`, r.skipped?.length ? 'warn' : 'success', 6500);
    } catch (e) { btn.disabled = false; showErr(errText(e)); }
  });
  return modal;
}

/* ======================================================================================================
 * A2 — Périodes
 * ==================================================================================================== */
const STATE = { upcoming: ['À venir', 'bg-sky-100 text-sky-800'], current: ['En cours', 'bg-emerald-100 text-emerald-800'], ended: ['Terminée', 'bg-slate-100 text-slate-500'] };

export function openPeriodsDialog({ store, api, onChanged, onGoTo }) {
  const userId = store.state.targetUserId, self = store.state.user.id;
  const editable = store.canEdit;
  const modal = openModal({ width: 'max-w-xl', html: `
    <div class="px-6 py-4 border-b border-slate-100"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-calendar-days text-violet-600 mr-2"></i>Périodes</h3>
      <p class="text-[0.6875rem] text-slate-500">${userId !== self ? esc(store.employee(userId)?.name || '') + ' · ' : ''}Un planning différent pour une partie de l'année (ex. saison de mai à octobre). Pendant la période, ses créneaux remplacent le planning habituel ; après, le planning habituel revient.</p></div>
    <div class="p-6 space-y-4">
      <div id="pdList" class="space-y-2"><div class="text-xs text-slate-400">Chargement…</div></div>
      ${editable ? `<div class="bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-3"><div class="text-xs font-bold text-slate-700" id="pdFormTitle">Nouvelle période</div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="pdName">Nom</label><input id="pdName" maxlength="60" class="${sel}" placeholder="ex. Saison 2027"></div>
        <div class="grid grid-cols-2 gap-3"><div><label class="block text-xs font-semibold text-slate-600 mb-1" for="pdFrom">Du</label>${dateField('pdFrom', '', { cls: sel })}</div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="pdTo">Au (inclus)</label>${dateField('pdTo', '', { cls: sel })}</div></div>
        <label id="pdCopyWrap" class="flex items-start gap-2 text-xs text-slate-700"><input id="pdCopy" type="checkbox" checked class="mt-0.5"><span>Partir d'une <b>copie du planning habituel</b> (à modifier ensuite en mode Hebdomadaire ou Bi-hebdomadaire, sur une semaine de la période).</span></label>
        <div class="flex justify-end gap-2"><button type="button" id="pdReset" class="hidden px-3 py-1.5 text-xs text-slate-600">Annuler la modification</button><button type="button" id="pdSave" data-write data-primary class="px-4 py-1.5 text-xs font-semibold text-white bg-violet-600 hover:bg-violet-700 rounded-lg">Créer la période</button></div></div>` : ''}
      <div id="pdError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
    </div>
    <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end rounded-b-2xl"><button type="button" id="pdClose" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Fermer</button></div>` });
  const $ = (id) => modal.el.querySelector('#' + id);
  const showErr = (m) => { $('pdError').textContent = m; $('pdError').classList.remove('hidden'); };
  let periods = [], editing = null;

  const resetForm = () => {
    editing = null;
    if (!editable) return;
    $('pdFormTitle').textContent = 'Nouvelle période'; $('pdSave').textContent = 'Créer la période';
    $('pdName').value = ''; $('pdFrom').value = ''; $('pdTo').value = '';
    $('pdCopyWrap').classList.remove('hidden'); $('pdReset').classList.add('hidden');
  };
  async function load() {
    try { ({ periods } = await api.get('/periods', { user: userId })); } catch (e) { return showErr(errText(e)); }
    $('pdList').innerHTML = periods.length ? periods.map((p) => `<div class="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2" data-period="${p.id}">
        <span class="text-sm font-bold text-slate-800">${esc(p.name)}</span><span class="text-xs text-slate-500">${esc(frShort(p.from))} – ${esc(frShort(p.to))} ${esc(p.to.slice(0, 4))}</span>
        <span class="text-[0.625rem] font-bold px-2 py-0.5 rounded-full ${STATE[p.state][1]}">${STATE[p.state][0]}</span>
        <span class="ml-auto flex gap-1">
          <button type="button" data-go="${p.id}" class="px-2 py-1 text-[0.6875rem] font-semibold rounded-lg border border-slate-200 hover:bg-slate-50" title="Afficher la première semaine de la période">Voir</button>
          ${editable ? `<button type="button" data-edit="${p.id}" class="px-2 py-1 text-[0.6875rem] font-semibold rounded-lg border border-slate-200 hover:bg-slate-50">Modifier</button>` : ''}
          ${editable && p.state !== 'ended' ? `<button type="button" data-del="${p.id}" class="px-2 py-1 text-[0.6875rem] font-semibold rounded-lg border border-red-200 text-red-700 hover:bg-red-50">${p.state === 'upcoming' ? 'Supprimer' : 'Terminer'}</button>` : ''}</span></div>`).join('')
      : '<div class="text-xs text-slate-400 text-center py-3">Aucune période : le planning habituel s\'applique toute l\'année.</div>';
    modal.el.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { const p = periods.find((x) => String(x.id) === b.dataset.go); modal.close(); onGoTo?.(p); }));
    modal.el.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      editing = periods.find((x) => String(x.id) === b.dataset.edit);
      $('pdFormTitle').textContent = `Modifier « ${editing.name} »`; $('pdSave').textContent = 'Enregistrer';
      $('pdName').value = editing.name; $('pdFrom').value = isoToFr(editing.from); $('pdTo').value = isoToFr(editing.to);
      $('pdCopyWrap').classList.add('hidden'); $('pdReset').classList.remove('hidden'); $('pdName').focus();
    }));
    modal.el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const p = periods.find((x) => String(x.id) === b.dataset.del);
      const msg = p.state === 'upcoming'
        ? `Supprimer la période « ${p.name} » et son planning ? Elle n'a pas commencé : rien dans le passé ne change.`
        : `Terminer la période « ${p.name} » hier ? À partir d'aujourd'hui, le planning habituel revient. Les jours passés gardent la période.`;
      if (!(await confirmDialog({ title: 'Confirmation requise', message: msg, confirmLabel: p.state === 'upcoming' ? 'Supprimer' : 'Terminer', danger: true }))) return;
      try { await api.del(`/periods/${p.id}`); await onChanged(); toast(p.state === 'upcoming' ? 'Période supprimée' : 'Période terminée', 'success'); resetForm(); load(); }
      catch (e) { showErr(errText(e)); }
    }));
  }
  load();
  $('pdClose').addEventListener('click', () => modal.close());
  $('pdReset')?.addEventListener('click', resetForm);
  $('pdSave')?.addEventListener('click', async () => {
    $('pdError').classList.add('hidden');
    const name = $('pdName').value.trim(), from = readDate($('pdFrom')), to = readDate($('pdTo'));
    if (!name) return showErr('Donnez un nom à la période.');
    if (!from || !to) return showErr('Dates invalides : jj/mm/aaaa.');
    try {
      // dates over past days: the server asks for a confirmation first (PAST_CONFIRM); null = declined, nothing changed
      if (editing) {
        const body = { name, to }; if (from !== editing.from) body.from = from;
        if (!(await withPastConfirm((x) => api.patch(`/periods/${editing.id}`, { ...body, ...x })))) return;
        toast('Période modifiée', 'success');
      } else {
        const r = await withPastConfirm((x) => api.post('/periods', { ...(userId !== self ? { userId } : {}), name, from, to, copyUsual: $('pdCopy').checked, ...x }));
        if (!r) return;
        toast(`Période créée${r.copied ? ` : ${r.copied} créneau${r.copied > 1 ? 'x' : ''} copié${r.copied > 1 ? 's' : ''}` : ''}`, 'success');
      }
      await onChanged(); resetForm(); load();
    } catch (e) { showErr(errText(e)); }
  });
  return modal;
}
