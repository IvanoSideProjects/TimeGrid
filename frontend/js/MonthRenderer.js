// Month view: one cell per day with small pills. Data = /api/schedule over the weeks that cover the month.

import { DAY_NAMES, esc, frLong, getContrastTextColor, statusStyle, modeLabel, leaveOfDay, LEAVE_BADGE, absenceOfDay, statusName, itemTitle, itemColor, overtimeOf, OVERTIME_HINT, fmtDuration } from './util.js';
import { attachTooltip } from './Tooltip.js';

export class MonthRenderer {
  constructor({ container, store, onDayClick, onItemClick }) { Object.assign(this, { container, store, onDayClick, onItemClick }); }

  render(data, { monthPrefix, editable, clickable = true }) {
    const { store } = this;
    const today = store.today;
    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-7 gap-2 max-w-6xl mx-auto bg-white p-4 rounded-2xl shadow-xs border border-slate-200 m-4';
    DAY_NAMES.forEach((n) => grid.insertAdjacentHTML('beforeend', `<div class="text-center font-bold text-xs text-slate-500 py-2 uppercase tracking-wider">${n}</div>`));

    for (const d of data.days) {
      const inMonth = d.date.startsWith(monthPrefix), isToday = d.date === today, leave = leaveOfDay(d), absence = absenceOfDay(store, d);
      const cell = document.createElement('div');
      const over = inMonth ? overtimeOf(d, today) : 0;
      if (over) { cell.dataset.overtime = over; cell.title = `${OVERTIME_HINT} : +${fmtDuration(over)}`; }
      cell.className = `rounded-xl h-28 p-2 border flex flex-col overflow-hidden ${isToday ? 'bg-indigo-50/40 border-indigo-200' : over ? 'bg-orange-50 border-orange-300' : d.holiday ? 'bg-amber-50/60 border-amber-200' : leave ? 'bg-emerald-50 border-emerald-300' : absence ? 'bg-slate-100 border-slate-300' : inMonth ? 'bg-white border-slate-200' : 'bg-slate-50/60 border-slate-100'} ${inMonth ? '' : 'opacity-60'} ${editable ? 'cursor-pointer hover:border-indigo-300' : ''}`;
      const total = d.workedMinutes;
      cell.innerHTML = `<div class="flex items-center justify-between gap-1"><span class="text-xs font-bold ${isToday ? 'text-indigo-600' : 'text-slate-700'}">${Number(d.date.slice(8))}</span>
        ${d.holiday ? `<span class="text-[0.5625rem] font-bold text-amber-800 truncate" title="${esc(d.holiday.name)}"><i class="fa-solid fa-flag mr-0.5"></i>${esc(d.holiday.name)}</span>` : ''}
        ${absence && !leave && !d.holiday ? `<span data-absence class="text-[0.5625rem] font-bold text-slate-700 truncate"><span class="inline-block w-2 h-2 rounded-full mr-0.5 align-middle" style="background:${esc(absence.color)}"></span>${esc(absence.label)}</span>` : ''}
        ${leave && !d.holiday ? `<span data-leave="${leave}" class="text-[0.5625rem] font-bold text-emerald-800 truncate"><i class="fa-solid fa-umbrella-beach mr-0.5"></i>${LEAVE_BADGE[leave]}</span>` : ''}
        ${over ? `<span class="text-[0.5625rem] font-bold text-orange-800 flex-none"><i class="fa-solid fa-arrow-trend-up mr-0.5"></i>+${esc(fmtDuration(over))}</span>`
          : total ? `<span class="text-[0.5625rem] font-semibold text-slate-400 flex-none">${esc(fmtDuration(total))}</span>` : ''}</div>`;
      const list = document.createElement('div'); list.className = 'space-y-1 overflow-y-auto flex-1 mt-1';
      for (const it of d.items.filter((i) => i.status !== 'cancelled')) {
        const pill = document.createElement('div');
        pill.className = 'px-1.5 py-0.5 rounded text-[0.625rem] font-bold truncate shadow-2xs';
        const bg = itemColor(store, it);
        const fg = ['conge', 'ferie', 'absence'].includes(it.status) ? '#0f172a' : getContrastTextColor(bg);
        pill.style.cssText = `background-color:${bg};color:${fg}`;
        pill.dataset.status = it.status;
        const st = statusStyle(it.status, getContrastTextColor(bg), it.masked || (store.isPrivate(it.activityId) ? 'private' : null));
        if (st) { pill.style.backgroundImage = st.backgroundImage; pill.style.border = st.border.replace('2px', '1px'); }
        const tag = it.status !== 'active' ? ` (${statusName(store, it).toLowerCase()})` : it.swapDate ? ' ⇄' : '';
        const title = itemTitle(store, it), loc = store.locationOf(it.locationId)?.name;
        pill.textContent = `${it.start} ${title}${tag}`;
        attachTooltip(pill, () => `<div class="font-bold text-indigo-300">${esc(title)}${it.status !== 'active' ? ` · ${esc(statusName(store, it))}` : ''}</div>
          <div class="text-slate-300">${esc(it.start)} – ${esc(it.end)}${loc ? ` · ${esc(loc)}` : ''}</div>
          <div class="text-slate-400 text-[0.625rem] uppercase">${it.masked ? '' : `${esc(modeLabel(it.mode))} · `}${esc(frLong(d.date))}</div>
          ${it.swapDate ? `<div class="text-violet-300 text-[0.6875rem]">⇄ Échangé avec le ${esc(frLong(it.swapDate))}</div>` : ''}
          ${it.comment ? `<div class="italic text-slate-400">« ${esc(it.comment)} »</div>` : ''}`);
        if (clickable) {
          pill.classList.add('cursor-pointer', 'focus:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-indigo-500');
          pill.tabIndex = 0; pill.setAttribute('role', 'button');
          pill.addEventListener('click', (e) => { e.stopPropagation(); this.onItemClick(it, d.date); });
          pill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); this.onItemClick(it, d.date); } });
        }
        list.appendChild(pill);
      }
      cell.appendChild(list);
      if (editable) {
        cell.addEventListener('click', () => this.onDayClick(d.date));
        cell.tabIndex = 0; cell.setAttribute('role', 'button'); cell.setAttribute('aria-label', `Ajouter une saisie le ${frLong(d.date)}`);
        cell.classList.add('focus:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-indigo-500');
        cell.addEventListener('keydown', (e) => { if (e.target === cell && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); this.onDayClick(d.date); } });
      }
      grid.appendChild(cell);
    }
    this.container.innerHTML = ''; this.container.appendChild(grid);
  }
}
