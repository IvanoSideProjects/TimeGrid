// B5 — page « Profil » : everything about one person on one screen. Opened from the menu (one's own) or by clicking
// a name in the Vue Globale. What is shown follows the same rules as everywhere else: the week is what the viewer may
// see of that person; hours, places and the list of changes are for the person and for administrators only.

import { esc, addDays, mondayOf, firstOfMonth, lastOfMonth, frShort, frLong, frMonthYear, fmtDuration, fmtSigned, roleLabel, DAY_NAMES, itemTitle, itemColor, statusName, getContrastTextColor, overtimeOf } from './util.js';
import { StateManager } from './StateManager.js';

const card = (title, icon, body, attr = '') => `<section ${attr} class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
  <h4 class="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-800"><i class="fa-solid ${icon} text-indigo-600 mr-2"></i>${title}</h4>${body}</section>`;

export class ProfilePage {
  /** onTimetable(userId) · onStatement(userId) · onCalendar() */
  constructor({ root, store, api, onTimetable, onStatement, onCalendar }) { Object.assign(this, { root, store, api, onTimetable, onStatement, onCalendar }); }

  async load(userId) {
    const { store } = this;
    const me = store.state.user, person = store.employee(userId);
    if (!person) { this.root.innerHTML = '<div class="p-10 text-center text-slate-400 text-sm">Personne introuvable.</div>'; return; }
    const self = me.id === userId, full = self || store.isAdmin;
    const today = store.today, mon = mondayOf(today), sun = addDays(mon, 6);
    const month = { from: firstOfMonth(today), to: lastOfMonth(today) }, year = { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    const who = store.isAdmin ? userId : undefined;
    const jobs = [store.schedule({ userId, from: mon, to: sun })];
    if (full) {
      jobs.push(store.recap({ from: mon, to: sun, userId: who }), store.recap({ ...month, userId: who }), store.recap({ ...year, userId: who }),
        store.history({ userId: store.isAdmin ? userId : undefined, limit: 8 }).catch(() => ({ data: { entries: [] } })));
    }
    const [week, rWeek, rMonth, rYear, hist] = (await Promise.all(jobs)).map((r) => r.data);
    this.render({ person, self, full, week, rWeek, rMonth, rYear, entries: (hist?.entries || []).slice(0, 8), mon, sun, today });
  }

  render({ person, self, full, week, rWeek, rMonth, rYear, entries, mon, sun, today }) {
    const { store } = this;
    const acts = (person.activities || []).filter((a) => !a.isPrivate && a.isActive !== false);
    const groups = store.groups.filter((g) => g.memberIds.includes(person.id));
    const head = `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs p-5 flex flex-wrap items-center gap-4">
      <div class="w-14 h-14 rounded-full text-white font-bold text-xl flex items-center justify-center flex-none" style="background:${esc(person.color)}">${esc(person.name.charAt(0).toUpperCase())}</div>
      <div class="min-w-0 flex-1"><h3 data-profile-name class="font-bold text-slate-900 text-lg leading-tight">${esc(person.name)}</h3>
        <p class="text-xs text-slate-500">${esc(roleLabel(person.role))}${groups.length ? ` · ${groups.map((g) => `groupe ${esc(g.name)}`).join(', ')}` : ''}</p>
        <div class="flex flex-wrap gap-1.5 mt-2">${acts.map((a) => { const c = store.colorForActivity(StateManager.aid(a)); return `<span class="px-2 py-0.5 rounded-full text-[0.6875rem] font-bold border border-black/10" style="background:${esc(c)};color:${getContrastTextColor(c)}">${esc(a.name)}</span>`; }).join('') || '<span class="text-xs text-slate-400">Aucun co-employeur dans sa liste.</span>'}</div></div>
      <div class="flex flex-wrap gap-2">
        <button data-act="timetable" class="px-3 h-8 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold"><i class="fa-solid fa-calendar-week mr-1.5 text-indigo-600"></i>Voir le planning</button>
        ${full ? '<button data-act="statement" class="px-3 h-8 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold"><i class="fa-solid fa-file-lines mr-1.5 text-indigo-600"></i>Relevé mensuel</button>' : ''}
        ${self ? '<button data-act="calendar" class="px-3 h-8 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold"><i class="fa-solid fa-calendar-plus mr-1.5 text-indigo-600"></i>Agenda</button>' : ''}
      </div></div>`;

    const days = week.days.map((d) => {
      const live = d.items.filter((i) => i.status !== 'cancelled');
      const over = full ? overtimeOf(d, today) : 0;
      return `<div class="flex items-start gap-3 px-4 py-2 ${d.date === today ? 'bg-indigo-50/60' : over ? 'bg-orange-50' : ''}">
        <div class="w-20 flex-none text-xs"><span class="font-bold text-slate-700">${DAY_NAMES[d.weekday]}</span> <span class="text-slate-500">${esc(frShort(d.date))}</span>${d.holiday ? `<div class="text-[0.625rem] font-bold text-amber-800">${esc(d.holiday.name)}</div>` : ''}${over ? `<div data-overtime class="text-[0.625rem] font-bold text-orange-800">+${esc(fmtDuration(over))} sup</div>` : ''}</div>
        <div class="flex flex-wrap gap-1.5 flex-1">${live.map((it) => { const c = itemColor(store, it); const loc = store.locationOf(it.locationId)?.name;
          return `<span class="px-2 py-1 rounded-lg text-[0.6875rem] font-bold border border-black/10" style="background:${esc(c)};color:${getContrastTextColor(c)}">${esc(it.start)}–${esc(it.end)} · ${esc(itemTitle(store, it))}${it.status !== 'active' ? ` (${esc(statusName(store, it).toLowerCase())})` : ''}${loc ? ` · ${esc(loc)}` : ''}</span>`; }).join('') || '<span class="text-xs text-slate-400">—</span>'}</div></div>`;
    }).join('');

    const line = (label, r) => `<tr><td class="p-3 font-semibold text-slate-700">${label}</td><td class="p-3 text-right text-slate-600">${fmtDuration(r.totals.baselineMinutes)}</td>
      <td class="p-3 text-right font-bold text-slate-900">${fmtDuration(r.totals.workedMinutes)}</td>
      <td class="p-3 text-right font-bold ${r.totals.deltaMinutes > 0 ? 'text-emerald-700' : r.totals.deltaMinutes < 0 ? 'text-red-700' : 'text-slate-500'}">${r.totals.deltaMinutes ? fmtSigned(r.totals.deltaMinutes) : 'équilibré'}</td></tr>`;
    const hours = !full ? '' : card('Heures : prévu et compté', 'fa-chart-pie', `<table data-profile-hours class="w-full text-xs"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Période</th><th class="text-right p-3">Modèle</th><th class="text-right p-3">Compté</th><th class="text-right p-3">Écart</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${line(`Cette semaine`, rWeek)}${line(`${esc(frMonthYear(today))}`, rMonth)}${line(`Année ${today.slice(0, 4)}`, rYear)}</tbody></table>`);
    const byAct = !full ? '' : card(`Par co-employeur · ${esc(frMonthYear(today))}`, 'fa-building', `<table class="w-full text-xs"><tbody class="divide-y divide-slate-100">${rMonth.rows.map((r) => `<tr><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(r.color)}"></span>${esc(r.name)}</span></td>
      <td class="p-3 text-right text-slate-600">${fmtDuration(r.baselineMinutes)} prévues</td><td class="p-3 text-right font-bold text-slate-900">${fmtDuration(r.workedMinutes)} comptées</td>
      <td class="p-3 text-right font-bold ${r.deltaMinutes > 0 ? 'text-emerald-700' : r.deltaMinutes < 0 ? 'text-red-700' : 'text-slate-500'}">${r.deltaMinutes ? fmtSigned(r.deltaMinutes) : 'équilibré'}</td></tr>`).join('') || '<tr><td class="p-4 text-slate-400 text-center">Aucun co-employeur.</td></tr>'}</tbody></table>`);
    const of = (list, id) => list.find((l) => l.locationId === id)?.minutes || 0;
    const placeIds = full ? [...new Set([...rMonth.locations, ...rYear.locations].map((l) => l.locationId))] : [];
    const places = !placeIds.length ? '' : card('Heures travaillées par lieu', 'fa-location-dot', `<table class="w-full text-xs"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Lieu</th><th class="text-right p-3">Ce mois</th><th class="text-right p-3">Cette année</th></tr></thead>
      <tbody class="divide-y divide-slate-100">${placeIds.map((id) => { const l = [...rYear.locations, ...rMonth.locations].find((x) => x.locationId === id); return `<tr><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(l.color)}"></span>${esc(l.name)}</span></td><td class="p-3 text-right font-bold text-slate-900">${fmtDuration(of(rMonth.locations, id))}</td><td class="p-3 text-right text-slate-600">${fmtDuration(of(rYear.locations, id))}</td></tr>`; }).join('')}</tbody></table>`);
    const changes = !full ? '' : card('Dernières modifications', 'fa-clock-rotate-left', `<div class="divide-y divide-slate-100">${entries.map((e) => `<div class="px-4 py-2 text-xs"><div class="font-semibold text-slate-800 ${e.revertedBy != null ? 'line-through text-slate-400' : ''}">${esc(e.summary)}</div><div class="text-[0.6875rem] text-slate-500">${esc(String(e.at).slice(0, 10).split('-').reverse().join('/'))} · ${esc(e.actor?.name || '')}</div></div>`).join('') || '<div class="p-4 text-xs text-slate-400 text-center">Aucune modification enregistrée.</div>'}</div>`);

    this.root.innerHTML = head
      + card(`Semaine du ${esc(frLong(mon))}`, 'fa-calendar-week', `<div data-profile-week class="divide-y divide-slate-100">${days}</div>`)
      + (full ? `<div class="grid grid-cols-1 lg:grid-cols-2 gap-5">${hours}${byAct}${places}${changes}</div>`
        : '<p class="text-xs text-slate-500 px-1">Les heures et les modifications d\'une personne ne sont visibles que par elle-même et par les administrateurs.</p>');
    this.root.querySelector('[data-act=timetable]')?.addEventListener('click', () => this.onTimetable?.(person.id));
    this.root.querySelector('[data-act=statement]')?.addEventListener('click', () => this.onStatement?.(person.id));
    this.root.querySelector('[data-act=calendar]')?.addEventListener('click', () => this.onCalendar?.());
  }
}
