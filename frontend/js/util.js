// Small pure helpers shared by every module. No DOM, no network.
// Dates are civil strings 'YYYY-MM-DD' and times are 'HH:MM' (end may be '24:00'), exactly like the API.
// They are never converted through the browser's time zone: the association's calendar is the server's.

export const DAY_NAMES = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
export const DAY_NAMES_LONG = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
export const MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const MONTH_ABBR = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- civil dates ---------- */
const toUtc = (s) => { const [y, m, d] = String(s).split('-').map(Number); return Date.UTC(y, (m || 1) - 1, d || 1); };
const fromUtc = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
export const addDays = (s, n) => fromUtc(toUtc(s) + n * 86400000);
/** 0 = Monday … 6 = Sunday */
export const weekdayOf = (s) => (new Date(toUtc(s)).getUTCDay() + 6) % 7;
export const mondayOf = (s) => addDays(s, -weekdayOf(s));
export const daysBetween = (a, b) => Math.round((toUtc(b) - toUtc(a)) / 86400000);
export const dayOfMonth = (s) => Number(s.slice(8, 10));
export const monthIndex = (s) => Number(s.slice(5, 7)) - 1;
export const yearOf = (s) => Number(s.slice(0, 4));
export const firstOfMonth = (s) => `${s.slice(0, 7)}-01`;
export function addMonths(s, n) {
  const y = yearOf(s), m = monthIndex(s) + n, ny = y + Math.floor(m / 12), nm = ((m % 12) + 12) % 12;
  return `${ny}-${String(nm + 1).padStart(2, '0')}-01`;
}
export function lastOfMonth(s) { return addDays(addMonths(s, 1), -1); }
export function isoWeekOf(s) {
  const t = new Date(toUtc(s));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y = t.getUTCFullYear();
  return { isoYear: y, isoWeek: Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7) };
}
export const frShort = (s) => `${dayOfMonth(s)} ${MONTH_ABBR[monthIndex(s)]}`;
export const frLong = (s) => `${DAY_NAMES_LONG[weekdayOf(s)].toLowerCase()} ${dayOfMonth(s)} ${MONTH_NAMES[monthIndex(s)]} ${yearOf(s)}`;
export const frMonthYear = (s) => `${MONTH_NAMES[monthIndex(s)]} ${yearOf(s)}`;
/** '2026-11-09' -> '09/11/2026' (the French way of writing a date in a field). */
export const isoToFr = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');
/**
 * What a person typed in a date field -> 'YYYY-MM-DD', or null when it is not a real date.
 * Accepts 09/11/2026, 9/11/26, 9-11-2026, 09112026, and the ISO form 2026-11-09.
 */
export function frToIso(text) {
  const t = String(text ?? '').trim();
  let d, m, y;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(t)) [y, m, d] = t.split('-').map(Number);
  else if (/^\d{8}$/.test(t)) [d, m, y] = [t.slice(0, 2), t.slice(2, 4), t.slice(4)].map(Number);
  else {
    const parts = t.split(/[^\d]+/).filter(Boolean);
    if (parts.length !== 3) return null;
    [d, m, y] = parts.map(Number);
    if (parts[2].length <= 2) y += 2000;
  }
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return fromUtc(toUtc(iso)) === iso ? iso : null;    // rejects 31/02 and the like
}

/* ---------- times & durations ---------- */
export const timeToMinutes = (t) => { if (!t) return 0; const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
export const minutesToTime = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
export const roundTo30 = (mins) => Math.round(mins / 30) * 30;
/* B1: durations as "7h30" (default) or "7,50 h"; the choice is made in the « Affichage » dialog (js/Display.js). */
let hourFormat = 'hm';
export const setHourFormat = (f) => { hourFormat = f === 'decimal' ? 'decimal' : 'hm'; };
/** 450 -> "7h30", 480 -> "8h", 0 -> "0h"  (decimal: 450 -> "7,50 h") */
export function fmtDuration(mins) {
  const a = Math.abs(Math.round(mins)), h = Math.floor(a / 60), m = a % 60;
  if (hourFormat === 'decimal') return `${(a / 60).toFixed(2).replace('.', ',')} h`;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}
/** B3: minutes counted beyond the model on a PAST day (0 otherwise, or when the viewer may not see the hours). */
export const overtimeOf = (d, today) => (d.date < today && d.baselineMinutes != null && d.workedMinutes > d.baselineMinutes ? d.workedMinutes - d.baselineMinutes : 0);
export const OVERTIME_HINT = 'Heures sup : plus d\'heures comptées que prévu par le modèle ce jour-là';
export const fmtSigned = (mins) => (mins > 0 ? '+' : mins < 0 ? '−' : '') + fmtDuration(mins);

/* ---------- colours ---------- */
export function getContrastTextColor(hex) {
  if (!hex || hex.charAt(0) !== '#' || hex.length < 7) return '#ffffff';
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  return ((r * 299 + g * 587 + b * 114) / 1000) >= 128 ? '#0f172a' : '#ffffff';
}
/** Diagonal hatch + dashed border for "Récup" slots (displayed, hours not counted). */
export function getRecupStyle(textColor) {
  const light = textColor === '#ffffff', stripe = light ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.5)';
  return {
    backgroundImage: `repeating-linear-gradient(135deg, ${stripe} 0, ${stripe} 6px, transparent 6px, transparent 12px)`,
    border: `2px dashed ${light ? 'rgba(255,255,255,0.85)' : 'rgba(15,23,42,0.6)'}`,
  };
}

/** Vue Globale scale (identical to online_viewer_net__13__v2): 00-08h = 5 %, 08-16h = 90 %, 16-24h = 5 %. */
export function timeToPercent(mins) {
  const c = Math.max(0, Math.min(1440, mins));
  if (c <= 480) return (c / 480) * 5;
  if (c <= 960) return 5 + ((c - 480) / 480) * 90;
  return 95 + ((c - 960) / 480) * 5;
}

/** Congé and férié: washed-out colour + dotted border (the person is not working, the hours are counted). */
export function getLeaveStyle() {
  return {
    backgroundImage: 'linear-gradient(rgba(255,255,255,0.55), rgba(255,255,255,0.55))',
    border: '2px dotted rgba(15,23,42,0.45)',
  };
}

/** « Privé » and « Indisponible »: neutral grey, fine diagonal lines (times only, nothing else is known). */
export function getMaskedStyle() {
  return {
    backgroundImage: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.35) 0, rgba(255,255,255,0.35) 3px, transparent 3px, transparent 8px)',
    border: '1px solid rgba(15,23,42,0.25)',
  };
}

/** Style of a slot by status: recup = hatched (not counted), conge / ferie / absence = washed out, masked = grey lines. */
export function statusStyle(status, textColor, masked = null) {
  if (masked) return getMaskedStyle();
  if (status === 'recup') return getRecupStyle(textColor);
  if (status === 'conge' || status === 'ferie' || status === 'absence') return getLeaveStyle();
  return null;
}

/**
 * Is the person on leave that day? 'full' when every slot of the day is a congé, 'partial' when only some are,
 * null otherwise. Used to highlight the whole day, the way a jour férié is.
 */
export function leaveOfDay(day) {
  const items = (day?.items || []).filter((i) => i.status !== 'cancelled' && !i.masked);
  const n = items.filter((i) => i.status === 'conge').length;
  return !n ? null : n === items.length ? 'full' : 'partial';
}
export const LEAVE_BADGE = { full: 'Congé', partial: 'Congé partiel' };

/** Same idea for absences: { label, color, full } or null. The label is the type (or « Absent » when hidden). */
export function absenceOfDay(store, day) {
  const items = (day?.items || []).filter((i) => i.status !== 'cancelled' && !i.masked);
  const abs = items.filter((i) => i.status === 'absence');
  if (!abs.length) return null;
  const names = [...new Set(abs.map((i) => statusName(store, i)))];
  const t = !abs[0].absenceHidden && abs[0].absenceTypeId ? store.absenceType(abs[0].absenceTypeId) : null;
  return { label: names.length === 1 ? names[0] : 'Absences', color: names.length === 1 && t ? t.color : '#64748b', full: abs.length === items.length };
}

export const STATUS_LABEL = { active: 'Travail', recup: 'Récup', conge: 'Congé', ferie: 'Férié', cancelled: 'Annulé', absence: 'Absence' };
export const STATUS_HINT = {
  active: 'Heures travaillées.',
  recup: 'Affiché, heures non comptées (récupération).',
  conge: 'Pas de travail ce jour-là, heures comptées (congé).',
  ferie: 'Jour férié : pas de travail, heures comptées.',
  cancelled: 'Annulé : heures non comptées.',
  absence: 'Absence : pas de travail ; heures comptées ou non selon le type (réglé par l\'administrateur).',
};
export const MASKED_COLOR = '#94a3b8';
export const STATUS_ICON = { recup: 'fa-rotate-left', conge: 'fa-umbrella-beach', ferie: 'fa-flag', absence: 'fa-user-slash' };

/** The short label of a non-worked status, absences named by their type (or « Absent » when the type is hidden). */
export function statusName(store, it) {
  if (it.status === 'absence') return it.absenceHidden || !it.absenceTypeId ? 'Absent' : (store.absenceType(it.absenceTypeId)?.name || 'Absence');
  return STATUS_LABEL[it.status] || it.status;
}

/** What a slot is called on screen: its employer, « Privé », or « Indisponible » (masked by the viewer's level). */
export function itemTitle(store, it) {
  if (it.masked === 'busy') return 'Indisponible';
  if (it.masked === 'private' || store.isPrivate(it.activityId)) return 'Privé';
  return store.activityName(it.activityId);
}
export function itemColor(store, it, byPlace = false) {
  if (it.masked) return MASKED_COLOR;
  return byPlace ? store.colorForLocation(it.locationId) : store.colorForActivity(it.activityId);
}

/* ---------- A8: planning alerts (warnings only; thresholds set by the administrator) ---------- */
/**
 * @param days   /api/schedule days of ONE person (a week), in date order
 * @param rules  meta.rules.alerts { overlap, restHours, maxDayHours, maxWeekHours, lateAfter } (null = off)
 * @returns { byDate: Map<date, string[]>, week: string[] }   French sentences
 */
export function planningAlerts(days, rules) {
  const byDate = new Map(), week = [];
  if (!rules) return { byDate, week };
  const add = (d, msg) => { if (!byDate.has(d)) byDate.set(d, []); byDate.get(d).push(msg); };
  const worked = (d) => d.items.filter((i) => !i.masked && i.status === 'active' && i.counted);
  const h = (n) => String(n).replace('.', ',');
  let weekMin = 0, prevEnd = null;
  for (const d of days) {
    const live = d.items.filter((i) => i.status !== 'cancelled' && !i.masked).sort((a, b) => (a.start < b.start ? -1 : 1));
    if (rules.overlap) {
      for (let i = 1; i < live.length; i++) {
        if (timeToMinutes(live[i].start) < timeToMinutes(live[i - 1].end)) { add(d.date, `Chevauchement ${live[i - 1].start}–${live[i - 1].end} et ${live[i].start}–${live[i].end}`); break; }
      }
    }
    const w = worked(d);
    const total = w.reduce((t, i) => t + i.minutes, 0);
    weekMin += total;
    if (rules.maxDayHours != null && total > rules.maxDayHours * 60) add(d.date, `${fmtDuration(total)} dans la journée (plus de ${h(rules.maxDayHours)} h)`);
    if (rules.lateAfter && w.some((i) => i.end > rules.lateAfter)) add(d.date, `Travail après ${rules.lateAfter}`);
    if (w.length) {
      const first = Math.min(...w.map((i) => timeToMinutes(i.start))), last = Math.max(...w.map((i) => timeToMinutes(i.end)));
      if (rules.restHours != null && prevEnd && prevEnd.date === addDays(d.date, -1)) {
        const rest = 1440 - prevEnd.min + first;
        if (rest < rules.restHours * 60) add(d.date, `Repos de ${fmtDuration(rest)} depuis la veille (moins de ${h(rules.restHours)} h)`);
      }
      prevEnd = { date: d.date, min: last };
    } else prevEnd = null;
  }
  if (rules.maxWeekHours != null && weekMin > rules.maxWeekHours * 60) week.push(`${fmtDuration(weekMin)} sur la semaine (plus de ${h(rules.maxWeekHours)} h)`);
  return { byDate, week };
}

export const modeLabel = (mode) => ({ weekly: 'hebdo', biweekly_odd: 'bi-impaire', biweekly_even: 'bi-paire', ponctual: 'ponctuel' }[mode] || mode);
export const parityLabel = (p) => (p === 'odd' ? 'impaire' : 'paire');
export const roleLabel = (r) => ({ admin: 'Administrateur', user: 'Utilisateur', coemployeur: 'Co-employeur' }[r] || r);

export function downloadText(filename, text, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const parityLabelFr = (p) => (p === 'odd' ? 'impaire' : 'paire');
