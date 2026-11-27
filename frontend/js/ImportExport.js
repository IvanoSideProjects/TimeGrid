// Export of the timetable as CSV (Excel-FR friendly), ICS (Outlook / Apple / Google) or JSON.
// Import (ICS / CSV / JSON / Excel recap) is NOT part of Phase 3 — see README.

import { esc, frShort, isoToFr, DAY_NAMES, downloadText, addDays, STATUS_LABEL, statusName, itemTitle } from './util.js';
import { openModal, toast } from './Ui.js';

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;           // never let a comment become a spreadsheet formula
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const icsEsc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (date, hhmm) => {
  let d = date, t = hhmm;
  if (t === '24:00') { d = addDays(date, 1); t = '00:00'; }
  return `${d.replace(/-/g, '')}T${t.replace(':', '')}00`;
};

export function toCsv(blocks, store) {
  const lines = [['Salarié', 'Date', 'Jour', 'Début', 'Fin', 'Durée (min)', 'Activité', 'Lieu', 'Statut', 'Compté', 'Type', 'Commentaire'].join(';')];
  for (const b of blocks) for (const d of b.days) for (const it of d.items) {
    lines.push([b.name, isoToFr(d.date), DAY_NAMES[d.weekday], it.start, it.end, it.minutes, itemTitle(store, it), store.locationOf(it.locationId)?.name || '',
      statusName(store, it), it.counted ? 'oui' : 'non', it.mode, it.comment || ''].map(csvCell).join(';'));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

export function toIcs(blocks, store) {
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TimeGrid//FR', 'CALSCALE:GREGORIAN'];
  for (const b of blocks) for (const d of b.days) for (const it of d.items) {
    if (it.status === 'cancelled') continue;
    const summary = `${itemTitle(store, it)}${it.status !== 'active' ? ` (${statusName(store, it).toLowerCase()})` : ''}`;
    out.push('BEGIN:VEVENT', `UID:tg-${b.userId}-${it.eventId ?? 'x'}-${d.date}-${it.start.replace(':', '')}@timegrid`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${stamp(d.date, it.start)}`, `DTEND:${stamp(d.date, it.end)}`, `SUMMARY:${icsEsc(summary)}`);
    const loc = store.locationOf(it.locationId)?.name; if (loc) out.push(`LOCATION:${icsEsc(loc)}`);
    if (it.comment) out.push(`DESCRIPTION:${icsEsc(it.comment)}`);
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n') + '\r\n';
}

/** @param {{store, api, getRange:()=>({from,to}), getBlocks:()=>Promise<Array>}} o */
export function openExportModal({ store, getBlocksFor, rangeLabel }) {
  const canAll = store.state.employees.length > 1;
  const m = openModal({ width: 'max-w-md', html: `<div class="p-6 space-y-4">
    <h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-file-export text-indigo-600 mr-2"></i>Exporter le planning</h3>
    <p class="text-xs text-slate-500">Période affichée : <b>${esc(rangeLabel)}</b>. Fichiers lisibles par Outlook, Apple Calendar, Google Agenda ou Excel.</p>
    ${canAll ? `<label class="flex items-center space-x-2 text-xs font-medium text-slate-700"><input type="checkbox" id="xAll" class="rounded border-slate-300"><span>Inclure tous les salariés (sinon : planning affiché)</span></label>` : ''}
    <div class="grid grid-cols-3 gap-2">
      <button data-fmt="ics" class="bg-sky-50 border border-sky-200 p-3 rounded-xl text-sky-800 font-semibold text-xs flex flex-col items-center space-y-1"><i class="fa-solid fa-calendar-check text-lg"></i><span>ICS</span></button>
      <button data-fmt="csv" class="bg-emerald-50 border border-emerald-200 p-3 rounded-xl text-emerald-800 font-semibold text-xs flex flex-col items-center space-y-1"><i class="fa-solid fa-file-csv text-lg"></i><span>CSV (Excel)</span></button>
      <button data-fmt="json" class="bg-indigo-50 border border-indigo-200 p-3 rounded-xl text-indigo-800 font-semibold text-xs flex flex-col items-center space-y-1"><i class="fa-solid fa-file-code text-lg"></i><span>JSON</span></button></div>
    <div class="flex justify-end"><button data-no class="px-4 py-2 text-xs text-slate-600">Fermer</button></div></div>` });
  m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
  m.el.querySelectorAll('[data-fmt]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const blocks = await getBlocksFor(!!m.el.querySelector('#xAll')?.checked);
      const fmt = b.dataset.fmt, base = `timegrid_${blocks[0]?.days[0]?.date ?? 'export'}`;
      if (fmt === 'csv') downloadText(`${base}.csv`, toCsv(blocks, store), 'text/csv');
      else if (fmt === 'ics') downloadText(`${base}.ics`, toIcs(blocks, store), 'text/calendar');
      else downloadText(`${base}.json`, JSON.stringify(blocks, null, 2), 'application/json');
      m.close(); toast('Export prêt', 'success');
    } catch (e) { toast(e.message || 'Export impossible', 'error'); }
  }));
}
