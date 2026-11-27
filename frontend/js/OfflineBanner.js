// "Local Fallback Mode": when the API cannot be reached the app keeps everything it has on screen (and in the
// open forms), shows this banner, becomes read-only, and quietly retries until the server answers again.

import { esc } from './util.js';

export class OfflineBanner {
  constructor({ el, api, onRecovered, retryEveryMs = 15000 }) {
    this.el = el; this.api = api; this.onRecovered = onRecovered; this.retryEveryMs = retryEveryMs;
    this.offline = false; this.timer = null; this.since = null; this.checking = false;
    this.el.addEventListener('click', (e) => { if (e.target.closest('[data-retry]')) this.check(true); });
  }

  /** Called by the API layer whenever a request could not reach the server. */
  enter(reason = '') {
    if (this.offline) return;
    this.offline = true; this.since = new Date();
    this.render(reason);
    this.timer = setInterval(() => this.check(false), this.retryEveryMs);
    document.body.classList.add('tg-offline');
  }

  async check(manual) {
    if (this.checking) return;
    this.checking = true;
    if (manual) this.render('', true);
    try {
      await this.api.health();
      this.leave();
    } catch { if (manual) this.render('Toujours injoignable.'); }
    finally { this.checking = false; }
  }

  leave() {
    if (!this.offline) return;
    this.offline = false; clearInterval(this.timer); this.timer = null;
    this.el.classList.add('hidden'); this.el.innerHTML = '';
    document.body.classList.remove('tg-offline');
    try { this.onRecovered?.(); } catch (e) { console.error(e); }
  }

  render(note = '', busy = false) {
    const hhmm = this.since ? this.since.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
    this.el.classList.remove('hidden');
    this.el.innerHTML = `
      <div class="flex items-center gap-3 px-5 py-2.5 bg-amber-100 border-b border-amber-300 text-amber-900 text-xs" role="alert">
        <i class="fa-solid fa-plug-circle-exclamation text-amber-600 text-base flex-none"></i>
        <div class="flex-1 leading-snug">
          <b>Mode local de secours</b> — le serveur est injoignable depuis ${esc(hhmm)}.
          Les données affichées sont celles du dernier chargement et sont en <b>lecture seule</b> ; rien de ce que vous avez saisi n'est perdu
          (les formulaires ouverts restent intacts). La connexion est retentée automatiquement.
          ${note ? `<span class="font-semibold"> ${esc(note)}</span>` : ''}
        </div>
        <button data-retry class="flex-none bg-amber-600 hover:bg-amber-700 text-white font-semibold px-3 py-1.5 rounded-lg" ${busy ? 'disabled' : ''}>
          ${busy ? 'Test en cours…' : 'Réessayer maintenant'}</button>
      </div>`;
  }
}
