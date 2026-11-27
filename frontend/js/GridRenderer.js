// Week / work-week grid (24 h, 30-minute rows). Pure view: it draws what the API returned and reports what the
// user did through callbacks. It never decides what an edit means — ModalController / main.js do.
//
// Columns are labelled with the REAL date of each day (from /api/schedule), in every mode, instead of "Jour 1…".

import { DAY_NAMES, esc, frShort, frLong, timeToMinutes, minutesToTime, roundTo30, getContrastTextColor, statusStyle, modeLabel, STATUS_HINT, STATUS_ICON, leaveOfDay, LEAVE_BADGE, absenceOfDay, statusName, itemTitle, itemColor, overtimeOf, OVERTIME_HINT, fmtDuration } from './util.js';
import { attachTooltip, hideTooltips } from './Tooltip.js';

const SLOT_PX = 32;
const PX_PER_MIN = SLOT_PX / 30;
const DRAG_THRESHOLD = 5;

export class GridRenderer {
  /**
   * @param {object} o
   * @param {HTMLElement} o.container
   * @param {import('./StateManager.js').StateManager} o.store
   * @param {(date:string, startMin:number)=>void} o.onSlotClick
   * @param {(item:object, date:string)=>void} o.onItemClick
   * @param {(item:object, date:string, newDate:string, start:string, end:string)=>void} o.onItemChange   drag / resize committed
   */
  constructor({ container, store, onSlotClick, onItemClick, onItemChange }) {
    Object.assign(this, { container, store, onSlotClick, onItemClick, onItemChange });
    this.drag = null;
    this._move = (e) => this.onPointerMove(e);
    this._up = (e) => this.onPointerUp(e);
  }

  scrollToWorkingHours() { this.container.scrollTop = 7 * 60 * PX_PER_MIN - 8; }

  /**
   * @param {object} data     /api/schedule response
   * @param {object} opts     { workweek, userId, editable, template, dim:(item)=>boolean }
   */
  render(data, opts = {}) {
    this.data = data; this.opts = opts;
    const keepScroll = this.container.scrollTop;
    const days = data.days.filter((d) => !opts.workweek || d.weekday < 5);
    const today = this.store.today;

    let html = `<div class="sticky top-0 bg-white z-20 border-b border-slate-200 flex flex-none shadow-2xs"><div class="w-16 flex-none border-r border-slate-200 bg-slate-50 flex items-center justify-center text-[0.625rem] font-bold text-slate-400">24H</div>`;
    for (const d of days) {
      const isToday = d.date === today;
      const cancelled = (d.items || []).filter((i) => i.status === 'cancelled');
      const leave = leaveOfDay(d), absence = absenceOfDay(this.store, d);
      const alerts = opts.alerts?.get(d.date) || [];
      const over = opts.template ? 0 : overtimeOf(d, today);
      html += `<div class="flex-1 min-w-[96px] py-2 px-2 border-r border-slate-200 text-center ${isToday ? 'bg-indigo-50/70' : over ? 'bg-orange-50' : d.holiday ? 'bg-amber-50' : leave ? 'bg-emerald-50' : absence ? 'bg-slate-100' : 'bg-slate-50'}" data-head="${d.date}">
        <div class="text-xs font-bold ${isToday ? 'text-indigo-600' : 'text-slate-700'}">${DAY_NAMES[d.weekday]}</div>
        <div class="text-[0.6875rem] ${isToday ? 'text-indigo-500 font-bold' : 'text-slate-400'}">${esc(frShort(d.date))}</div>
        <div class="text-[0.5625rem] text-slate-400 mt-0.5">S${d.isoWeek} · ${d.parity === 'odd' ? 'impaire' : 'paire'}</div>
        ${d.holiday ? `<div data-holiday class="mt-1 text-[0.5625rem] font-bold text-amber-800 bg-amber-100 border border-amber-200 rounded-full px-1.5 py-0.5 truncate" title="Jour férié : les créneaux prévus sont comptés sans être travaillés"><i class="fa-solid fa-flag mr-1"></i>Férié · ${esc(d.holiday.name)}</div>` : ''}
        ${leave ? `<div data-leave="${leave}" class="mt-1 text-[0.5625rem] font-bold text-emerald-800 bg-emerald-100 border border-emerald-200 rounded-full px-1.5 py-0.5 truncate" title="Congé : pas de travail ce jour-là, heures comptées"><i class="fa-solid fa-umbrella-beach mr-1"></i>${LEAVE_BADGE[leave]}</div>` : ''}
        ${absence ? `<div data-absence class="mt-1 text-[0.5625rem] font-bold text-slate-800 bg-white border border-slate-300 rounded-full px-1.5 py-0.5 truncate" title="Absence : pas de travail ce jour-là"><span class="inline-block w-2 h-2 rounded-full mr-1 align-middle" style="background:${esc(absence.color)}"></span>${esc(absence.label)}</div>` : ''}
        ${over ? `<div data-overtime="${over}" class="mt-1 text-[0.5625rem] font-bold text-orange-800 bg-orange-100 border border-orange-300 rounded-full px-1.5 py-0.5 truncate" title="${OVERTIME_HINT} (${esc(fmtDuration(d.baselineMinutes))} prévues, ${esc(fmtDuration(d.workedMinutes))} comptées)"><i class="fa-solid fa-arrow-trend-up mr-1"></i>+${esc(fmtDuration(over))} sup</div>` : ''}
        ${alerts.length ? `<div data-alert class="mt-1 text-[0.5625rem] font-bold text-amber-800 bg-amber-100 border border-amber-300 rounded-full px-1.5 py-0.5 truncate" title="${esc(alerts.join(' · '))}"><i class="fa-solid fa-triangle-exclamation mr-1"></i>${alerts.length > 1 ? `${alerts.length} alertes` : 'Alerte'}</div>` : ''}
        ${cancelled.length ? cancelled.map((c) => `<button data-cancelled="${c.eventId}" data-date="${d.date}" class="mt-1 text-[0.5625rem] font-bold ${c.swapDate ? 'text-violet-700 bg-violet-50 border-violet-200 hover:bg-violet-100' : 'text-rose-700 bg-rose-50 border-rose-200 hover:bg-rose-100'} border rounded-full px-1.5 py-0.5" title="${c.swapDate ? `Échangé avec le ${esc(frLong(c.swapDate))}` : 'Créneau annulé ce jour-là : cliquer pour le rétablir'}">${c.swapDate ? `⇄ ${esc(frShort(c.swapDate))}` : `annulé ${esc(c.start)}`}</button>`).join('') : ''}
      </div>`;
    }
    html += `</div><div class="flex flex-1 relative min-h-[1536px]" data-body><div class="w-16 flex-none border-r border-slate-200 bg-slate-50 select-none">`;
    for (let s = 0; s < 48; s++) {
      const mins = s * 30;
      html += `<div style="height:${SLOT_PX}px" class="text-[0.625rem] text-slate-400 font-semibold text-right pr-2 relative ${mins % 60 === 0 ? 'grid-line-hour' : 'grid-line-half'}">${mins % 60 === 0 ? `<span class="-top-2 absolute right-2 bg-slate-50 px-1 rounded">${minutesToTime(mins)}</span>` : ''}</div>`;
    }
    html += `</div></div>`;
    this.container.innerHTML = html;

    const body = this.container.querySelector('[data-body]');
    for (const d of days) {
      const col = document.createElement('div');
      const leave = leaveOfDay(d);
      col.className = `flex-1 min-w-[96px] border-r border-slate-200 relative ${d.holiday ? 'bg-amber-50/40' : leave ? 'bg-emerald-50/50' : 'bg-white'}`;
      if (leave) col.dataset.leave = leave;
      col.dataset.date = d.date;
      for (let s = 0; s < 48; s++) {
        const mins = s * 30, slot = document.createElement('div');
        slot.style.height = `${SLOT_PX}px`;
        slot.className = `time-slot ${opts.editable ? 'cursor-pointer' : ''} ${mins % 60 === 0 ? 'grid-line-hour' : 'grid-line-half'}`;
        if (opts.editable) slot.addEventListener('click', () => this.onSlotClick(d.date, mins));
        col.appendChild(slot);
      }
      const visible = (d.items || []).filter((i) => i.status !== 'cancelled');
      for (const { item, lane, lanes } of layoutLanes(visible)) col.appendChild(this.card(item, d.date, lane, lanes));
      body.appendChild(col);
    }

    this.container.querySelectorAll('[data-cancelled]').forEach((b) => b.addEventListener('click', () => {
      const day = data.days.find((x) => x.date === b.dataset.date);
      const item = day?.items.find((i) => String(i.eventId) === b.dataset.cancelled && i.status === 'cancelled');
      if (item) this.onItemClick(item, b.dataset.date);
    }));
    this.container.scrollTop = keepScroll;
  }

  card(item, date, lane, lanes) {
    const { store, opts } = this;
    const startMin = timeToMinutes(item.start), dur = item.minutes ?? (timeToMinutes(item.end) - startMin);
    const card = document.createElement('div');
    const width = 100 / lanes;
    card.className = 'absolute rounded-xl p-2 shadow-md flex flex-col justify-between z-10 border border-black/10 select-none cursor-pointer overflow-hidden';
    card.style.cssText = `top:${startMin * PX_PER_MIN}px; height:${Math.max(dur * PX_PER_MIN, 16)}px; left:calc(${lane * width}% + 3px); width:calc(${width}% - 6px);`;
    card.dataset.item = item.eventId;
    if (opts.dim?.(item)) card.classList.add('tg-faded');

    // The employer's colour (one per co-employeur, the same for everybody); a dot in the place's colour.
    // « Privé » / « Indisponible »: grey with fine lines, times only.
    const mine = store.isPrivate(item.activityId) && !item.masked;          // my own Privé slot: full detail for me
    const bg = itemColor(store, item);
    const special = ['recup', 'conge', 'ferie', 'absence'].includes(item.status);
    const fg = special && item.status !== 'recup' ? '#0f172a' : getContrastTextColor(bg);
    card.style.backgroundColor = bg; card.style.color = fg;
    card.dataset.status = item.status;
    if (item.masked) card.dataset.masked = item.masked;
    if (item.swapDate) card.dataset.swap = item.swapDate;
    const st = statusStyle(item.status, getContrastTextColor(bg), item.masked || (mine ? 'private' : null));
    if (st) { card.style.backgroundImage = st.backgroundImage; card.style.border = st.border; }
    const loc = store.locationOf(item.locationId);
    const tag = special
      ? `<span class="bg-white/90 text-slate-900 rounded-full px-1.5 text-[0.5625rem] font-bold leading-[14px] flex-none truncate"><i class="fa-solid ${STATUS_ICON[item.status]} mr-0.5"></i>${esc(statusName(store, item))}</span>`
      : item.swapDate ? `<span class="bg-white/90 text-violet-800 rounded-full px-1.5 text-[0.5625rem] font-bold leading-[14px] flex-none" title="Échangé avec le ${esc(frLong(item.swapDate))}">⇄ échangé</span>`
      : item.masked ? '' : `<span class="text-[0.5625rem] opacity-75 uppercase flex-none">${esc(modeLabel(item.mode))}${item.replaces ? ' ↺' : ''}</span>`;
    const title = itemTitle(store, item);
    card.innerHTML = `<div class="flex flex-col justify-between h-full py-0.5 pointer-events-none">
      <div class="flex items-center justify-between font-bold text-xs gap-1"><span class="truncate">${item.masked === 'private' || mine ? '<i class="fa-solid fa-lock text-[0.5625rem] mr-1"></i>' : ''}${esc(title)}</span><span class="text-[0.625rem] opacity-80 flex-none">${esc(item.start)}</span></div>
      <div class="flex items-center justify-between text-[0.6875rem] opacity-90 font-medium gap-1"><span class="truncate">${loc ? `<span class="inline-block w-2 h-2 rounded-full mr-1 border border-white/70 align-middle" style="background:${esc(store.colorForLocation(item.locationId))}"></span>${esc(loc.name)}` : ''}</span>${tag}</div>
    </div>`;
    attachTooltip(card, () => `<div class="font-bold text-indigo-300">${esc(title)}</div>
      <div class="text-slate-200">${esc(item.start)} – ${esc(item.end)}${loc ? ` · ${esc(loc.name)}` : ''}</div>
      <div class="text-slate-400 text-[0.625rem] uppercase">${item.masked ? '' : `${esc(modeLabel(item.mode))} · `}${esc(frLong(date))}</div>
      ${item.masked === 'busy' ? '<div class="text-slate-400 text-[0.6875rem]">Détail non partagé avec vous.</div>' : ''}
      ${item.masked === 'private' ? '<div class="text-slate-400 text-[0.6875rem]">Créneau privé : seule la personne voit le détail.</div>' : ''}
      ${item.swapDate ? `<div class="text-violet-300 text-[0.6875rem]">⇄ Échangé avec le ${esc(frLong(item.swapDate))}</div>` : ''}
      ${item.status !== 'active' ? `<div class="text-amber-300 text-[0.6875rem]">${esc(statusName(store, item))} — ${esc(STATUS_HINT[item.status])}</div>` : ''}
      ${item.comment ? `<div class="italic text-slate-400">« ${esc(item.comment)} »</div>` : ''}`);

    // keyboard: Tab reaches the slot, Enter / Space opens it (same as a click)
    if (opts.editable || opts.clickable !== false) {
      card.tabIndex = 0; card.setAttribute('role', 'button');
      card.setAttribute('aria-label', `${itemTitle(store, item)}, ${frLong(date)}, ${item.start} à ${item.end}${item.status !== 'active' ? `, ${statusName(store, item)}` : ''}`);
      card.classList.add('focus:outline-none', 'focus-visible:ring-4', 'focus-visible:ring-indigo-400');
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); hideTooltips(); this.onItemClick(item, date); } });
    }
    if (opts.editable && !item.masked) {                       // masked slots (others' Privé) cannot be dragged
      card.addEventListener('pointerdown', (e) => this.startMove(e, item, date, card));
      for (const h of ['top', 'bottom']) {
        const handle = document.createElement('div');
        handle.className = `drag-handle-${h} absolute ${h}-0 left-0 right-0 h-3 hover:bg-white/30 flex items-center justify-center z-20`;
        handle.innerHTML = '<div class="w-6 h-1 bg-white/40 rounded-full pointer-events-none"></div>';
        handle.addEventListener('pointerdown', (e) => this.startResize(e, item, date, card, h));
        card.appendChild(handle);
      }
    } else if (opts.clickable !== false) {
      card.addEventListener('click', () => this.onItemClick(item, date));
    } else {
      card.style.cursor = 'default';
    }
    return card;
  }

  /* ---------- drag & resize (committed once, on release) ---------- */
  startResize(e, item, date, card, edge) {
    e.stopPropagation(); e.preventDefault();
    this.drag = { type: 'resize', edge, item, date, card, y0: e.clientY, s0: timeToMinutes(item.start), e0: timeToMinutes(item.end), s: timeToMinutes(item.start), e: timeToMinutes(item.end), moved: false };
    this.attach();
  }
  startMove(e, item, date, card) {
    hideTooltips();
    if (e.target.classList.contains('drag-handle-top') || e.target.classList.contains('drag-handle-bottom')) return;
    if (e.button !== undefined && e.button !== 0) return;
    const s = timeToMinutes(item.start), en = timeToMinutes(item.end);
    this.drag = { type: 'move', item, date, card, grab: e.clientY - card.getBoundingClientRect().top, x0: e.clientX, y0: e.clientY, s0: s, dur: en - s, s, newDate: date, moved: false, home: card.parentElement };
    this.attach();
  }
  attach() { document.addEventListener('pointermove', this._move); document.addEventListener('pointerup', this._up); }
  detach() { document.removeEventListener('pointermove', this._move); document.removeEventListener('pointerup', this._up); }

  onPointerMove(e) {
    const d = this.drag; if (!d) return;
    if (!d.moved && Math.abs(e.clientX - (d.x0 ?? e.clientX)) <= DRAG_THRESHOLD && Math.abs(e.clientY - d.y0) <= DRAG_THRESHOLD) return;
    d.moved = true;
    if (d.type === 'resize') {
      const delta = roundTo30((e.clientY - d.y0) / PX_PER_MIN);
      if (d.edge === 'top') d.s = Math.max(0, Math.min(d.e0 - 30, d.s0 + delta)); else d.e = Math.min(1440, Math.max(d.s0 + 30, d.e0 + delta));
      d.card.style.top = `${d.s * PX_PER_MIN}px`; d.card.style.height = `${(d.e - d.s) * PX_PER_MIN}px`;
    } else {
      d.card.classList.add('tg-card-dragging');
      const col = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-date]');
      if (col && col.dataset.date) {
        const y = e.clientY - col.getBoundingClientRect().top;
        d.s = Math.max(0, Math.min(1440 - d.dur, roundTo30((y - d.grab) / PX_PER_MIN)));
        if (col.dataset.date !== d.newDate) { d.newDate = col.dataset.date; col.appendChild(d.card); d.card.style.left = '3px'; d.card.style.width = 'calc(100% - 6px)'; }
        d.card.style.top = `${d.s * PX_PER_MIN}px`;
      }
    }
  }

  onPointerUp() {
    const d = this.drag; this.detach(); this.drag = null;
    if (!d) return;
    if (!d.moved) { this.onItemClick(d.item, d.date); return; }
    d.card.classList.remove('tg-card-dragging');
    if (d.type === 'resize') {
      if (d.s === d.s0 && d.e === d.e0) { this.render(this.data, this.opts); return; }
      this.onItemChange(d.item, d.date, d.date, minutesToTime(d.s), minutesToTime(d.e === 1440 ? 1440 : d.e));
    } else {
      if (d.s === d.s0 && d.newDate === d.date) { this.render(this.data, this.opts); return; }
      this.onItemChange(d.item, d.date, d.newDate, minutesToTime(d.s), minutesToTime(d.s + d.dur));
    }
  }
}

/** Side-by-side lanes for overlapping slots, so two simultaneous slots stay readable. */
export function layoutLanes(items) {
  const sorted = [...items].sort((a, b) => timeToMinutes(a.start) - timeToMinutes(b.start) || timeToMinutes(a.end) - timeToMinutes(b.end));
  const out = []; let cluster = [], clusterEnd = -1;
  const flush = () => {
    if (!cluster.length) return;
    const lanesEnd = [];
    for (const c of cluster) {
      let lane = lanesEnd.findIndex((end) => end <= timeToMinutes(c.item.start));
      if (lane === -1) { lane = lanesEnd.length; lanesEnd.push(0); }
      lanesEnd[lane] = timeToMinutes(c.item.end); c.lane = lane;
    }
    for (const c of cluster) { c.lanes = lanesEnd.length; out.push(c); }
    cluster = []; clusterEnd = -1;
  };
  for (const item of sorted) {
    if (cluster.length && timeToMinutes(item.start) >= clusterEnd) flush();
    cluster.push({ item, lane: 0, lanes: 1 }); clusterEnd = Math.max(clusterEnd, timeToMinutes(item.end));
  }
  flush();
  return out;
}
