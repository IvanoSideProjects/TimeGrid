// Vue Globale — same interface as online_viewer_net__13__v2: one row per team member, seven day cells, and the
// non-linear time scale (00-08h = 5 %, 08-16h = 90 %, 16-24h = 5 %). Bars are coloured by employer (default) or by
// place, at the viewer's choice. What each person sees of the others is decided by the server (groups, levels):
// « Privé » and « Indisponible » bars arrive with times only.
//
// Groups: the whole team, one section per co-employeur, a single co-employeur (all derived from the employees'
// lists), or a named group set by an administrator (Administration → Groupes).
//
// A5: clicking an empty part of one's own row (any row for an administrator) opens a new entry at that time.

import { DAY_NAMES, esc, frShort, timeToMinutes, timeToPercent, getContrastTextColor, statusStyle, modeLabel, roleLabel, leaveOfDay, LEAVE_BADGE, absenceOfDay, statusName, itemTitle, itemColor } from './util.js';
import { attachTooltip, hideTooltips } from './Tooltip.js';
import { StateManager } from './StateManager.js';

/** Inverse of timeToPercent, rounded to 30 minutes: where a click lands on the non-linear scale. */
export function percentToMinutes(p) {
  const m = p <= 5 ? (p / 5) * 480 : p <= 95 ? 480 + ((p - 5) / 90) * 480 : 960 + ((p - 95) / 5) * 480;
  return Math.max(0, Math.min(1410, Math.round(m / 30) * 30));
}

export class GlobalViewRenderer {
  /** onCellClick(userId, date, minutes) · onBarClick(userId, item, date) · canEditRow(userId) → bool */
  constructor({ container, legend, store, onColorBy, onGroup, onCellClick, onBarClick, canEditRow, onProfile }) {
    Object.assign(this, { container, legend, store, onColorBy, onGroup, onCellClick, onBarClick, canEditRow, onProfile });
  }

  /** Co-employeurs that have at least one employee in this view, in name order: [{ id, name, color, members:Set }] */
  employers(data) {
    const { store } = this, byId = new Map();
    for (const u of data.employees) {
      for (const a of store.employee(u.id)?.activities || []) {
        const id = StateManager.aid(a);
        if (store.isPrivate(id)) continue;
        if (!byId.has(id)) byId.set(id, { id, name: store.activityName(id), color: store.colorForActivity(id), members: new Set() });
        byId.get(id).members.add(u.id);
      }
    }
    return [...byId.values()].sort((x, y) => x.name.localeCompare(y.name, 'fr'));
  }

  /** [{ title?, color?, employees }] for the group chosen by the viewer. */
  sections(data) {
    const g = this.store.state.globalGroup || 'all', emps = this.employers(data);
    if (g === 'byEmployer') {
      const out = emps.map((e) => ({ title: e.name, color: e.color, employees: data.employees.filter((u) => e.members.has(u.id)) }));
      const none = data.employees.filter((u) => !emps.some((e) => e.members.has(u.id)));
      if (none.length) out.push({ title: 'Sans co-employeur', color: '#94a3b8', employees: none });
      return out;
    }
    if (g.startsWith('a:')) {
      const e = emps.find((x) => String(x.id) === g.slice(2));
      if (e) return [{ employees: data.employees.filter((u) => e.members.has(u.id)) }];
    }
    if (g.startsWith('g:')) {
      const grp = this.store.groups.find((x) => String(x.id) === g.slice(2));
      if (grp) { const m = new Set(grp.memberIds); return [{ employees: data.employees.filter((u) => m.has(u.id)) }]; }
    }
    return [{ employees: data.employees }];
  }

  render(data) {
    const { store } = this;
    const today = store.today, byPlace = store.state.globalColorBy === 'location';
    const weekDays = data.employees[0]?.days ?? [];
    let html = `<div class="grid grid-cols-8 gap-2 pb-3 border-b border-slate-200 font-bold text-xs text-slate-500 uppercase text-center sticky top-0 bg-white z-10">
      <div class="text-left pl-2 flex items-center space-x-1 text-slate-700"><i class="fa-solid fa-users text-indigo-600"></i><span>Membre de l'Équipe</span></div>`;
    for (const d of weekDays) {
      const isToday = d.date === today;
      html += `<div class="py-1.5 rounded-lg border ${isToday ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : d.holiday ? 'bg-amber-50 border-amber-200' : 'bg-slate-50 border-slate-200'}">
        <div>${DAY_NAMES[d.weekday]}</div><div class="text-[0.625rem] font-medium opacity-80">${esc(frShort(d.date))}</div>
        ${d.holiday ? `<div class="text-[0.5625rem] font-bold text-amber-800 normal-case truncate px-1" title="Jour férié"><i class="fa-solid fa-flag mr-0.5"></i>${esc(d.holiday.name)}</div>` : ''}
        <div class="flex justify-between text-[0.5rem] font-semibold text-slate-400 px-1 pt-0.5 border-t border-slate-200/60 mt-1"><span>00h</span><span class="text-indigo-600 font-extrabold">08h - 16h (90%)</span><span>24h</span></div>
      </div>`;
    }
    html += `</div><div class="divide-y divide-slate-100 flex-1 overflow-y-auto mt-2 space-y-2">`;
    const sections = this.sections(data);
    if (!sections.some((s) => s.employees.length)) html += `<div class="p-10 text-center text-slate-400 text-sm">Aucun salarié à afficher.</div>`;

    for (const sec of sections) {
      if (sec.title) html += `<div data-group-head class="flex items-center gap-2 pt-3 pb-1 px-1 text-xs font-bold text-slate-700"><span class="w-3 h-3 rounded-full border border-black/10" style="background:${esc(sec.color)}"></span><span>${esc(sec.title)}</span><span class="text-[0.625rem] font-semibold text-slate-400">${sec.employees.length} salarié${sec.employees.length > 1 ? 's' : ''}</span></div>`;
      for (const u of sec.employees) {
        const role = store.employee(u.id)?.role;
        const editableRow = !!this.canEditRow?.(u.id);
        html += `<div class="grid grid-cols-8 gap-2 items-center py-2 min-h-[64px] hover:bg-slate-50/60 rounded-xl px-1" ${editableRow ? 'data-editable-row' : ''}>
          <div class="flex items-center space-x-2.5 pr-2">
            <div class="w-8 h-8 rounded-full text-white font-bold text-xs flex items-center justify-center shadow-xs" style="background-color:${esc(u.color)}">${esc(u.name.charAt(0).toUpperCase())}</div>
            <div class="overflow-hidden leading-tight"><button type="button" data-profile="${u.id}" title="Ouvrir la page profil" class="block max-w-full font-bold text-slate-800 text-xs truncate text-left hover:text-indigo-700 hover:underline">${esc(u.name)}</button>${role ? `<div class="text-[0.625rem] text-slate-400">${esc(roleLabel(role))}</div>` : ''}</div>
          </div>`;
        for (const d of u.days) {
          const leave = leaveOfDay(d), absence = !leave ? absenceOfDay(store, d) : null;
          html += `<div class="h-12 ${d.holiday ? 'bg-amber-50/70 border-amber-200/80' : leave ? 'bg-emerald-50 border-emerald-300' : absence ? 'bg-slate-100 border-slate-300' : 'bg-slate-50 border-slate-200/80'} ${editableRow ? 'cursor-copy hover:border-indigo-300' : ''} rounded-xl border relative overflow-hidden flex flex-col justify-center p-0.5" data-cell="${u.id}|${d.date}" ${leave ? `data-leave="${leave}" title="${LEAVE_BADGE[leave]}"` : absence ? `data-absence title="${esc(absence.label)}"` : editableRow ? 'title="Cliquer pour ajouter un créneau à cette heure"' : ''}>
            ${leave ? '<i class="fa-solid fa-umbrella-beach absolute top-0.5 right-1 text-[0.5625rem] text-emerald-600 z-20 pointer-events-none" aria-hidden="true"></i>' : ''}
            ${absence ? `<span class="absolute top-1 right-1 w-2 h-2 rounded-full z-20 pointer-events-none" style="background:${esc(absence.color)}" aria-hidden="true"></span>` : ''}
            <div class="absolute left-[5%] top-0 bottom-0 border-r border-indigo-300/50 pointer-events-none z-0" title="08:00"></div>
            <div class="absolute left-[50%] top-0 bottom-0 border-r border-slate-200/60 pointer-events-none z-0" title="12:00"></div>
            <div class="absolute left-[95%] top-0 bottom-0 border-r border-indigo-300/50 pointer-events-none z-0" title="16:00"></div>`;
          d.items.filter((i) => i.status !== 'cancelled').forEach((it, idx) => {
            const l = timeToPercent(timeToMinutes(it.start)), r = timeToPercent(timeToMinutes(it.end)), w = Math.max(1.5, r - l);
            const bg = itemColor(store, it, byPlace);
            const fg = ['conge', 'ferie', 'absence'].includes(it.status) ? '#0f172a' : getContrastTextColor(bg);
            const st = statusStyle(it.status, getContrastTextColor(bg), it.masked || (store.isPrivate(it.activityId) ? 'private' : null));
            const extra = st ? `background-image:${st.backgroundImage};border:${st.border.replace('2px', '1.5px')};` : '';
            const title = itemTitle(store, it);
            const label = it.status === 'active' ? `${it.swapDate ? '⇄ ' : ''}${title}` : `${statusName(store, it)} · ${title}`;
            const clickable = editableRow && !it.masked;
            html += `<div data-bar="${u.id}|${d.date}|${idx}" data-status="${it.status}" ${it.masked ? `data-masked="${it.masked}"` : ''} class="absolute rounded-md h-9 shadow-xs flex items-center px-1.5 text-[0.625rem] font-bold truncate ${clickable ? 'cursor-pointer' : 'cursor-default'} z-10 hover:scale-105 border border-black/10" style="left:${l}%;width:${w}%;background-color:${esc(bg)};color:${fg};${extra}">${esc(label)}</div>`;
          });
          html += `</div>`;
        }
        html += `</div>`;
      }
    }
    this.container.innerHTML = html + `</div>`;

    // Listeners are attached in JS (never inline attributes) so names and comments can hold any character.
    const pop = document.getElementById('globalPopoverTooltip');
    const itemOf = (key) => {
      const [uid, date, idx] = key.split('|');
      const u = data.employees.find((x) => String(x.id) === uid);
      return { u, date, it: u?.days.find((d) => d.date === date)?.items.filter((i) => i.status !== 'cancelled')[Number(idx)] };
    };
    this.container.querySelectorAll('[data-bar]').forEach((el) => {
      const { u, date, it } = itemOf(el.dataset.bar);
      if (!it) return;
      const title = itemTitle(store, it), loc = store.locationOf(it.locationId);
      const tag = it.masked ? '' : it.status === 'active' ? modeLabel(it.mode) : statusName(store, it);
      attachTooltip(el, () => `<div class="flex items-center justify-between border-b border-slate-800 pb-1.5"><span class="font-bold text-indigo-300 text-xs">${esc(u.name)}</span>
             ${tag ? `<span class="text-[0.5625rem] uppercase px-1.5 py-0.5 rounded font-bold bg-indigo-900 text-indigo-200">${esc(tag)}</span>` : ''}</div>
           <div class="font-bold text-sm text-white pt-1.5"><span class="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style="background:${esc(itemColor(store, it))}"></span>${esc(title)}${it.status === 'recup' ? ' (heures non comptées)' : it.status === 'conge' || it.status === 'ferie' ? ' (heures comptées)' : ''}</div>
           <div class="flex items-center justify-between text-slate-300 text-[0.6875rem] pt-1"><span><i class="fa-regular fa-clock mr-1 text-slate-400"></i>${esc(it.start)} - ${esc(it.end)}</span>
             ${loc ? `<span class="font-semibold" style="color:${esc(store.colorForLocation(it.locationId))}"><i class="fa-solid fa-location-dot mr-1"></i>${esc(loc.name)}</span>` : ''}</div>
           ${it.swapDate ? `<div class="text-violet-300 text-[0.6875rem] pt-1">⇄ Échangé avec le ${esc(frShort(it.swapDate))}</div>` : ''}
           ${it.comment ? `<div class="pt-1.5 mt-1.5 border-t border-slate-800 text-[0.6875rem] italic text-slate-400">"${esc(it.comment)}"</div>` : ''}`, pop);
      if (this.canEditRow?.(u.id) && !it.masked) {
        el.addEventListener('click', (e) => { e.stopPropagation(); hideTooltips(); this.onBarClick?.(u.id, it, date); });
      }
    });
    // A5: a click on an empty part of an editable row = a new entry at that time
    this.container.querySelectorAll('[data-editable-row] [data-cell]').forEach((cell) => cell.addEventListener('click', (e) => {
      if (e.target.closest('[data-bar]')) return;
      const [uid, date] = cell.dataset.cell.split('|');
      const r = cell.getBoundingClientRect();
      this.onCellClick?.(Number(uid), date, percentToMinutes(((e.clientX - r.left) / r.width) * 100));
    }));
    // B5: a click on a name opens that person's profile page
    this.container.querySelectorAll('[data-profile]').forEach((b) => b.addEventListener('click', () => { hideTooltips(); this.onProfile?.(Number(b.dataset.profile)); }));
    this.renderLegend(data);
  }

  /** Colour switch + legend of what the colours mean (employers present this week, or places). */
  renderLegend(data) {
    const { store } = this, byPlace = store.state.globalColorBy === 'location';
    const used = new Set(data.employees.flatMap((e) => e.days.flatMap((d) => d.items.filter((i) => !i.masked).map((i) => (byPlace ? i.locationId : i.activityId)))));
    const entries = byPlace
      ? store.state.meta.locations.filter((l) => used.has(l.id)).map((l) => ({ name: l.name, color: l.color, icon: 'fa-location-dot' }))
      : (store.state.meta.activities || []).filter((a) => used.has(a.id) && !a.isPrivate).map((a) => ({ name: a.name, color: a.color, icon: 'fa-building' }));
    const g = store.state.globalGroup || 'all', emps = this.employers(data), groups = store.groups;
    this.legend.innerHTML = `<label class="flex items-center gap-1.5 bg-slate-100 p-1 pl-2.5 rounded-xl text-[0.6875rem] font-semibold text-slate-500">Groupe :
        <select id="gGroup" class="bg-white rounded-lg px-2 py-1 text-[0.6875rem] font-semibold text-slate-800 border border-slate-200">
          <option value="all" ${g === 'all' ? 'selected' : ''}>Toute l'équipe</option>
          <option value="byEmployer" ${g === 'byEmployer' ? 'selected' : ''}>Par co-employeur</option>
          ${groups.length ? `<optgroup label="Groupes">${groups.map((x) => `<option value="g:${x.id}" ${g === `g:${x.id}` ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>` : ''}
          ${emps.length ? `<optgroup label="Un seul co-employeur">${emps.map((e) => `<option value="a:${e.id}" ${g === `a:${e.id}` ? 'selected' : ''}>${esc(e.name)} (${e.members.size})</option>`).join('')}</optgroup>` : ''}
        </select></label>
      <div class="flex bg-slate-100 p-1 rounded-xl text-[0.6875rem] font-semibold" role="group" aria-label="Couleur des créneaux">
        <span class="px-2 py-1 text-slate-500">Couleur :</span>
        ${[['activity', 'Co-employeur'], ['location', 'Lieu']].map(([k, l]) => `<button data-colorby="${k}" class="px-2.5 py-1 rounded-lg ${store.state.globalColorBy === k ? 'bg-white text-indigo-700 shadow' : 'text-slate-500 hover:text-slate-800'}">${l}</button>`).join('')}</div>
      ${entries.map((e) => `<span class="flex items-center space-x-1.5 px-2.5 py-1 rounded-xl text-[0.6875rem] font-bold border border-black/5" style="background-color:${esc(e.color)};color:${getContrastTextColor(e.color)}"><i class="fa-solid ${e.icon} text-[0.5625rem]"></i><span>${esc(e.name)}</span></span>`).join('')}`;
    this.legend.querySelectorAll('[data-colorby]').forEach((b) => b.addEventListener('click', () => this.onColorBy(b.dataset.colorby)));
    this.legend.querySelector('#gGroup').addEventListener('change', (e) => this.onGroup?.(e.target.value));
  }
}
