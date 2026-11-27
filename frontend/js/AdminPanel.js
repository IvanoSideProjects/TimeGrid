// Administration (role admin): accounts, each employee's co-employeur list, activities (with their colour), places,
// and the jours fériés (national calendar computed by the server + the association's own adjustments).
// Lists are edited here and nowhere else: employees cannot change which employers appear in their recap.

import { ApiError, NetworkError } from './ApiClient.js';
import { esc, roleLabel, frLong } from './util.js';
import { openModal, toast, confirmDialog, dateField, readDate, wireDateFields } from './Ui.js';

const inp = 'w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800';
const btn = 'px-2.5 py-1 text-[0.6875rem] font-semibold rounded-lg border';

export class AdminPanel {
  constructor({ root, store, api, onChanged }) { Object.assign(this, { root, store, api, onChanged }); this.tab = 'users'; this.data = {}; }

  async load() {
    this.year ??= Number(this.store.today.slice(0, 4));
    const [u, a, l, h, t, g, s] = await Promise.all([this.api.get('/admin/users'), this.api.get('/admin/activities'), this.api.get('/admin/locations'), this.api.get('/admin/holidays', { year: this.year }),
      this.api.get('/admin/absence-types'), this.api.get('/admin/groups'), this.api.get('/admin/settings')]);
    this.data = { users: u.users, activities: a.activities.filter((x) => !x.isPrivate), locations: l.locations, holidays: h, absenceTypes: t.absenceTypes, groups: g.groups, settings: s };
    this.render();
  }

  render() {
    const tabs = [['users', 'Utilisateurs', 'fa-user-gear'], ['groups', 'Groupes', 'fa-people-group'], ['activities', 'Activités (co-employeurs)', 'fa-building'], ['locations', 'Lieux', 'fa-location-dot'],
      ['absences', 'Absences', 'fa-user-slash'], ['holidays', 'Jours fériés', 'fa-flag'], ['rules', 'Règles', 'fa-sliders']];
    this.root.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="font-bold text-slate-900 text-base">Administration</h3>
        <div class="flex flex-wrap bg-white border border-slate-200 p-1 rounded-xl text-xs font-semibold">${tabs.map(([k, label, ic]) => `<button data-tab="${k}" class="px-3 py-1.5 rounded-lg ${this.tab === k ? 'bg-indigo-600 text-white shadow' : 'text-slate-600 hover:bg-slate-100'}"><i class="fa-solid ${ic} mr-1.5"></i>${label}</button>`).join('')}</div></div>
      <div id="adminBody" class="space-y-4">${this[this.tab]()}</div>`;
    this.root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { this.tab = b.dataset.tab; this.render(); }));
    this.wire();
  }

  /* ---------- tabs ---------- */
  users() {
    const rows = this.data.users.map((u) => `<tr class="${u.isActive ? '' : 'opacity-50'}">
      <td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(u.color)}"></span>${esc(u.name)}</span><div class="text-[0.625rem] text-slate-400">${esc(u.login)}${u.mustChangePassword ? ' · mot de passe temporaire' : ''}</div></td>
      <td class="p-3 text-xs">${esc(roleLabel(u.role))}</td>
      <td class="p-3 text-xs text-slate-500">${u.role === 'coemployeur' ? '—' : `${u.activityCount} co-employeur(s)`}</td>
      <td class="p-3 text-xs text-slate-500">${u.lastLoginAt ? esc(u.lastLoginAt.slice(0, 10)) : 'jamais'}</td>
      <td class="p-3 text-right space-x-1 whitespace-nowrap">
        ${u.role !== 'coemployeur' ? `<button data-list="${u.id}" class="${btn} border-indigo-200 text-indigo-700 bg-indigo-50 hover:bg-indigo-100">Co-employeurs</button>` : ''}
        <button data-edit-user="${u.id}" class="${btn} border-slate-200 text-slate-700 hover:bg-slate-50">Modifier</button>
        <button data-reset="${u.id}" class="${btn} border-slate-200 text-slate-700 hover:bg-slate-50">Mot de passe</button>
        <button data-toggle="${u.id}" class="${btn} ${u.isActive ? 'border-red-200 text-red-700 hover:bg-red-50' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}">${u.isActive ? 'Désactiver' : 'Réactiver'}</button></td></tr>`).join('');
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between"><span class="font-bold text-sm text-slate-800">Comptes</span><button id="addUser" data-write class="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"><i class="fa-solid fa-user-plus mr-1.5"></i>Ajouter un utilisateur</button></div>
      <table class="w-full"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Nom</th><th class="text-left p-3">Rôle</th><th class="text-left p-3">Liste</th><th class="text-left p-3">Dernière connexion</th><th></th></tr></thead><tbody class="divide-y divide-slate-100">${rows}</tbody></table></div>`;
  }

  activities() {
    const locName = (id) => this.data.locations.find((l) => l.id === id)?.name || '—';
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between"><span class="font-bold text-sm text-slate-800">Co-employeurs / activités</span><button id="addActivity" data-write class="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"><i class="fa-solid fa-plus mr-1.5"></i>Ajouter</button></div>
      <table class="w-full"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Nom</th><th class="text-left p-3">Lieu par défaut</th><th class="text-left p-3">État</th><th></th></tr></thead>
      <tbody class="divide-y divide-slate-100">${this.data.activities.map((a) => `<tr class="${a.isActive ? '' : 'opacity-50'}"><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-sm text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(a.color || '#6366f1')}"></span>${esc(a.name)}</span></td><td class="p-3 text-xs">${esc(locName(a.defaultLocationId))}</td><td class="p-3 text-xs">${a.isActive ? 'active' : 'archivée'}</td>
        <td class="p-3 text-right space-x-1"><button data-edit-act="${a.id}" class="${btn} border-slate-200 hover:bg-slate-50">Modifier</button><button data-toggle-act="${a.id}" class="${btn} ${a.isActive ? 'border-red-200 text-red-700 hover:bg-red-50' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}">${a.isActive ? 'Archiver' : 'Réactiver'}</button></td></tr>`).join('')}</tbody></table>
      <p class="px-4 py-3 text-[0.6875rem] text-slate-400 border-t border-slate-100">La couleur d'une activité est celle de ses créneaux pour tout le monde, et celle de son compte co-employeur. Renommer une activité renomme aussi son compte co-employeur. Un co-employeur par activité.</p></div>`;
  }

  locations() {
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between"><span class="font-bold text-sm text-slate-800">Lieux</span><button id="addLocation" data-write class="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"><i class="fa-solid fa-plus mr-1.5"></i>Ajouter</button></div>
      <table class="w-full"><tbody class="divide-y divide-slate-100">${this.data.locations.map((l) => `<tr class="${l.isActive ? '' : 'opacity-50'}"><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-sm text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(l.color || '#6b7280')}"></span>${esc(l.name)}</span></td><td class="p-3 text-xs">${l.isActive ? 'actif' : 'archivé'}</td>
        <td class="p-3 text-right space-x-1"><button data-edit-loc="${l.id}" class="${btn} border-slate-200 hover:bg-slate-50">Modifier</button><button data-toggle-loc="${l.id}" class="${btn} ${l.isActive ? 'border-red-200 text-red-700 hover:bg-red-50' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}">${l.isActive ? 'Archiver' : 'Réactiver'}</button></td></tr>`).join('')}</tbody></table></div>`;
  }

  holidays() {
    const h = this.data.holidays;
    const nat = h.national.map((d) => `<tr class="${d.worked ? 'opacity-60' : ''}"><td class="p-3 text-xs font-semibold text-slate-700 whitespace-nowrap">${esc(frLong(d.date))}</td><td class="p-3 text-sm font-bold text-slate-800">${esc(d.name)}</td>
        <td class="p-3 text-xs">${d.worked ? '<span class="text-slate-500">travaillé ici</span>' : '<span class="text-amber-700 font-semibold"><i class="fa-solid fa-flag mr-1"></i>férié</span>'}</td>
        <td class="p-3 text-right"><button data-hol-worked="${d.date}" data-worked="${d.worked ? 1 : 0}" class="${btn} ${d.worked ? 'border-amber-200 text-amber-800 hover:bg-amber-50' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}">${d.worked ? 'Rétablir le férié' : 'Travaillé ici'}</button></td></tr>`).join('');
    const extra = h.extras.map((d) => `<tr><td class="p-3 text-xs font-semibold text-slate-700 whitespace-nowrap">${esc(frLong(d.date))}</td><td class="p-3 text-sm font-bold text-slate-800">${esc(d.name)}</td>
        <td class="p-3 text-right"><button data-hol-del="${d.date}" class="${btn} border-red-200 text-red-700 hover:bg-red-50">Retirer</button></td></tr>`).join('');
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-3"><span class="font-bold text-sm text-slate-800"><i class="fa-solid fa-flag text-amber-600 mr-2"></i>Jours fériés ${h.year}</span>
        <div class="flex items-center gap-1"><button data-year="-1" class="w-8 h-8 rounded-lg border border-slate-200 hover:bg-slate-50" aria-label="Année précédente"><i class="fa-solid fa-chevron-left text-xs"></i></button><button data-year="1" class="w-8 h-8 rounded-lg border border-slate-200 hover:bg-slate-50" aria-label="Année suivante"><i class="fa-solid fa-chevron-right text-xs"></i></button></div></div>
      <p class="px-4 py-2 text-[0.6875rem] text-slate-500 bg-amber-50/50 border-b border-slate-100">Calculés automatiquement chaque année. Un jour férié : les créneaux prévus sont affichés « Férié » et <b>leurs heures sont comptées</b>. « Travaillé ici » en fait un jour ordinaire pour l'association.</p>
      <table class="w-full"><tbody class="divide-y divide-slate-100">${nat}</tbody></table></div>
    <div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 font-bold text-sm text-slate-800">Jours non travaillés de l'association (ponts, fermetures)</div>
      <table class="w-full"><tbody class="divide-y divide-slate-100">${extra || '<tr><td class="p-4 text-xs text-slate-400 text-center">Aucun pour cette année.</td></tr>'}</tbody></table>
      <div class="px-4 py-3 border-t border-slate-100 flex flex-wrap items-center gap-2"><div class="w-[180px]">${dateField('holDate', '', { cls: inp, min: `${h.year}-01-01`, max: `${h.year}-12-31` })}</div><input id="holName" maxlength="80" class="${inp} max-w-xs" placeholder="ex. Pont de l'Ascension"><button id="holAdd" data-write class="px-3 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap"><i class="fa-solid fa-plus mr-1.5"></i>Ajouter</button></div></div>`;
  }

  /* ---------- v1.3: groups, absence types, rules — everything an association can change without a developer ---------- */
  groups() {
    const LEVEL = { full: 'planning complet', busy: '« Indisponible » seulement', none: 'pas le planning des autres' };
    const name = (id) => this.data.users.find((u) => u.id === id)?.name || `#${id}`;
    const s = this.data.settings;
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between"><span class="font-bold text-sm text-slate-800"><i class="fa-solid fa-people-group text-indigo-600 mr-2"></i>Groupes</span><button id="addGroup" data-write class="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"><i class="fa-solid fa-plus mr-1.5"></i>Nouveau groupe</button></div>
      <p class="px-4 py-2 text-[0.6875rem] text-slate-500 border-b border-slate-100">Un groupe sert à trois choses : ouvrir une note à ses membres, régler ce que ses membres voient du planning des autres, et filtrer la Vue Globale. Ce qu'un compte voit sans groupe : <b>${LEVEL[s.visibilityDefault]}</b> (onglet Règles).</p>
      <table class="w-full"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Groupe</th><th class="text-left p-3">Membres</th><th class="text-left p-3">Ses membres voient</th><th></th></tr></thead>
      <tbody class="divide-y divide-slate-100">${this.data.groups.map((g) => `<tr data-group-row="${g.id}"><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-sm text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(g.color)}"></span>${esc(g.name)}</span></td>
        <td class="p-3 text-xs text-slate-600">${g.memberIds.length ? g.memberIds.map((id) => esc(name(id))).join(', ') : '<span class="text-slate-400">aucun</span>'}</td>
        <td class="p-3 text-xs">${g.scheduleLevel ? esc(LEVEL[g.scheduleLevel]) : '<span class="text-slate-400">règle par défaut</span>'}</td>
        <td class="p-3 text-right space-x-1 whitespace-nowrap"><button data-edit-group="${g.id}" class="${btn} border-slate-200 hover:bg-slate-50">Modifier</button><button data-del-group="${g.id}" class="${btn} border-red-200 text-red-700 hover:bg-red-50">Supprimer</button></td></tr>`).join('')
        || '<tr><td colspan="4" class="p-4 text-xs text-slate-400 text-center">Aucun groupe.</td></tr>'}</tbody></table></div>`;
  }

  absences() {
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
      <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between"><span class="font-bold text-sm text-slate-800"><i class="fa-solid fa-user-slash text-slate-600 mr-2"></i>Types d'absence</span><button id="addAbsence" data-write class="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"><i class="fa-solid fa-plus mr-1.5"></i>Ajouter</button></div>
      <p class="px-4 py-2 text-[0.6875rem] text-slate-500 border-b border-slate-100">Proposés dans « Congés / absence » et dans la saisie d'un jour. <b>Heures comptées</b> : l'absence compte comme du temps de travail dans le récapitulatif (comme un congé). <b>Visible</b> : les collègues voient le type ; sinon ils voient seulement « Absent ». Un type archivé n'est plus proposé ; l'historique le garde.</p>
      <table class="w-full"><thead class="bg-slate-50 text-slate-500 uppercase text-[0.625rem] tracking-wider"><tr><th class="text-left p-3">Type</th><th class="text-left p-3">Heures</th><th class="text-left p-3">Collègues</th><th class="text-left p-3">État</th><th></th></tr></thead>
      <tbody class="divide-y divide-slate-100">${this.data.absenceTypes.map((t) => `<tr class="${t.isActive ? '' : 'opacity-50'}"><td class="p-3"><span class="inline-flex items-center gap-2 font-bold text-sm text-slate-800"><span class="w-3 h-3 rounded-full" style="background:${esc(t.color)}"></span>${esc(t.name)}</span></td>
        <td class="p-3 text-xs">${t.counted ? 'comptées' : '<b>non comptées</b>'}</td><td class="p-3 text-xs">${t.showDetail ? 'voient le type' : 'voient « Absent »'}</td><td class="p-3 text-xs">${t.isActive ? 'actif' : 'archivé'}</td>
        <td class="p-3 text-right space-x-1 whitespace-nowrap"><button data-edit-abs="${t.id}" class="${btn} border-slate-200 hover:bg-slate-50">Modifier</button><button data-toggle-abs="${t.id}" class="${btn} ${t.isActive ? 'border-red-200 text-red-700 hover:bg-red-50' : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'}">${t.isActive ? 'Archiver' : 'Réactiver'}</button></td></tr>`).join('')}</tbody></table></div>`;
  }

  rules() {
    const s = this.data.settings, a = s.alerts;
    const num = (id, v, step, label, unit) => `<label class="flex items-center justify-between gap-3 py-2"><span class="text-xs text-slate-700">${label}</span>
      <span class="flex items-center gap-1.5"><input id="${id}" type="number" min="1" step="${step}" value="${v ?? ''}" placeholder="désactivée" class="w-24 bg-slate-50 border border-slate-300 rounded-lg px-2 py-1 text-sm text-right"><span class="text-xs text-slate-500 w-6">${unit}</span></span></label>`;
    return `<div class="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4 space-y-3">
      <div class="font-bold text-sm text-slate-800"><i class="fa-solid fa-pen-to-square text-indigo-600 mr-2"></i>Note sur les modifications</div>
      <label class="flex items-start gap-2 text-xs text-slate-700"><input id="rNote" type="checkbox" ${s.noteRequired ? 'checked' : ''} class="mt-0.5"><span><b>Commentaire obligatoire</b> sur une modification ponctuelle, un échange de jours et une copie de semaine. Pas sur une annulation, un congé, une absence ni un créneau « Privé ».</span></label></div>
    <div class="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4">
      <div class="font-bold text-sm text-slate-800 mb-1"><i class="fa-solid fa-eye text-indigo-600 mr-2"></i>Ce que chacun voit du planning des autres</div>
      <p class="text-[0.6875rem] text-slate-500 mb-2">Règle pour les comptes qu'aucun groupe ne règle (onglet Groupes). Les administrateurs voient tout ; chacun voit tout son propre planning ; un co-employeur voit toujours en détail les créneaux de sa structure. Les créneaux « Privé » n'affichent jamais que les horaires.</p>
      <select id="rVis" class="${inp} max-w-md">${[['full', 'Le planning complet (co-employeur, lieu, horaires)'], ['busy', 'Seulement « Indisponible » et les horaires'], ['none', 'Rien : chacun ne voit que son planning']].map(([v, l]) => `<option value="${v}" ${s.visibilityDefault === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="bg-white rounded-2xl border border-slate-200 shadow-2xs p-4">
      <div class="font-bold text-sm text-slate-800 mb-1"><i class="fa-solid fa-triangle-exclamation text-amber-600 mr-2"></i>Alertes de planning</div>
      <p class="text-[0.6875rem] text-slate-500 mb-1">De simples avertissements affichés au-dessus de la semaine : rien n'est jamais refusé. Laisser une case vide désactive l'alerte.</p>
      <label class="flex items-center gap-2 text-xs text-slate-700 py-2"><input id="rOverlap" type="checkbox" ${a.overlap ? 'checked' : ''}><span>Créneaux qui se chevauchent</span></label>
      <div class="divide-y divide-slate-100 max-w-md">
        ${num('rRest', a.restHours, 0.5, 'Repos minimum entre deux journées', 'h')}
        ${num('rDay', a.maxDayHours, 0.5, 'Heures maximum par jour', 'h')}
        ${num('rWeek', a.maxWeekHours, 0.5, 'Heures maximum par semaine', 'h')}
        <label class="flex items-center justify-between gap-3 py-2"><span class="text-xs text-slate-700">Travail après</span><span class="flex items-center gap-1.5"><input id="rLate" type="time" value="${esc(a.lateAfter || '')}" class="w-28 bg-slate-50 border border-slate-300 rounded-lg px-2 py-1 text-sm"><span class="w-6"></span></span></label>
      </div></div>
    <div class="flex justify-end"><button id="rSave" data-write class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg">Enregistrer les règles</button></div>`;
  }

  wireV13() {
    const on = (sel, attr, fn) => this.root.querySelectorAll(sel).forEach((b) => b.addEventListener('click', () => fn(Number(b.dataset[attr]))));
    this.root.querySelector('#addGroup')?.addEventListener('click', () => this.groupForm());
    on('[data-edit-group]', 'editGroup', (id) => this.groupForm(this.data.groups.find((g) => g.id === id)));
    on('[data-del-group]', 'delGroup', async (id) => {
      const g = this.data.groups.find((x) => x.id === id);
      if (!(await confirmDialog({ title: 'Supprimer ce groupe ?', message: `« ${g.name} » sera supprimé. Les notes ouvertes à ce groupe redeviennent privées.`, confirmLabel: 'Supprimer', danger: true }))) return;
      await this.run(() => this.api.del(`/admin/groups/${id}`), 'Groupe supprimé');
    });
    this.root.querySelector('#addAbsence')?.addEventListener('click', () => this.absenceForm());
    on('[data-edit-abs]', 'editAbs', (id) => this.absenceForm(this.data.absenceTypes.find((t) => t.id === id)));
    on('[data-toggle-abs]', 'toggleAbs', async (id) => { const t = this.data.absenceTypes.find((x) => x.id === id); await this.run(() => this.api.patch(`/admin/absence-types/${id}`, { isActive: !t.isActive })); });
    this.root.querySelector('#rSave')?.addEventListener('click', async () => {
      const $ = (id) => this.root.querySelector('#' + id);
      const n = (id) => ($(id).value === '' ? null : Number($(id).value));
      await this.run(() => this.api.put('/admin/settings', {
        noteRequired: $('rNote').checked, visibilityDefault: $('rVis').value,
        alerts: { overlap: $('rOverlap').checked, restHours: n('rRest'), maxDayHours: n('rDay'), maxWeekHours: n('rWeek'), lateAfter: $('rLate').value || null },
      }), 'Règles enregistrées');
    });
  }

  groupForm(group = null) {
    const edit = !!group, members = new Set(group?.memberIds || []);
    const people = this.data.users.filter((u) => u.isActive);
    const m = openModal({ width: 'max-w-md', html: `<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-people-group text-indigo-600 mr-2"></i>${edit ? 'Modifier le groupe' : 'Nouveau groupe'}</h3>
      <div class="grid grid-cols-[1fr_auto] gap-3"><div><label class="block text-xs font-semibold text-slate-600 mb-1" for="gName">Nom</label><input id="gName" maxlength="60" class="${inp}" value="${esc(group?.name || '')}" placeholder="ex. Bureau"></div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="gColor">Couleur</label><input id="gColor" type="color" value="${esc(group?.color || '#6366f1')}" class="w-12 h-10 rounded-lg border border-slate-300 p-0.5"></div></div>
      <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="gLevel">Ses membres voient du planning des autres</label>
        <select id="gLevel" class="${inp}"><option value="">La règle par défaut (onglet Règles)</option>${[['full', 'Le planning complet'], ['busy', 'Seulement « Indisponible »'], ['none', 'Rien (seulement leur propre planning)']].map(([v, l]) => `<option value="${v}" ${group?.scheduleLevel === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <p class="text-[0.6875rem] text-slate-500 mt-1">Un compte dans plusieurs groupes reçoit le réglage le plus ouvert.</p></div>
      <fieldset><legend class="block text-xs font-semibold text-slate-600 mb-1">Membres</legend>
        <div class="max-h-52 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">${people.map((u) => `<label class="flex items-center gap-2 px-3 py-1.5 text-xs text-slate-700"><input type="checkbox" data-member="${u.id}" ${members.has(u.id) ? 'checked' : ''}><span class="w-2.5 h-2.5 rounded-full" style="background:${esc(u.color)}"></span><span class="flex-1">${esc(u.name)}</span><span class="text-[0.625rem] text-slate-400">${esc(roleLabel(u.role))}</span></label>`).join('')}</div></fieldset>
      <div id="gErr" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"></div>
      <div class="flex justify-end space-x-2"><button data-no class="px-4 py-2 text-xs text-slate-600">Annuler</button><button data-yes class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg">Enregistrer</button></div></div>` });
    const $ = (id) => m.el.querySelector('#' + id);
    m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-yes]').addEventListener('click', async () => {
      const body = { name: $('gName').value.trim(), color: $('gColor').value, scheduleLevel: $('gLevel').value || null,
        memberIds: [...m.el.querySelectorAll('[data-member]:checked')].map((c) => Number(c.dataset.member)) };
      try { if (edit) await this.api.patch(`/admin/groups/${group.id}`, body); else await this.api.post('/admin/groups', body); m.close(); await this.onChanged(); await this.load(); toast('Groupe enregistré', 'success'); }
      catch (e) { const el = $('gErr'); el.textContent = e instanceof NetworkError ? 'Serveur injoignable.' : e.message; el.classList.remove('hidden'); }
    });
  }

  absenceForm(type = null) {
    const edit = !!type;
    const m = openModal({ width: 'max-w-sm', html: `<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base">${edit ? 'Modifier le type d\'absence' : 'Nouveau type d\'absence'}</h3>
      <div class="grid grid-cols-[1fr_auto] gap-3"><div><label class="block text-xs font-semibold text-slate-600 mb-1" for="aName">Nom</label><input id="aName" maxlength="40" class="${inp}" value="${esc(type?.name || '')}" placeholder="ex. Enfant malade"></div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="aColor">Couleur</label><input id="aColor" type="color" value="${esc(type?.color || '#94a3b8')}" class="w-12 h-10 rounded-lg border border-slate-300 p-0.5"></div></div>
      <label class="flex items-start gap-2 text-xs text-slate-700"><input id="aCounted" type="checkbox" ${type?.counted !== false ? 'checked' : ''} class="mt-0.5"><span><b>Heures comptées</b> dans le récapitulatif (comme un congé)</span></label>
      <label class="flex items-start gap-2 text-xs text-slate-700"><input id="aShow" type="checkbox" ${type?.showDetail !== false ? 'checked' : ''} class="mt-0.5"><span><b>Les collègues voient le type</b> (sinon : « Absent »)</span></label>
      <div id="aErr" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"></div>
      <div class="flex justify-end space-x-2"><button data-no class="px-4 py-2 text-xs text-slate-600">Annuler</button><button data-yes class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg">Enregistrer</button></div></div>` });
    const $ = (id) => m.el.querySelector('#' + id);
    m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-yes]').addEventListener('click', async () => {
      const body = { name: $('aName').value.trim(), color: $('aColor').value, counted: $('aCounted').checked, showDetail: $('aShow').checked };
      try {
        if (edit) {
          try { await this.api.patch(`/admin/absence-types/${type.id}`, body); }
          catch (e) {
            if (e.code !== 'CONFIRM_REQUIRED') throw e;
            if (!(await confirmDialog({ title: 'Recalculer les soldes ?', message: e.message, confirmLabel: 'Confirmer le recalcul', danger: true }))) return;
            await this.api.patch(`/admin/absence-types/${type.id}`, { ...body, confirmRecalc: true });
          }
        } else await this.api.post('/admin/absence-types', body);
        m.close(); await this.onChanged(); await this.load(); toast('Type d\'absence enregistré', 'success');
      }
      catch (e) { const el = $('aErr'); el.textContent = e instanceof NetworkError ? 'Serveur injoignable.' : e.message; el.classList.remove('hidden'); }
    });
  }

  /* ---------- wiring ---------- */
  wire() {
    const on = (sel, attr, fn) => this.root.querySelectorAll(sel).forEach((b) => b.addEventListener('click', () => fn(Number(b.dataset[attr]))));
    this.root.querySelector('#addUser')?.addEventListener('click', () => this.userForm());
    this.root.querySelector('#addActivity')?.addEventListener('click', () => this.simpleForm('activity'));
    this.root.querySelector('#addLocation')?.addEventListener('click', () => this.simpleForm('location'));
    on('[data-list]', 'list', (id) => this.listEditor(id));
    on('[data-edit-user]', 'editUser', (id) => this.userForm(this.data.users.find((u) => u.id === id)));
    on('[data-reset]', 'reset', (id) => this.resetPassword(id));
    on('[data-toggle]', 'toggle', (id) => this.toggleUser(id));
    on('[data-edit-act]', 'editAct', (id) => this.simpleForm('activity', this.data.activities.find((a) => a.id === id)));
    on('[data-edit-loc]', 'editLoc', (id) => this.simpleForm('location', this.data.locations.find((l) => l.id === id)));
    on('[data-toggle-act]', 'toggleAct', async (id) => { const a = this.data.activities.find((x) => x.id === id); await this.run(() => this.api.patch(`/admin/activities/${id}`, { isActive: !a.isActive })); });
    on('[data-toggle-loc]', 'toggleLoc', async (id) => { const l = this.data.locations.find((x) => x.id === id); await this.run(() => this.api.patch(`/admin/locations/${id}`, { isActive: !l.isActive })); });
    this.root.querySelectorAll('[data-year]').forEach((b) => b.addEventListener('click', async () => { this.year += Number(b.dataset.year); await this.load(); }));
    this.root.querySelectorAll('[data-hol-worked]').forEach((b) => b.addEventListener('click', async () => {
      const d = b.dataset.holWorked;
      await this.run(() => (b.dataset.worked === '1' ? this.api.del(`/admin/holidays/${d}`) : this.api.put(`/admin/holidays/${d}`, { kind: 'removed' })), 'Jours fériés mis à jour');
    }));
    this.root.querySelectorAll('[data-hol-del]').forEach((b) => b.addEventListener('click', async () => { await this.run(() => this.api.del(`/admin/holidays/${b.dataset.holDel}`), 'Jour retiré'); }));
    wireDateFields(this.root);
    this.wireV13();
    const holAddOnEnter = (e) => { if (e.key === 'Enter') { e.preventDefault(); this.root.querySelector('#holAdd')?.click(); } };
    this.root.querySelector('#holDate')?.addEventListener('keydown', holAddOnEnter);
    this.root.querySelector('#holName')?.addEventListener('keydown', holAddOnEnter);
    this.root.querySelector('#holAdd')?.addEventListener('click', async () => {
      const date = readDate(this.root.querySelector('#holDate')), name = this.root.querySelector('#holName').value.trim();
      if (!date) return toast(`Date invalide : jj/mm/aaaa, dans l'année ${this.year}.`, 'warn');
      await this.run(() => this.api.put(`/admin/holidays/${date}`, { kind: 'extra', name }), 'Jour non travaillé ajouté');
    });
  }

  async run(fn, ok) {
    try { const r = await fn(); await this.onChanged(); await this.load(); if (ok) toast(ok, 'success'); return r; }
    catch (e) { toast(e instanceof NetworkError ? 'Serveur injoignable : rien n\'a été modifié.' : e.message, 'error'); return null; }
  }

  async toggleUser(id) {
    const u = this.data.users.find((x) => x.id === id);
    if (u.isActive && !(await confirmDialog({ title: 'Désactiver ce compte ?', message: `${u.name} ne pourra plus se connecter (ses données sont conservées).`, confirmLabel: 'Désactiver', danger: true }))) return;
    await this.run(() => this.api.patch(`/admin/users/${id}`, { isActive: !u.isActive }), u.isActive ? 'Compte désactivé' : 'Compte réactivé');
  }

  async resetPassword(id) {
    const u = this.data.users.find((x) => x.id === id);
    if (!(await confirmDialog({ title: 'Réinitialiser le mot de passe ?', message: `Un mot de passe temporaire sera créé pour ${u.name}. Ses sessions ouvertes seront fermées.`, confirmLabel: 'Réinitialiser' }))) return;
    const r = await this.run(() => this.api.patch(`/admin/users/${id}`, { resetPassword: true }));
    if (r?.temporaryPassword) this.showTemporary(u.name, r.temporaryPassword);
  }

  showTemporary(name, pw) {
    const m = openModal({ width: 'max-w-sm', html: `<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-key text-indigo-600 mr-2"></i>Mot de passe temporaire</h3>
      <p class="text-xs text-slate-600">Communiquez-le à <b>${esc(name)}</b>. Il ne sera <b>plus affiché</b> ; la personne devra le changer à sa première connexion.</p>
      <div class="bg-slate-100 border border-slate-200 rounded-xl p-3 font-mono text-center text-base tracking-wide select-text">${esc(pw)}</div>
      <div class="flex justify-end"><button data-ok class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg">J'ai noté le mot de passe</button></div></div>` });
    m.el.querySelector('[data-ok]').addEventListener('click', () => m.close());
  }

  userForm(user = null) {
    const edit = !!user;
    const acts = this.data.activities.filter((a) => a.isActive);
    const m = openModal({ width: 'max-w-sm', html: `<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid ${edit ? 'fa-user-pen' : 'fa-user-plus'} text-indigo-600 mr-2"></i>${edit ? 'Modifier le compte' : 'Créer un utilisateur'}</h3>
      ${edit ? '' : `<div><label class="block text-xs font-semibold text-slate-600 mb-1">Identifiant de connexion</label><input id="uLogin" class="${inp}" autocapitalize="none" placeholder="ex. david"></div>`}
      <div><label class="block text-xs font-semibold text-slate-600 mb-1">Nom affiché</label><input id="uName" class="${inp}" value="${esc(user?.name || '')}" ${user?.role === 'coemployeur' ? 'disabled' : ''}></div>
      <div><label class="block text-xs font-semibold text-slate-600 mb-1">Rôle</label>
        <select id="uRole" class="${inp}" ${edit && user.role === 'coemployeur' ? 'disabled' : ''}><option value="user" ${user?.role === 'user' ? 'selected' : ''}>Utilisateur régulier</option><option value="admin" ${user?.role === 'admin' ? 'selected' : ''}>Administrateur</option>${!edit || user.role === 'coemployeur' ? `<option value="coemployeur" ${user?.role === 'coemployeur' ? 'selected' : ''}>Co-employeur</option>` : ''}</select></div>
      <div id="uActWrap" class="hidden space-y-1.5"><label class="block text-xs font-semibold text-slate-600">Activité du co-employeur</label><select id="uAct" class="${inp}">${acts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select>
        <p class="text-[0.6875rem] text-slate-500 leading-snug">Le compte porte le nom et la couleur de l'activité. Il voit tout le planning de l'équipe (sans les commentaires), en lecture seule.</p></div>
      <div><label class="block text-xs font-semibold text-slate-600 mb-1">Couleur</label><input id="uColor" type="color" value="${esc(user?.color || '#6366f1')}" class="w-12 h-10 rounded-lg border border-slate-300 p-0.5">
        ${user?.role === 'coemployeur' ? '<p class="text-[0.6875rem] text-slate-500 mt-1">C\'est la couleur de son activité : la changer ici la change partout.</p>' : ''}</div>
      <div id="uErr" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"></div>
      <div class="flex justify-end space-x-2 pt-2"><button data-no class="px-4 py-2 text-xs text-slate-600">Annuler</button><button data-yes class="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg">${edit ? 'Enregistrer' : 'Créer'}</button></div></div>` });
    const $ = (id) => m.el.querySelector('#' + id);
    const sync = () => { $('uActWrap').classList.toggle('hidden', $('uRole').value !== 'coemployeur' || edit); if (!edit && $('uRole').value === 'coemployeur') { const a = acts.find((x) => String(x.id) === $('uAct').value); $('uName').value = a?.name || ''; $('uName').disabled = true; } else if (!edit) $('uName').disabled = false; };
    $('uRole').addEventListener('change', sync); $('uAct').addEventListener('change', sync); sync();
    m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-yes]').addEventListener('click', async () => {
      const role = $('uRole').value;
      try {
        if (edit) {
          const body = { color: $('uColor').value };
          if (user.role !== 'coemployeur') { body.name = $('uName').value.trim(); body.role = role; }
          await this.api.patch(`/admin/users/${user.id}`, body); m.close(); await this.onChanged(); await this.load(); toast('Compte modifié', 'success');
        } else {
          const body = { login: $('uLogin').value.trim(), name: $('uName').value.trim(), role, color: $('uColor').value };
          if (role === 'coemployeur') body.activityId = Number($('uAct').value);
          const r = await this.api.post('/admin/users', body); m.close(); await this.onChanged(); await this.load(); this.showTemporary(r.user.name, r.temporaryPassword);
        }
      } catch (e) { const el = $('uErr'); el.textContent = e instanceof NetworkError ? 'Serveur injoignable : rien n\'a été enregistré.' : e.message; el.classList.remove('hidden'); }
    });
  }

  simpleForm(kind, row = null) {
    const isAct = kind === 'activity', edit = !!row;
    const locs = this.data.locations.filter((l) => l.isActive);
    const m = openModal({ width: 'max-w-sm', html: `<div class="p-6 space-y-4"><h3 id="modalTitle" class="font-bold text-slate-800 text-base">${edit ? 'Modifier' : 'Ajouter'} ${isAct ? 'une activité' : 'un lieu'}</h3>
      <div><label class="block text-xs font-semibold text-slate-600 mb-1">Nom</label><input id="sName" class="${inp}" value="${esc(row?.name || '')}"></div>
      ${isAct ? `<div><label class="block text-xs font-semibold text-slate-600 mb-1">Lieu par défaut</label><select id="sLoc" class="${inp}"><option value="">—</option>${locs.map((l) => `<option value="${l.id}" ${row?.defaultLocationId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>` : ''}
      <div><label class="block text-xs font-semibold text-slate-600 mb-1">Couleur</label><input id="sColor" type="color" value="${esc(row?.color || (isAct ? '#6366f1' : '#10b981'))}" class="w-12 h-10 rounded-lg border border-slate-300 p-0.5">
        <p class="text-[0.6875rem] text-slate-500 mt-1">${isAct ? 'Couleur des créneaux de ce co-employeur, la même pour tout le monde.' : 'Couleur du lieu (pastille et vue par lieu).'}</p></div>
      <div id="sErr" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"></div>
      <div class="flex justify-end space-x-2"><button data-no class="px-4 py-2 text-xs text-slate-600">Annuler</button><button data-yes class="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg">Enregistrer</button></div></div>` });
    const $ = (id) => m.el.querySelector('#' + id);
    m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-yes]').addEventListener('click', async () => {
      const body = { name: $('sName').value.trim() };
      body.color = $('sColor').value;
      if (isAct) { const v = $('sLoc').value; body.defaultLocationId = v ? Number(v) : null; }
      const path = `/admin/${isAct ? 'activities' : 'locations'}`;
      try { if (edit) await this.api.patch(`${path}/${row.id}`, body); else await this.api.post(path, body); m.close(); await this.onChanged(); await this.load(); toast('Enregistré', 'success'); }
      catch (e) { const el = $('sErr'); el.textContent = e instanceof NetworkError ? 'Serveur injoignable.' : e.message; el.classList.remove('hidden'); }
    });
  }

  /* ---------- the co-employeur list of one employee ---------- */
  async listEditor(userId) {
    const user = this.data.users.find((u) => u.id === userId);
    let items;
    try { ({ items } = await this.api.get(`/admin/users/${userId}/activities`)); } catch (e) { return toast(e.message, 'error'); }
    items = items.map((i) => ({ ...i }));
    const m = openModal({ width: 'max-w-lg', html: `<div class="p-6 space-y-4"><div><h3 id="modalTitle" class="font-bold text-slate-800 text-base">Co-employeurs de ${esc(user.name)}</h3>
      <p class="text-xs text-slate-500 mt-1">Ces co-employeurs sont ceux qu'il peut choisir pour ses créneaux, ceux de son récapitulatif, et ceux dont le compte co-employeur compte ses heures. Retirer un co-employeur qui a déjà des heures l'<b>archive</b> : l'historique est conservé.</p></div>
      <div id="lBody" class="space-y-1.5"></div>
      <div class="flex items-center gap-2"><select id="lAdd" class="${inp}"></select><button id="lAddBtn" class="px-3 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg whitespace-nowrap">Ajouter</button></div>
      <div id="lMsg" class="hidden text-xs rounded-lg px-3 py-2"></div>
      <div class="flex justify-end space-x-2"><button data-no class="px-4 py-2 text-xs text-slate-600">Fermer</button><button data-yes class="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 rounded-lg">Enregistrer la liste</button></div></div>` });
    const $ = (id) => m.el.querySelector('#' + id);
    const draw = () => {
      $('lBody').innerHTML = items.length ? items.map((it, i) => `<div class="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 ${it.isActive ? '' : 'opacity-60'}">
        <span class="w-3 h-3 rounded-full flex-none" style="background:${esc(it.color || '#6b7280')}"></span><span class="flex-1 text-sm font-semibold text-slate-800">${esc(it.name)}${it.isActive ? '' : ' <span class="text-[0.625rem] text-slate-400">(archivé)</span>'}</span>
        <button data-up="${i}" class="px-1.5 text-slate-400 hover:text-slate-700" ${i === 0 ? 'disabled' : ''} aria-label="Monter"><i class="fa-solid fa-arrow-up text-xs"></i></button>
        <button data-down="${i}" class="px-1.5 text-slate-400 hover:text-slate-700" ${i === items.length - 1 ? 'disabled' : ''} aria-label="Descendre"><i class="fa-solid fa-arrow-down text-xs"></i></button>
        <button data-rm="${i}" class="px-1.5 text-red-500 hover:text-red-700" aria-label="Retirer"><i class="fa-solid fa-xmark text-xs"></i></button></div>`).join('') : '<div class="text-xs text-slate-400 py-3 text-center">Liste vide.</div>';
      const have = new Set(items.map((i) => i.activityId));
      $('lAdd').innerHTML = this.data.activities.filter((a) => a.isActive && !have.has(a.id)).map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('') || '<option value="">(tout est déjà dans la liste)</option>';
      m.el.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => { const i = Number(b.dataset.up); [items[i - 1], items[i]] = [items[i], items[i - 1]]; draw(); }));
      m.el.querySelectorAll('[data-down]').forEach((b) => b.addEventListener('click', () => { const i = Number(b.dataset.down); [items[i + 1], items[i]] = [items[i], items[i + 1]]; draw(); }));
      m.el.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { items.splice(Number(b.dataset.rm), 1); draw(); }));
    };
    draw();
    $('lAddBtn').addEventListener('click', () => { const id = Number($('lAdd').value); const a = this.data.activities.find((x) => x.id === id); if (a) { items.push({ activityId: a.id, name: a.name, color: a.color, defaultLocationId: a.defaultLocationId ?? null, isActive: true }); draw(); } });
    m.el.querySelector('[data-no]').addEventListener('click', () => m.close());
    m.el.querySelector('[data-yes]').addEventListener('click', async () => {
      const msg = $('lMsg');
      try {
        const r = await this.api.put(`/admin/users/${userId}/activities`, { items: items.map((i) => ({ activityId: i.activityId, defaultLocationId: i.defaultLocationId, isActive: i.isActive })) });
        await this.onChanged(); await this.load();
        const warn = (r.warnings || []);
        if (warn.length) {
          msg.className = 'text-xs rounded-lg px-3 py-2 bg-amber-50 border border-amber-200 text-amber-900';
          msg.innerHTML = `Liste enregistrée. <b>Attention :</b> ${warn.map((w) => esc(w.message || `${w.name || w.activityId} : archivé mais des créneaux récurrents sont encore en cours`)).join(' ; ')}`;
        } else { m.close(); toast('Liste enregistrée', 'success'); }
      } catch (e) { msg.className = 'text-xs rounded-lg px-3 py-2 bg-red-50 border border-red-200 text-red-700'; msg.textContent = e instanceof NetworkError ? 'Serveur injoignable : rien n\'a été enregistré.' : e.message; }
    });
  }
}
