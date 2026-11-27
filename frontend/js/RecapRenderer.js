// Rapport récapitulatif. Numbers come from /api/recap (integer minutes, computed by the same code as the
// timetable); this module only formats them. Excédent / Déficit = deltaMinutes sign (worked − model).
//   B2: a co-employeur filter narrows the cards, the totals and the list of changes to one co-employeur (récup shown).
//   B4: « Heures par lieu » = hours really worked per place, for the period and since 1 January.

import { esc, fmtDuration, fmtSigned, frShort, DAY_NAMES, weekdayOf, statusName, itemTitle } from './util.js';
import { attachTooltip } from './Tooltip.js';

const badge = (delta) => delta > 0
  ? `<span class="bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold px-2.5 py-1 rounded-full whitespace-nowrap"><i class="fa-solid fa-arrow-up mr-1"></i>${fmtSigned(delta)} Excédent</span>`
  : delta < 0
    ? `<span class="bg-red-100 text-red-800 border border-red-200 text-xs font-bold px-2.5 py-1 rounded-full whitespace-nowrap"><i class="fa-solid fa-arrow-down mr-1"></i>${fmtSigned(delta)} Déficit</span>`
    : `<span class="bg-slate-100 text-slate-700 border border-slate-200 text-xs font-bold px-2.5 py-1 rounded-full whitespace-nowrap">${fmtDuration(0)} Équilibré</span>`;

/** "dont 7h de congés · 3h fériés" under a counted total, then the récup (shown, not counted). */
const parts = (r) => {
  const out = [];
  if (r.congeMinutes) out.push(`${fmtDuration(r.congeMinutes)} de congés`);
  if (r.ferieMinutes) out.push(`${fmtDuration(r.ferieMinutes)} fériés`);
  if (r.absenceMinutes) out.push(`${fmtDuration(r.absenceMinutes)} d'absences comptées`);
  return (out.length ? `<span class="block text-[0.625rem] font-semibold text-emerald-700">dont ${out.join(' · ')}</span>` : '')
    + (r.recupMinutes ? `<span data-recup class="block text-[0.625rem] font-semibold text-sky-700">Récup : ${fmtDuration(r.recupMinutes)} (non comptée)</span>` : '');
};

const KEYS = ['baselineMinutes', 'workedMinutes', 'congeMinutes', 'ferieMinutes', 'absenceMinutes', 'recupMinutes'];
const totalsOf = (rows) => {
  const t = Object.fromEntries(KEYS.map((k) => [k, rows.reduce((s, r) => s + (r[k] || 0), 0)]));
  return { ...t, deltaMinutes: t.workedMinutes - t.baselineMinutes };
};

export class RecapRenderer {
  constructor({ container, store, onPick }) { Object.assign(this, { container, store, onPick }); }

  /**
   * @param {object} o { recap, yearRecap?, overview?, schedule?, userId, label, period, filterId?, onFilter, onNav, onPeriod }
   */
  render(o) {
    const { recap } = o;
    const filterable = recap.kind !== 'coemployeur' && recap.rows.length > 1;
    const filterId = filterable && recap.rows.some((r) => r.activityId === o.filterId) ? o.filterId : null;
    const head = `<div class="flex flex-wrap items-center justify-between gap-3">
      <div><h3 class="font-bold text-slate-900 text-base">${recap.kind === 'coemployeur' ? `Heures effectuées pour ${esc(recap.activity?.name ?? '')}` : 'Heures du modèle et heures effectuées'}</h3>
        <p class="text-xs text-slate-500">Période : ${esc(o.label)}</p></div>
      <div class="flex flex-wrap items-center gap-2">
        ${filterable ? `<label class="flex items-center gap-1.5 text-xs font-semibold text-slate-500">Co-employeur
          <select id="recapFilter" class="bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-800"><option value="">Tous</option>${recap.rows.map((r) => `<option value="${r.activityId}" ${r.activityId === filterId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>` : ''}
        <div class="flex bg-white border border-slate-200 p-1 rounded-xl text-xs font-semibold">
          ${['week', 'month'].map((p) => `<button data-period="${p}" class="px-3 py-1.5 rounded-lg ${o.period === p ? 'bg-indigo-600 text-white shadow' : 'text-slate-600 hover:bg-slate-100'}">${p === 'week' ? 'Semaine' : 'Mois'}</button>`).join('')}
        </div>
        <button data-nav="-1" title="Précédent (flèche gauche)" aria-label="Période précédente" class="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"><i class="fa-solid fa-chevron-left text-xs"></i></button>
        <button data-nav="0" class="px-3 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold">Aujourd'hui</button>
        <button data-nav="1" title="Suivant (flèche droite)" aria-label="Période suivante" class="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"><i class="fa-solid fa-chevron-right text-xs"></i></button>
      </div></div>`;

    let body = '';
    if (recap.kind === 'coemployeur') body = this.ledger(recap) + this.places(recap.locations, null);
    else body = (o.overview ? this.overview(o.overview, o.userId) : '') + this.employee(recap, o.schedule, o.userId, filterId, o.yearRecap);
    this.container.innerHTML = head + body;

    this.container.querySelector('#recapFilter')?.addEventListener('change', (e) => o.onFilter?.(e.target.value ? Number(e.target.value) : null));
    this.container.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => o.onPeriod(b.dataset.period)));
    this.container.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => o.onNav(Number(b.dataset.nav))));
    this.container.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => this.onPick(Number(b.dataset.pick))));
    this.container.querySelectorAll('[data-acc]').forEach((b) => b.addEventListener('click', () => document.getElementById(b.dataset.acc)?.classList.toggle('hidden')));
    this.container.querySelectorAll('[data-comment]').forEach((el) => {
      const txt = el.dataset.comment;
      attachTooltip(el, () => `<div class="font-bold text-indigo-300 flex items-center space-x-1.5"><i class="fa-solid fa-comment-dots text-indigo-400"></i><span>Commentaire d'Activité</span></div><div class="text-slate-200 font-medium italic">"${esc(txt)}"</div>`);
    });
  }

  totalsCard(t, label = 'total') {
    return `<div data-totals class="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs grid grid-cols-3 gap-4 text-xs items-center">
      <div><span class="text-slate-400 block text-[0.625rem] uppercase font-semibold">Modèle (${esc(label)})</span><span class="font-bold text-slate-800 text-base">${fmtDuration(t.baselineMinutes)}</span></div>
      <div><span class="text-slate-400 block text-[0.625rem] uppercase font-semibold">Réel compté (${esc(label)})</span><span class="font-bold text-slate-900 text-base">${fmtDuration(t.workedMinutes)}</span>${parts(t)}</div>
      <div class="text-right">${badge(t.deltaMinutes)}</div></div>`;
  }

  /** B4: hours really worked per place, for the period and (when given) since 1 January. */
  places(period, year) {
    const ids = [...new Set([...(period || []), ...(year || [])].map((l) => l.locationId))];
    if (!ids.length) return '';
    const of = (list, id) => (list || []).find((l) => l.locationId === id);
    return `<div data-places class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-800"><i class="fa-solid fa-location-dot text-indigo-600 mr-2"></i>Heures travaillées par lieu</div>
      <table class="w-full text-xs"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Lieu</th><th class="text-right p-3">Sur la période</th>${year ? '<th class="text-right p-3">Depuis le 1<sup>er</sup> janvier</th>' : ''}</tr></thead>
      <tbody class="divide-y divide-slate-100">${ids.map((id) => { const l = of(period, id) || of(year, id); return `<tr data-place="${id}"><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(l.color)}"></span>${esc(l.name)}</span></td>
        <td class="p-3 text-right font-bold text-slate-900">${fmtDuration(of(period, id)?.minutes || 0)}</td>${year ? `<td class="p-3 text-right font-semibold text-slate-600">${fmtDuration(of(year, id)?.minutes || 0)}</td>` : ''}</tr>`; }).join('')}</tbody></table>
      <p class="px-4 py-2 text-[0.6875rem] text-slate-500 border-t border-slate-100">Seulement les heures travaillées : ni congés, ni jours fériés, ni absences, ni récup.</p></div>`;
  }

  ledger(recap) {
    if (!recap.rows.length) return `<div class="bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400 text-sm">Aucun salarié ne travaille pour votre structure sur cette période.</div>`;
    return this.totalsCard(recap.totals) + `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden"><table class="w-full text-xs">
      <thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Salarié</th><th class="text-right p-3">Modèle</th><th class="text-right p-3">Effectué</th><th class="text-right p-3">Écart</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${recap.rows.map((r) => `<tr><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(r.color)}"></span>${esc(r.name)}</span></td>
        <td class="p-3 text-right font-semibold text-slate-600">${fmtDuration(r.baselineMinutes)}</td><td class="p-3 text-right font-bold text-slate-900">${fmtDuration(r.workedMinutes)}${parts(r)}</td><td class="p-3 text-right">${badge(r.deltaMinutes)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  overview(ov, selectedId) {
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-800"><i class="fa-solid fa-users text-indigo-600 mr-2"></i>Tous les salariés</div>
      <table class="w-full text-xs"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Salarié</th><th class="text-right p-3">Modèle</th><th class="text-right p-3">Effectué</th><th class="text-right p-3">Écart</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${ov.rows.map((r) => `<tr data-pick="${r.userId}" class="cursor-pointer hover:bg-slate-50 ${r.userId === selectedId ? 'bg-indigo-50/60' : ''}"><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(r.color)}"></span>${esc(r.name)}</span></td>
        <td class="p-3 text-right font-semibold text-slate-600">${fmtDuration(r.baselineMinutes)}</td><td class="p-3 text-right font-bold text-slate-900">${fmtDuration(r.workedMinutes)}${parts(r)}</td><td class="p-3 text-right">${badge(r.deltaMinutes)}</td></tr>`).join('')}
      <tr class="bg-slate-50 font-bold"><td class="p-3">Total</td><td class="p-3 text-right">${fmtDuration(ov.totals.baselineMinutes)}</td><td class="p-3 text-right">${fmtDuration(ov.totals.workedMinutes)}</td><td class="p-3 text-right">${badge(ov.totals.deltaMinutes)}</td></tr></tbody></table></div>`;
  }

  employee(recap, schedule, userId, filterId, yearRecap) {
    const { store } = this;
    const shown = filterId ? recap.rows.filter((r) => r.activityId === filterId) : recap.rows;
    const cards = shown.map((r) => `<div data-recap-card="${r.activityId}" class="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs flex flex-col justify-between space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center space-x-2 min-w-0"><span class="w-3 h-3 rounded-full flex-none" style="background-color:${esc(r.color || '#6366f1')}"></span><span class="font-bold text-slate-800 text-sm truncate">${esc(r.name)}${r.isActive === false ? ' <span class="text-[0.625rem] font-semibold text-slate-400">(archivé)</span>' : ''}</span></div>
          ${badge(r.deltaMinutes)}</div>
        <div class="grid grid-cols-2 gap-2 text-xs pt-1 border-t border-slate-100">
          <div><span class="text-slate-400 block text-[0.625rem] uppercase font-semibold">Modèle</span><span class="font-bold text-slate-700">${fmtDuration(r.baselineMinutes)}</span></div>
          <div><span class="text-slate-400 block text-[0.625rem] uppercase font-semibold">Réel compté</span><span class="font-bold text-slate-900">${fmtDuration(r.workedMinutes)}</span>${parts(r)}</div>
        </div></div>`).join('');

    const changes = [];
    for (const d of schedule?.days ?? []) for (const it of d.items) if (it.kind === 'ponctual' && (!filterId || it.activityId === filterId)) changes.push({ d, it });
    const rows = changes.map(({ d, it }, idx) => {
      const base = it.replacedSlot ? (toMin(it.replacedSlot.end) - toMin(it.replacedSlot.start)) : 0;
      const delta = (it.counted ? it.minutes : 0) - base;
      const act = itemTitle(store, it), loc = store.locationOf(it.locationId)?.name || '';
      const tag = it.status === 'cancelled' ? '<span class="bg-slate-100 text-slate-500 border border-slate-200 text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full">Annulé</span>'
        : it.status === 'recup' ? '<span class="bg-sky-100 text-sky-800 border border-sky-200 text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full">Récup</span>'
        : it.status === 'conge' ? '<span class="bg-emerald-100 text-emerald-800 border border-emerald-200 text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full">Congé</span>'
        : it.status === 'absence' ? `<span class="bg-slate-100 text-slate-700 border border-slate-300 text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full">${esc(statusName(store, it))}</span>`
        : it.swapDate ? `<span class="bg-violet-100 text-violet-800 border border-violet-200 text-[0.625rem] font-bold px-1.5 py-0.5 rounded-full">⇄ échangé (${esc(frShort(it.swapDate))})</span>` : '';
      const sub = it.replacedSlot ? `Remplace ${esc(store.activityName(it.replacedSlot.activityId))} ${esc(it.replacedSlot.start)}–${esc(it.replacedSlot.end)}` : 'Ajout hors modèle';
      return `<div class="hover:bg-slate-50 transition-colors p-4" data-comment="${esc(it.comment || 'pas de commentaire')}">
        <div class="flex flex-wrap items-center justify-between gap-3 cursor-pointer" data-acc="recap-acc-${idx}">
          <div class="flex items-center space-x-3">
            <div class="bg-indigo-50 border border-indigo-200 text-indigo-700 px-3 py-1 rounded-xl text-center"><div class="font-bold text-xs">${esc(frShort(d.date))}</div><div class="text-[0.625rem] opacity-80">${DAY_NAMES[weekdayOf(d.date)]}</div></div>
            <div><h4 class="font-bold text-slate-800 text-sm ${it.status === 'cancelled' ? 'line-through text-slate-400' : ''}">${esc(act)} ${tag}</h4>
              <div class="text-xs text-slate-500 flex items-center space-x-3"><span><i class="fa-regular fa-clock mr-1"></i>${esc(it.start)} - ${esc(it.end)} (${fmtDuration(it.minutes)})</span><span><i class="fa-solid fa-location-dot mr-1"></i>${esc(loc)}</span></div></div>
          </div>
          <div class="flex items-center space-x-3">${delta === 0 ? '<span class="text-xs font-bold px-2.5 py-1 rounded-full border bg-slate-50 text-slate-500 border-slate-200">sans effet</span>' : badge(delta)}<i class="fa-solid fa-chevron-down text-xs text-slate-400"></i></div>
        </div>
        <div id="recap-acc-${idx}" class="hidden pt-3 mt-3 border-t border-slate-100 space-y-1 text-xs">
          <div class="text-slate-500 font-semibold uppercase text-[0.625rem] tracking-wider">${sub}</div>
          <div class="bg-slate-100 p-3 rounded-xl text-slate-800 italic border border-slate-200">"${esc(it.comment || 'pas de commentaire')}"</div></div></div>`;
    }).join('');

    const who = userId !== store.state.user.id ? ` — ${esc(store.employee(userId)?.name || '')}` : '';
    const one = filterId ? shown[0] : null;
    return `<div class="space-y-4"><div class="font-bold text-sm text-slate-800">Récapitulatif par co-employeur${who}</div>
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">${cards || '<div class="text-slate-400 text-sm">Aucun co-employeur dans la liste.</div>'}</div>
      ${one ? '' : this.totalsCard(totalsOf(shown))}
      ${one ? '' : this.places(recap.locations, yearRecap?.locations)}
      <div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between"><span class="font-bold text-sm text-slate-800"><i class="fa-solid fa-pen-to-square text-indigo-600 mr-2"></i>Modifications ponctuelles${one ? ` · ${esc(one.name)}` : ''}</span><span class="bg-indigo-100 text-indigo-700 text-[0.625rem] font-bold px-2.5 py-0.5 rounded-full">${changes.length} saisie(s)</span></div>
        <div class="divide-y divide-slate-100">${rows || '<div class="p-8 text-center text-slate-400 text-xs"><i class="fa-solid fa-folder-open text-2xl mb-2 text-slate-300 block"></i>Aucune saisie ponctuelle enregistrée pour cette période.</div>'}</div></div></div>`;
  }
}
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
