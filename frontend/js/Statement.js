// B6 — « Relevé mensuel » : a printable A4 sheet of one month, ready to sign. The browser's own print dialog saves
// it as a PDF (« Imprimer » → « Enregistrer au format PDF »): nothing is generated on the server.
//   employee / administrator : one person, all co-employeurs or a single one (the sheet to hand to that co-employeur)
//   co-employeur account     : one sheet per employee who works for it, its own hours only
// The sheet uses its own fixed colours (css/app.css, .tg-sheet): always black on white, on screen and on paper.

import { esc, addMonths, firstOfMonth, lastOfMonth, frMonthYear, isoToFr, fmtDuration, fmtSigned, DAY_NAMES, statusName } from './util.js';

const H = ['Modèle', 'Compté', 'dont congés', 'dont fériés', 'dont absences', 'Récup (non comptée)', 'Écart'];
const cells = (r) => [r.baselineMinutes, r.workedMinutes, r.congeMinutes, r.ferieMinutes, r.absenceMinutes, r.recupMinutes].map((m) => `<td class="num">${m ? fmtDuration(m) : '—'}</td>`).join('')
  + `<td class="num"><b>${r.deltaMinutes ? fmtSigned(r.deltaMinutes) : '0'}</b></td>`;

export class Statement {
  constructor({ root, store, onNav, onFilter }) { Object.assign(this, { root, store, onNav, onFilter }); }

  async load({ date, userId, filterId }) {
    const { store } = this;
    const from = firstOfMonth(date), to = lastOfMonth(from);
    let sheets = [], filterRows = [];
    if (store.isCoemployeur) {
      const { data: recap } = await store.recap({ from, to });
      const act = recap.activity;
      for (const row of recap.rows) {
        if (!['baselineMinutes', 'workedMinutes', 'recupMinutes'].some((k) => row[k])) continue;
        const { data: sched } = await store.schedule({ userId: row.userId, from, to });
        sheets.push({ person: row.name, scope: act.name, rows: [{ ...row, name: act.name }], totals: null, items: this.items(sched, act.id), signer: act.name });
      }
    } else {
      const who = store.isAdmin ? userId : undefined;
      const [{ data: recap }, { data: sched }] = await Promise.all([store.recap({ from, to, userId: who }), store.schedule({ userId, from, to })]);
      filterRows = recap.rows;
      const one = recap.rows.find((r) => r.activityId === filterId) || null;
      const rows = one ? [one] : recap.rows.filter((r) => ['baselineMinutes', 'workedMinutes', 'recupMinutes'].some((k) => r[k]));
      sheets.push({ person: recap.user.name, scope: one ? one.name : 'tous les co-employeurs', rows, totals: one || rows.length < 2 ? null : recap.totals,
        items: this.items(sched, one?.activityId ?? null), signer: one ? one.name : 'Le co-employeur' });
    }
    this.render({ from, sheets, filterRows, filterId });
  }

  /** The lines of the detail table: what happened day by day (never cancelled, masked or « Privé » slots). */
  items(sched, activityId) {
    const { store } = this, out = [];
    for (const d of sched.days) {
      for (const it of d.items) {
        if (it.status === 'cancelled' || it.masked || store.isPrivate(it.activityId)) continue;
        if (activityId != null && it.activityId !== activityId) continue;
        out.push({ d, it });
      }
    }
    return out;
  }

  render({ from, sheets, filterRows, filterId }) {
    const { store } = this;
    const month = frMonthYear(from);
    const controls = `<div class="tg-noprint flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-2">
        <button data-nav="-1" aria-label="Mois précédent" class="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"><i class="fa-solid fa-chevron-left text-xs"></i></button>
        <button data-nav="0" class="px-3 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold">Ce mois</button>
        <button data-nav="1" aria-label="Mois suivant" class="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50"><i class="fa-solid fa-chevron-right text-xs"></i></button>
        <div id="stLabel" class="text-sm font-bold text-slate-800 ml-1 capitalize">${esc(month)}</div></div>
      <div class="flex flex-wrap items-center gap-2">
        ${filterRows.length > 1 ? `<label class="flex items-center gap-1.5 text-xs font-semibold text-slate-500">Co-employeur
          <select id="stFilter" class="bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-800"><option value="">Tous</option>${filterRows.map((r) => `<option value="${r.activityId}" ${r.activityId === filterId ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></label>` : ''}
        <button id="stPrint" class="px-4 h-8 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700"><i class="fa-solid fa-print mr-1.5"></i>Imprimer ou enregistrer en PDF</button>
      </div></div>
      <p class="tg-noprint text-[0.6875rem] text-slate-500">Dans la fenêtre d'impression, choisissez l'imprimante « Enregistrer au format PDF » pour obtenir un fichier.</p>`;

    const sheet = (s) => `<article class="tg-sheet" data-sheet>
      <header><div><div class="brand">TimeGrid</div><h3>Relevé mensuel d'heures</h3></div>
        <div class="meta"><div><b>${esc(month)}</b></div><div>Édité le ${esc(isoToFr(store.today))}</div></div></header>
      <p class="who"><b>Salarié·e :</b> ${esc(s.person)} &nbsp;·&nbsp; <b>Pour :</b> ${esc(s.scope)}</p>
      <table data-sheet-summary><thead><tr><th>Co-employeur</th>${H.map((h) => `<th class="num">${h}</th>`).join('')}</tr></thead>
        <tbody>${s.rows.map((r) => `<tr><td><b>${esc(r.name)}</b></td>${cells(r)}</tr>`).join('') || `<tr><td colspan="8" class="empty">Aucune heure sur ce mois.</td></tr>`}
        ${s.totals ? `<tr class="total"><td>Total</td>${cells(s.totals)}</tr>` : ''}</tbody></table>
      <h4>Détail des créneaux</h4>
      <table data-sheet-detail><thead><tr><th>Date</th><th>Horaires</th><th class="num">Durée</th><th>Co-employeur</th><th>Lieu</th><th>Nature</th><th>Compté</th></tr></thead>
        <tbody>${s.items.map(({ d, it }) => `<tr><td>${DAY_NAMES[d.weekday]} ${esc(isoToFr(d.date))}</td><td>${esc(it.start)} – ${esc(it.end)}</td><td class="num">${fmtDuration(it.minutes)}</td>
          <td>${esc(store.activityName(it.activityId))}</td><td>${esc(store.locationOf(it.locationId)?.name || '')}</td><td>${esc(statusName(store, it))}${it.swapDate ? ' (échangé)' : ''}</td><td>${it.counted ? 'oui' : 'non'}</td></tr>`).join('')
          || '<tr><td colspan="7" class="empty">Aucun créneau sur ce mois.</td></tr>'}</tbody></table>
      <p class="legend">Compté = travail, congés, jours fériés et absences comptées. La récupération est affichée mais non comptée. Écart = compté − modèle.</p>
      <footer><div><div class="line"></div>Le ou la salarié·e — date et signature</div><div><div class="line"></div>${esc(s.signer)} — date et signature</div></footer>
    </article>`;

    this.root.innerHTML = controls + `<div id="statementDoc">${sheets.map(sheet).join('') || '<div class="tg-noprint bg-white rounded-2xl border border-slate-200 p-10 text-center text-slate-400 text-sm">Aucune heure à relever pour ce mois.</div>'}</div>`;
    this.root.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => this.onNav(Number(b.dataset.nav))));
    this.root.querySelector('#stFilter')?.addEventListener('change', (e) => this.onFilter(e.target.value ? Number(e.target.value) : null));
    this.root.querySelector('#stPrint').addEventListener('click', () => window.print());
  }
}
export const statementMonthStep = (date, dir, today) => (dir === 0 ? today : addMonths(date, dir));
