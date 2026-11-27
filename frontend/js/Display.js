// « Affichage » dialog: theme (F6), text size (F3), hour format (B1). The preferences live in js/theme.js
// (window.tgDisplay), per browser. Changing one redraws the page at once.
import { openModal } from './Ui.js';
import { setHourFormat } from './util.js';

const display = () => window.tgDisplay;
export const displayPrefs = () => display()?.get() ?? { theme: 'light', textSize: 'normal', hours: 'hm' };

/** Call once at start-up: keeps util.js' hour format in step with the preference. */
export function initDisplay(onChanged) {
  setHourFormat(displayPrefs().hours);
  display()?.onChange((p) => { setHourFormat(p.hours); onChanged?.(p); });
}

const GROUPS = [
  ['theme', 'Thème', 'fa-circle-half-stroke', [['auto', 'Automatique', 'comme l\'appareil'], ['light', 'Clair', ''], ['dark', 'Sombre', '']]],
  ['textSize', 'Taille du texte', 'fa-text-height', [['normal', 'Normale', ''], ['large', 'Grande', '+ 12 %'], ['xlarge', 'Très grande', '+ 25 %']]],
  ['hours', 'Durées', 'fa-clock', [['hm', '7h30', 'heures et minutes'], ['decimal', '7,50 h', 'heures décimales']]],
];

export function openDisplayDialog() {
  const cur = displayPrefs();
  const m = openModal({ width: 'max-w-md', html: `<div class="p-6 space-y-5">
    <div><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-sliders text-indigo-600 mr-2"></i>Affichage</h3>
      <p class="text-[0.6875rem] text-slate-500 mt-1">Ces choix sont gardés sur cet appareil. Ils ne changent rien pour les autres personnes.</p></div>
    ${GROUPS.map(([key, label, icon, opts]) => `<fieldset><legend class="block text-xs font-semibold text-slate-600 mb-1.5"><i class="fa-solid ${icon} mr-1.5 text-slate-400"></i>${label}</legend>
      <div class="grid grid-cols-3 gap-1.5">${opts.map(([v, l, hint]) => `<label class="tg-choice flex flex-col items-center justify-center text-center gap-0.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer">
        <input type="radio" name="dp-${key}" value="${v}" class="sr-only" ${cur[key] === v ? 'checked' : ''}><span>${l}</span>${hint ? `<span class="text-[0.625rem] font-medium text-slate-500">${hint}</span>` : ''}</label>`).join('')}</div></fieldset>`).join('')}
    <div class="flex justify-end"><button type="button" data-yes class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg">Fermer</button></div></div>` });
  m.el.querySelectorAll('input[type=radio]').forEach((r) => r.addEventListener('change', () => display()?.set({ [r.name.slice(3)]: r.value })));
  m.el.querySelector('[data-yes]').addEventListener('click', () => m.close());
  return m;
}
