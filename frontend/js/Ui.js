// Tiny shared UI helpers: toasts, confirm dialog, generic modal shell, French date field. No framework.
import { esc, isoToFr, frToIso, addDays } from './util.js';

export function toast(message, type = 'info', ms = 4200) {
  const root = document.getElementById('toastContainer');
  const tone = { info: 'bg-slate-900 text-white', success: 'bg-emerald-600 text-white', error: 'bg-red-600 text-white', warn: 'bg-amber-500 text-white' }[type] || 'bg-slate-900 text-white';
  const el = document.createElement('div');
  el.className = `${tone} text-xs font-semibold px-4 py-2.5 rounded-xl shadow-xl max-w-sm pointer-events-auto`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** True while a dialog is open (page shortcuts such as the arrow keys are then off). */
export const modalOpen = () => !!document.getElementById('modalRoot')?.children.length;

/**
 * Opens a modal shell inside #modalRoot. Returns { el, close }.
 * Keyboard: Escape closes it, Enter presses its main button ([data-primary], else [data-yes]) — except in a
 * multi-line text box or on a button, which keep their own Enter. Only the dialog on top reacts.
 * The first field (or the main button) gets the focus, so a dialog can be filled without the mouse.
 */
export function openModal({ html, width = 'max-w-md', onClose, labelledBy = 'modalTitle' }) {
  const root = document.getElementById('modalRoot');
  const wrap = document.createElement('div');
  wrap.className = 'fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4';
  wrap.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="${labelledBy}" class="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full ${width} max-h-[92vh] overflow-y-auto">${html}</div>`;
  const previous = document.activeElement;
  root.appendChild(wrap);
  wireDateFields(wrap);
  // The key press that opened this dialog (e.g. Enter on a slot) is still travelling up to `document`: an Enter
  // pressed BEFORE the dialog existed must not press its « Valider » (compared on the event's own time stamp).
  const openedAt = performance.now();
  const onKey = (e) => {
    if (root.lastElementChild !== wrap || e.isComposing) return;            // a dialog opened on top of this one
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.timeStamp <= openedAt) return;
    const t = e.target;
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLButtonElement || t instanceof HTMLAnchorElement) return;
    const main = [...wrap.querySelectorAll('[data-primary], [data-yes]')].find((b) => !b.disabled && b.offsetParent !== null);
    if (main) { e.preventDefault(); main.click(); }
  };
  document.addEventListener('keydown', onKey);
  const first = wrap.querySelector('input:not([type=hidden]):not([tabindex="-1"]):not(:disabled), select:not(:disabled), textarea:not(:disabled)')
    || wrap.querySelector('[data-primary], [data-yes]');
  setTimeout(() => first?.focus(), 0);
  function close(silent = false) {      // silent: closed by a decision (e.g. « Confirmer »), not dismissed
    document.removeEventListener('keydown', onKey); wrap.remove(); if (!silent) onClose?.();
    if (previous && document.contains(previous)) previous.focus?.();
  }
  return { el: wrap, close };
}

/* ---------- French date field (jj/mm/aaaa) ----------
 * Browsers draw <input type="date"> in their own language (often mm/dd/yyyy), so every date the user types or reads
 * goes through this field instead: a text box in French format, plus a calendar button that opens the browser's
 * picker. ↑ / ↓ move the date by one day. Read the value with readDate(input): 'YYYY-MM-DD' or null.
 */
export function dateField(id, iso, { cls = '', disabled = false, min = '', max = '' } = {}) {
  return `<div class="relative" data-datefield>
    <input id="${esc(id)}" type="text" inputmode="numeric" autocomplete="off" placeholder="jj/mm/aaaa" maxlength="10" value="${esc(isoToFr(iso))}"
      class="${cls} pr-9" data-date-input ${min ? `data-min="${esc(min)}"` : ''} ${max ? `data-max="${esc(max)}"` : ''} ${disabled ? 'disabled' : ''} aria-describedby="${esc(id)}Help">
    <span id="${esc(id)}Help" class="sr-only">Format jour/mois/année, par exemple 09/11/2026. Flèches haut et bas : jour suivant ou précédent.</span>
    <button type="button" tabindex="-1" data-date-pick class="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-md text-slate-400 hover:text-indigo-600" title="Choisir dans le calendrier" aria-label="Choisir dans le calendrier" ${disabled ? 'disabled' : ''}><i class="fa-regular fa-calendar"></i></button>
    <input type="date" tabindex="-1" aria-hidden="true" data-date-native class="absolute right-0 bottom-0 w-0 h-0 opacity-0 pointer-events-none" ${min ? `min="${esc(min)}"` : ''} ${max ? `max="${esc(max)}"` : ''}>
  </div>`;
}

/** 'YYYY-MM-DD' for a date field (or any input), or null when what is typed is not a valid date. */
export function readDate(input) {
  const iso = frToIso(input?.value);
  if (!iso) return null;
  if (input.dataset?.min && iso < input.dataset.min) return null;
  if (input.dataset?.max && iso > input.dataset.max) return null;
  return iso;
}

export function wireDateFields(root) {
  root.querySelectorAll('[data-datefield]').forEach((box) => {
    if (box.dataset.wired) return; box.dataset.wired = '1';
    const text = box.querySelector('[data-date-input]'), native = box.querySelector('[data-date-native]'), pick = box.querySelector('[data-date-pick]');
    const set = (iso) => { text.value = isoToFr(iso); text.dispatchEvent(new Event('input', { bubbles: true })); text.dispatchEvent(new Event('change', { bubbles: true })); };
    text.addEventListener('blur', () => { const iso = frToIso(text.value); if (iso) text.value = isoToFr(iso); });
    text.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const iso = frToIso(text.value); if (!iso) return;
      e.preventDefault(); set(addDays(iso, e.key === 'ArrowUp' ? 1 : -1));
    });
    pick.addEventListener('click', () => {
      native.value = frToIso(text.value) || '';
      try { native.showPicker(); } catch { text.focus(); }
    });
    native.addEventListener('change', () => { if (native.value) set(native.value); text.focus(); });
  });
}

export function confirmDialog({ title = 'Confirmation requise', message, confirmLabel = 'Confirmer', danger = false }) {
  return new Promise((resolve) => {
    const m = openModal({
      width: 'max-w-sm', onClose: () => resolve(false),
      html: `<div class="p-6 space-y-4">
        <div class="flex items-center space-x-3 ${danger ? 'text-red-600' : 'text-amber-600'}"><i class="fa-solid fa-circle-question text-2xl"></i><h3 id="modalTitle" class="font-bold text-slate-800 text-base">${esc(title)}</h3></div>
        <p class="text-xs text-slate-600 leading-relaxed whitespace-pre-line">${esc(message)}</p>
        <div class="flex items-center justify-end space-x-2 pt-2">
          <button data-no class="px-4 py-2 text-xs font-medium text-slate-600">Annuler</button>
          <button data-yes class="px-4 py-2 text-xs font-semibold text-white ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'} rounded-lg">${esc(confirmLabel)}</button>
        </div></div>`,
    });
    m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-yes]').addEventListener('click', () => { m.close(true); resolve(true); });
    setTimeout(() => m.el.querySelector('[data-yes]')?.focus(), 0);
  });
}
