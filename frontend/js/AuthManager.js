// Sign-in, sign-out, forced password change. The session itself lives in an HttpOnly cookie that JavaScript
// cannot read: this module only asks the server who we are (GET /api/auth/me) and shows the right screen.

import { ApiError, NetworkError } from './ApiClient.js';
import { esc } from './util.js';

const inputCls = 'w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2.5 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400';

export class AuthManager {
  constructor({ api, root, onSignedIn, onSignedOut }) {
    this.api = api; this.root = root; this.onSignedIn = onSignedIn; this.onSignedOut = onSignedOut;
    this.user = null;
  }

  /** @returns {'user'|'anonymous'|'unreachable'} */
  async restore() {
    try {
      const { user } = await this.api.get('/auth/me');
      return this.accept(user) ? 'user' : 'anonymous';
    } catch (e) {
      if (e instanceof NetworkError) return 'unreachable';
      if (e instanceof ApiError && e.status === 401) return 'anonymous';
      throw e;
    }
  }

  accept(user) {
    this.user = user;
    if (user.mustChangePassword) { this.showPasswordForm({ forced: true }); return false; }
    this.hide();
    this.onSignedIn(user);
    return true;
  }

  hide() { this.root.classList.add('hidden'); this.root.innerHTML = ''; }

  card(inner) {
    this.root.classList.remove('hidden');
    this.root.innerHTML = `
      <div class="min-h-full flex items-center justify-center p-6 bg-slate-100">
        <div class="w-full max-w-sm bg-white rounded-2xl shadow-xl border border-slate-200 p-7 space-y-5">
          <div class="flex items-center space-x-3">
            <div class="bg-indigo-600 text-white p-2.5 rounded-xl shadow-lg shadow-indigo-500/30"><i class="fa-solid fa-calendar-days text-lg"></i></div>
            <div><h1 class="font-bold text-slate-900 text-lg leading-tight">TimeGrid</h1><span class="text-[0.6875rem] text-slate-400 font-medium">Gestionnaire d'Emploi du Temps</span></div>
          </div>
          ${inner}
        </div>
      </div>`;
  }

  showLogin(message = '') {
    this.user = null;
    this.card(`
      <form id="loginForm" class="space-y-4" autocomplete="on">
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="loginName">Identifiant</label>
          <input id="loginName" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required class="${inputCls}"></div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="loginPass">Mot de passe</label>
          <input id="loginPass" name="password" type="password" autocomplete="current-password" required class="${inputCls}"></div>
        <div id="loginError" class="${message ? '' : 'hidden'} text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert">${esc(message)}</div>
        <button id="loginSubmit" class="w-full bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-semibold text-sm py-2.5 rounded-xl shadow-md">Se connecter</button>
      </form>`);
    const form = this.root.querySelector('#loginForm');
    this.root.querySelector('#loginName').focus();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = this.root.querySelector('#loginSubmit'), err = this.root.querySelector('#loginError');
      btn.disabled = true; err.classList.add('hidden');
      try {
        const { user } = await this.api.post('/auth/login', { login: form.username.value.trim(), password: form.password.value });
        this.accept(user);
      } catch (ex) {
        err.textContent = ex instanceof NetworkError ? 'Le serveur est injoignable pour le moment. Réessayez dans un instant.' : ex.message;
        err.classList.remove('hidden'); btn.disabled = false; form.password.select();
      }
    });
  }

  /** forced = first login with a temporary password (cannot be skipped). */
  showPasswordForm({ forced = false, container = null, onDone = null } = {}) {
    const html = `
      <form id="pwForm" class="space-y-4" autocomplete="off">
        ${forced ? `<p class="text-xs text-slate-600 leading-relaxed">Votre mot de passe est temporaire. Choisissez-en un nouveau (10 caractères minimum) pour continuer.</p>` : ''}
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="pwCurrent">Mot de passe actuel</label>
          <input id="pwCurrent" type="password" autocomplete="current-password" required class="${inputCls}"></div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="pwNext">Nouveau mot de passe</label>
          <input id="pwNext" type="password" autocomplete="new-password" minlength="10" required class="${inputCls}"></div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="pwNext2">Confirmer le nouveau mot de passe</label>
          <input id="pwNext2" type="password" autocomplete="new-password" minlength="10" required class="${inputCls}"></div>
        <div id="pwError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
        <div class="flex items-center gap-2">
          ${forced ? `<button type="button" id="pwLogout" class="px-4 py-2.5 text-xs font-medium text-slate-600">Se déconnecter</button>` : `<button type="button" id="pwCancel" class="px-4 py-2.5 text-xs font-medium text-slate-600">Annuler</button>`}
          <button id="pwSubmit" class="flex-1 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-semibold text-sm py-2.5 rounded-xl shadow-md">Enregistrer</button>
        </div>
      </form>`;
    if (forced) this.card(`<h2 class="font-bold text-slate-800 text-base">Changer le mot de passe</h2>${html}`);
    else container.innerHTML = html;
    const scope = forced ? this.root : container;
    const form = scope.querySelector('#pwForm'), err = scope.querySelector('#pwError');
    scope.querySelector('#pwLogout')?.addEventListener('click', () => this.logout());
    scope.querySelector('#pwCancel')?.addEventListener('click', () => onDone?.(false));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); err.classList.add('hidden');
      const cur = scope.querySelector('#pwCurrent').value, n1 = scope.querySelector('#pwNext').value, n2 = scope.querySelector('#pwNext2').value;
      if (n1 !== n2) { err.textContent = 'Les deux nouveaux mots de passe ne sont pas identiques.'; err.classList.remove('hidden'); return; }
      const btn = scope.querySelector('#pwSubmit'); btn.disabled = true;
      try {
        await this.api.post('/auth/password', { current: cur, next: n1 });
        if (forced) { const { user } = await this.api.get('/auth/me'); this.accept(user); }
        else onDone?.(true);
      } catch (ex) {
        err.textContent = ex instanceof NetworkError ? 'Le serveur est injoignable : le mot de passe n\'a pas été changé.' : ex.message;
        err.classList.remove('hidden'); btn.disabled = false;
      }
    });
    scope.querySelector('#pwCurrent').focus();
  }

  async logout() {
    try { await this.api.post('/auth/logout', {}); } catch { /* the cookie is dropped client-side by the server's answer; nothing else to do */ }
    this.user = null;
    this.onSignedOut();
    this.showLogin();
  }
}
