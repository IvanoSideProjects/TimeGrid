// Journal of changes with one-click undo. The server decides what may be undone; this panel explains refusals.

import { ApiError, NetworkError } from './ApiClient.js';
import { esc } from './util.js';
import { confirmDialog, toast } from './Ui.js';
import { withPastConfirm } from './EventActions.js';

const ACTION_ICON = { create: 'fa-plus', update: 'fa-pen', delete: 'fa-trash-can', revert: 'fa-rotate-left' };

export class HistoryPanel {
  constructor({ root, store, api, onChanged }) { Object.assign(this, { root, store, api, onChanged }); this.entries = []; this.userFilter = ''; this.more = false; }

  fmtAt(iso) {
    try { return new Date(iso).toLocaleString('fr-FR', { timeZone: this.store.state.meta?.timeZone || 'Europe/Paris', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
    catch { return iso; }
  }

  async load({ append = false } = {}) {
    const before = append ? this.entries[this.entries.length - 1]?.id : undefined;
    const { data, stale } = await this.store.history({ userId: this.userFilter || undefined, before });
    this.entries = append ? [...this.entries, ...data.entries] : data.entries;
    this.more = data.entries.length >= 50;
    this.render(stale);
  }

  render(stale = false) {
    const isAdmin = this.store.isAdmin;
    const filter = isAdmin ? `<select id="hFilter" class="bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-semibold"><option value="">Tous les salariés</option>${this.store.state.employees.map((e) => `<option value="${e.id}" ${String(e.id) === String(this.userFilter) ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select>` : '';
    this.root.innerHTML = `
      <div class="flex items-center justify-between gap-3"><div><h3 class="font-bold text-slate-900 text-base">Historique des modifications</h3>
        <p class="text-xs text-slate-500">Chaque modification est enregistrée. Une erreur ? Annulez-la ici : l'annulation est refusée si des modifications plus récentes touchent les mêmes créneaux (annulez-les d'abord).</p></div>${filter}</div>
      ${stale ? '<div class="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-2.5">Dernière version connue (serveur injoignable).</div>' : ''}
      <div class="bg-white rounded-2xl border border-slate-200 shadow-2xs divide-y divide-slate-100">
        ${this.entries.length ? this.entries.map((e) => this.row(e)).join('') : '<div class="p-10 text-center text-slate-400 text-sm">Aucune modification enregistrée.</div>'}
      </div>
      ${this.more ? '<div class="text-center"><button id="hMore" class="px-4 py-2 text-xs font-semibold border border-slate-200 bg-white rounded-xl hover:bg-slate-50">Charger plus</button></div>' : ''}`;
    this.root.querySelector('#hFilter')?.addEventListener('change', (e) => { this.userFilter = e.target.value; this.load().catch(() => {}); });
    this.root.querySelector('#hMore')?.addEventListener('click', () => this.load({ append: true }).catch(() => {}));
    this.root.querySelectorAll('[data-revert]').forEach((b) => b.addEventListener('click', () => this.revert(Number(b.dataset.revert))));
    this.root.querySelectorAll('[data-detail]').forEach((b) => b.addEventListener('click', () => this.detail(Number(b.dataset.detail), b)));
  }

  row(e) {
    const reverted = e.revertedBy != null;
    const icon = ACTION_ICON[String(e.action).split('.').pop()] || 'fa-clock-rotate-left';
    return `<div class="p-4 flex items-start justify-between gap-3" data-entry="${e.id}">
      <div class="flex items-start gap-3 min-w-0"><div class="w-8 h-8 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center flex-none"><i class="fa-solid ${icon} text-xs"></i></div>
        <div class="min-w-0"><div class="text-sm font-semibold text-slate-800 ${reverted ? 'line-through text-slate-400' : ''}">${esc(e.summary)}</div>
          <div class="text-[0.6875rem] text-slate-500 mt-0.5">${esc(this.fmtAt(e.at))} · ${esc(e.actor?.name || '')}${reverted ? ' · <span class="text-emerald-700 font-semibold">annulée</span>' : ''}${e.reverts ? ' · <span class="text-sky-700 font-semibold">annulation</span>' : ''}</div>
          <div data-detail-box="${e.id}" class="hidden mt-2 text-[0.6875rem] bg-slate-50 border border-slate-200 rounded-lg p-2 font-mono text-slate-600 whitespace-pre-wrap break-words"></div></div></div>
      <div class="flex items-center gap-1.5 flex-none">
        <button data-detail="${e.id}" class="text-[0.6875rem] text-slate-500 hover:text-slate-800 px-2 py-1 rounded-lg hover:bg-slate-100">Détails</button>
        ${e.canRevert && !reverted ? `<button data-revert="${e.id}" data-write class="text-[0.6875rem] font-semibold text-indigo-700 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg"><i class="fa-solid fa-rotate-left mr-1"></i>Annuler</button>` : ''}
      </div></div>`;
  }

  async detail(id, btn) {
    const box = this.root.querySelector(`[data-detail-box="${id}"]`);
    if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
    try {
      const d = await this.api.get(`/history/${id}`);
      const rows = (d.changes || []).map((c) => `${c.op.toUpperCase()} ${c.table} #${JSON.stringify(c.pk)}\n  avant : ${c.before ? JSON.stringify(c.before) : '—'}\n  après : ${c.after ? JSON.stringify(c.after) : '—'}`);
      box.textContent = rows.join('\n') || 'Aucun détail.';
      box.classList.remove('hidden');
    } catch (e) { toast(e.message, 'error'); }
  }

  async revert(id) {
    const entry = this.entries.find((e) => e.id === id);
    if (!(await confirmDialog({ title: 'Annuler cette modification ?', message: `${entry?.summary || ''}\n\nLe planning revient à son état d'avant. Cette annulation est elle-même enregistrée dans l'historique.`, confirmLabel: 'Annuler la modification' }))) return;
    try {
      // an undo that changes past recurring hours: the server names the days and asks once more (PAST_CONFIRM)
      const done = await withPastConfirm((extra) => this.api.post(`/history/${id}/revert`, extra));
      if (done === null) return;
      toast('Modification annulée', 'success');
      await this.onChanged();
      await this.load();
    } catch (e) {
      if (e instanceof NetworkError) return toast('Serveur injoignable : rien n\'a été annulé.', 'error');
      if (e instanceof ApiError && e.code === 'REVERT_CONFLICT') {
        const ids = [...(e.details?.newerEntries || [])].map((n) => (typeof n === 'object' ? n.id : n)).sort((a, b) => b - a);
        const newer = ids.map((nid) => `• ${this.entries.find((x) => x.id === nid)?.summary || `modification n°${nid}`}`).join('\n');
        await confirmDialog({ title: 'Annulation impossible pour le moment', message: `Des modifications plus récentes touchent les mêmes créneaux. Annulez-les d'abord (de la plus récente à la plus ancienne) :\n\n${newer}`, confirmLabel: 'Compris' });
        return;
      }
      toast(e.message, 'error');
    }
  }
}
