// The create / edit / delete dialog for one timetable entry. It shows the user exactly what their choice will
// do ("à partir du …", "ce jour-là uniquement") and keeps every typed value when something goes wrong.

import { NetworkError } from './ApiClient.js';
import { esc, DAY_NAMES_LONG, frLong, frShort, addDays, mondayOf, minutesToTime, timeToMinutes, parityLabelFr, STATUS_LABEL, STATUS_HINT } from './util.js';
import { openModal, toast, confirmDialog, dateField, readDate } from './Ui.js';
import { saveEvent, deleteEvent, effectiveFromFor, parityOf } from './EventActions.js';
import { StateManager } from './StateManager.js';

const sel = 'w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-800';

function timeOptions(from, to, current) {
  const out = [];
  for (let m = from; m <= to; m += 30) out.push(minutesToTime(m));
  if (current && !out.includes(current)) { out.push(current); out.sort(); }
  return out;
}

export class ModalController {
  constructor({ store, api, onChanged, onRequestPonctualMode, onSwap }) { Object.assign(this, { store, api, onChanged, onRequestPonctualMode, onSwap }); }

  /** <select> options for a note's visibility: private, everybody, or one of the groups (A6). */
  visibilityOptions(current = 'private') {
    const groups = this.store.groups;
    return `<option value="private" ${current === 'private' ? 'selected' : ''}>Privée (moi et les administrateurs)</option>
      <option value="team" ${current === 'team' ? 'selected' : ''}>Toute l'équipe</option>
      ${groups.length ? `<optgroup label="Un groupe">${groups.map((g) => `<option value="group:${g.id}" ${current === `group:${g.id}` ? 'selected' : ''}>Groupe ${esc(g.name)}</option>`).join('')}</optgroup>` : ''}`;
  }

  /**
   * ctx: { appMode, date, start?, end?, item?, parity }   item = an entry from /api/schedule (edit) or undefined (create)
   */
  open(ctx) {
    const { store } = this;
    const item = ctx.item || null, appMode = ctx.appMode, template = appMode !== 'ponctual';
    const userId = store.state.targetUserId, self = store.state.user.id;
    const emp = store.employee(userId);
    const acts = (emp?.activities || []).filter((a) => a.isActive || (item && StateManager.aid(a) === item.activityId));
    const locs = store.state.meta.locations;
    const effective = template ? effectiveFromFor(ctx.date, store.today) : null;
    const pastWeek = !!effective && effective < store.today;
    const replacing = appMode === 'ponctual' && item?.kind === 'recurring';
    const isCancelled = item?.status === 'cancelled';
    const isHoliday = item?.status === 'ferie';
    const holidayName = ctx.holiday?.name || '';
    // Travail / Récup / Congé for one date (a férié slot opened here is recorded as worked unless changed)
    const status0 = item && ['recup', 'conge', 'absence'].includes(item.status) ? item.status : 'active';
    const absTypes = store.absenceTypes;
    const abs0 = item?.absenceTypeId ?? absTypes[0]?.id;
    const rules = store.rules;
    const startV = item?.start || ctx.start || '09:00';
    const endV = item?.end || ctx.end || minutesToTime(Math.min(1440, timeToMinutes(startV) + 60));
    const actId = item?.activityId ?? StateManager.aid(acts[0] || {});
    const defLoc = (a) => a?.defaultLocationId ?? locs[0]?.id;
    const locId = item?.locationId ?? defLoc(acts.find((a) => StateManager.aid(a) === actId));
    const recurrence = !template ? null : (item ? (item.mode === 'weekly' ? 'weekly' : 'biweekly') : (appMode === 'weekly' ? 'weekly' : 'biweekly'));
    const week = [...Array(7)].map((_, i) => addDays(mondayOf(ctx.date), i));

    const title = isCancelled ? 'Créneau annulé' : !item ? (template ? 'Nouveau créneau récurrent' : 'Nouvelle saisie ponctuelle')
      : replacing ? 'Modification ponctuelle' : template ? 'Modifier le créneau récurrent' : 'Modifier la saisie ponctuelle';
    const badgeFor = (st) => (st === 'active' ? 'Ponctuel' : `Ponctuel (${STATUS_LABEL[st].toLowerCase()})`);
    const periodNote = template && ctx.period ? `<div class="bg-violet-50 border border-violet-200 text-violet-900 rounded-xl p-3 text-xs"><i class="fa-solid fa-calendar-days mr-1.5"></i>Vous modifiez le planning de la période <b>« ${esc(ctx.period.name)} »</b> (${esc(frShort(ctx.period.from))} – ${esc(frShort(ctx.period.to))}). Le planning habituel n'est pas touché.</div>` : '';
    const badge = template ? (recurrence === 'weekly' ? 'Hebdomadaire' : 'Bi-hebdomadaire') : badgeFor(status0);

    const html = `
      <div class="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
        <div><h3 id="modalTitle" class="font-bold text-slate-800 text-base">${esc(title)}</h3>
          <p class="text-[0.6875rem] text-slate-500">${esc(frLong(ctx.date))}${userId !== self ? ` · ${esc(emp?.name || '')}` : ''}</p></div>
        <span id="mBadge" class="bg-indigo-100 text-indigo-700 text-[0.625rem] font-bold px-2.5 py-1 rounded-full uppercase">${esc(badge)}</span>
      </div>
      <form id="mForm" class="p-6 space-y-4" novalidate>
        ${isCancelled ? `<div class="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-3 text-xs">Ce créneau est <b>annulé</b> pour ce jour-là. Le rétablir supprime l'annulation : le créneau habituel revient et ses heures sont de nouveau comptées.</div>` : ''}
        ${isHoliday && !template ? `<div class="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3 text-xs"><i class="fa-solid fa-flag mr-1.5"></i>Jour férié${holidayName ? ` (<b>${esc(holidayName)}</b>)` : ''} : ce créneau est <b>compté sans être travaillé</b>. Enregistrer ici indique qu'il a été travaillé (ou passé en récup / congé) ce jour-là.</div>` : ''}
        ${periodNote}
        ${replacing ? `<div class="bg-sky-50 border border-sky-200 text-sky-900 rounded-xl p-3 text-xs">Ce changement ne concerne que le <b>${esc(frShort(ctx.date))}</b> : le créneau habituel (${esc(item.start)}–${esc(item.end)}) n'est pas modifié.</div>` : ''}
        <div class="grid grid-cols-3 gap-3">
          <div class="col-span-3 sm:col-span-1">
            <label class="block text-xs font-semibold text-slate-600 mb-1" for="mDay">${template ? 'Jour' : 'Date'}</label>
            ${template
              ? `<select id="mDay" class="${sel}">${week.map((d, i) => `<option value="${i}" ${d === ctx.date ? 'selected' : ''}>${DAY_NAMES_LONG[i]} ${esc(frShort(d))}</option>`).join('')}</select>`
              : dateField('mDay', ctx.dayValue || ctx.date, { cls: sel, disabled: isCancelled })}
          </div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="mStart">Début</label>
            <select id="mStart" class="${sel}" ${isCancelled ? 'disabled' : ''}>${timeOptions(0, 1410, startV).map((t) => `<option ${t === startV ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="mEnd">Fin</label>
            <select id="mEnd" class="${sel}" ${isCancelled ? 'disabled' : ''}>${timeOptions(30, 1440, endV).map((t) => `<option ${t === endV ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        </div>
        ${template ? `<fieldset class="space-y-1.5"><legend class="block text-xs font-semibold text-slate-600 mb-1">Récurrence</legend>
          <label class="flex items-center space-x-2 text-xs text-slate-700"><input type="radio" name="mRec" value="weekly" ${recurrence === 'weekly' ? 'checked' : ''}><span>Chaque semaine</span></label>
          <label class="flex items-center space-x-2 text-xs text-slate-700"><input type="radio" name="mRec" value="biweekly" ${recurrence === 'biweekly' ? 'checked' : ''}><span>Une semaine sur deux, comme la semaine affichée <b>(semaine ${esc(parityLabelFr(ctx.parity))})</b></span></label></fieldset>` : ''}
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="mAct">Activité</label>
          ${acts.length ? `<div class="flex items-center gap-2"><span id="mActDot" class="w-4 h-4 rounded-full flex-none border border-black/10" title="Couleur du co-employeur"></span><select id="mAct" class="${sel}" ${isCancelled ? 'disabled' : ''}>${acts.map((a) => `<option value="${StateManager.aid(a)}" ${StateManager.aid(a) === actId ? 'selected' : ''}>${esc(a.name)}${a.isActive === false ? ' (archivé)' : ''}</option>`).join('')}</select></div>`
            : `<div class="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5">Aucun co-employeur dans la liste de ${userId === self ? 'votre profil' : 'cet employé'}. Un administrateur doit l'ajouter.</div>`}
          <p class="text-[0.625rem] text-slate-400 mt-1">La liste des co-employeurs et leurs couleurs sont gérées par un administrateur.</p></div>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="mLoc">Emplacement / Lieu</label>
          <select id="mLoc" class="${sel}" ${isCancelled ? 'disabled' : ''}>${locs.map((l) => `<option value="${l.id}" ${l.id === locId ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>
          ${isCancelled ? '' : `<button type="button" id="mNewLocBtn" data-write class="mt-1 text-[0.6875rem] font-semibold text-indigo-600 hover:text-indigo-800"><i class="fa-solid fa-plus mr-1"></i>Nouveau lieu</button>
          <div id="mNewLoc" class="hidden mt-1 flex items-center gap-2"><input id="mNewLocName" maxlength="60" placeholder="Nom du lieu" class="${sel}"><input id="mNewLocColor" type="color" value="#6b7280" class="w-10 h-9 rounded-lg border border-slate-300 p-0.5"><button type="button" id="mNewLocOk" class="px-3 py-2 text-xs font-semibold text-white bg-indigo-600 rounded-lg whitespace-nowrap">Créer</button></div>`}</div>
        <div id="mDefLoc" class="hidden bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex flex-col space-y-2">
          <div class="flex items-center space-x-1.5 font-medium"><i class="fa-solid fa-triangle-exclamation text-amber-600"></i><span>Diffère du lieu par défaut (<b id="mDefLocName"></b>).</span></div>
          <button type="button" id="mDefLocBtn" class="bg-amber-600 hover:bg-amber-700 text-white font-semibold py-1 px-3 rounded-lg text-xs self-start">Définir comme lieu par défaut</button></div>
        ${!template && !isCancelled ? `<fieldset id="mStatus" class="space-y-1.5"><legend class="block text-xs font-semibold text-slate-600 mb-1">Ce jour-là</legend>
          <div class="grid grid-cols-4 gap-1.5">${['active', 'recup', 'conge', ...(absTypes.length ? ['absence'] : [])].map((st) => `<label data-st="${st}" class="flex items-center justify-center gap-1.5 p-2 rounded-xl border text-xs font-semibold cursor-pointer"><input type="radio" name="mSt" value="${st}" class="sr-only" ${st === status0 ? 'checked' : ''}><i class="fa-solid ${{ active: 'fa-briefcase', recup: 'fa-rotate-left', conge: 'fa-umbrella-beach', absence: 'fa-user-slash' }[st]}"></i><span>${STATUS_LABEL[st]}</span></label>`).join('')}</div>
          <div id="mAbsWrap" class="hidden"><label class="sr-only" for="mAbsType">Type d'absence</label><select id="mAbsType" class="${sel}">${absTypes.map((t) => `<option value="${t.id}" ${t.id === abs0 ? 'selected' : ''}>${esc(t.name)}${t.counted ? '' : ' (heures non comptées)'}</option>`).join('')}</select></div>
          <p id="mStatusHint" class="text-[0.6875rem] text-slate-500"></p></fieldset>` : ''}
        <div class="space-y-1.5"><label class="block text-xs font-semibold text-slate-600" for="mComment">Commentaire d'activité <span id="mNoteReq" class="hidden text-red-600">(obligatoire)</span></label>
          <textarea id="mComment" rows="2" maxlength="500" placeholder="pas de commentaire" class="w-full bg-slate-50 border border-slate-300 rounded-lg p-2.5 text-xs text-slate-800" ${isCancelled ? 'disabled' : ''}>${esc(item?.comment || '')}</textarea>
          <div id="mVisWrap" class="flex items-center gap-2 text-[0.6875rem] text-slate-500"><label for="mVis" class="whitespace-nowrap"><i class="fa-solid fa-eye mr-1"></i>Note visible par</label>
            <select id="mVis" class="bg-slate-50 border border-slate-300 rounded-lg px-2 py-1 text-[0.6875rem] text-slate-800" ${isCancelled ? 'disabled' : ''}>${this.visibilityOptions(item?.commentVisibility || 'private')}</select></div>
          <p id="mPrivHint" class="hidden text-[0.6875rem] text-slate-500"><i class="fa-solid fa-lock mr-1"></i>Créneau <b>Privé</b> : les autres ne voient que « Privé » et les horaires, et ses heures ne comptent pour aucun co-employeur. Vous seul pouvez le modifier.</p></div>
        ${template ? `<div class="grid grid-cols-2 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="mValidFrom">Début du créneau</label>${dateField('mValidFrom', item ? item.validFrom : effective, { cls: sel })}</div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="mValidTo">Fin <span class="font-normal text-slate-400">(facultatif)</span></label>${dateField('mValidTo', item?.validTo || '', { cls: sel })}</div>
          <p class="col-span-2 text-[0.6875rem] text-slate-500">${item ? 'Changer la date de début applique la modification à tout le créneau, depuis cette date.' : 'Laissez la fin vide pour un créneau sans fin.'}</p></div>
        <div id="mEffective" class="rounded-xl p-3 text-xs border ${pastWeek ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-indigo-50 border-indigo-200 text-indigo-900'}">${pastWeek
          ? `<i class="fa-solid fa-triangle-exclamation mr-1.5"></i>Cette semaine est passée : la modification s'appliquera <b>à partir du ${esc(frLong(effective))}</b> et recalculera les heures des jours passés. Une confirmation vous sera demandée.`
          : `<i class="fa-solid fa-forward-step mr-1.5"></i>Cette modification s'appliquera <b>à partir du ${esc(frLong(effective))}</b>. Les semaines passées et leurs récapitulatifs ne changent pas.`}</div>` : ''}
        <div id="mError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
      </form>
      <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between rounded-b-2xl">
        ${item ? `<button type="button" id="mDelete" data-write class="text-red-600 hover:text-red-700 hover:bg-red-50 text-xs font-semibold px-3 py-2 rounded-lg flex items-center space-x-1"><i class="fa-solid ${isCancelled ? 'fa-rotate-left' : 'fa-trash-can'}"></i><span>${isCancelled ? 'Rétablir le créneau' : replacing ? 'Annuler ce jour-là' : item.replaces ? 'Supprimer (rétablit le créneau habituel)' : template ? 'Mettre fin au créneau' : 'Supprimer'}</span></button>` : '<span></span>'}
        <div class="flex items-center space-x-2 ml-auto">${!template && item && item.status === 'active' && this.onSwap ? `<button type="button" id="mSwap" data-write class="px-3 py-2 text-xs font-semibold text-violet-700 border border-violet-200 bg-violet-50 hover:bg-violet-100 rounded-lg" title="Échanger ce créneau avec un autre"><i class="fa-solid fa-right-left mr-1"></i>Échanger…</button>` : ''}${item?.kind === 'ponctual' && item.replaces && !isCancelled ? `<button type="button" id="mCancelDay" data-write class="px-3 py-2 text-xs font-semibold text-rose-700 border border-rose-200 bg-rose-50 hover:bg-rose-100 rounded-lg">Annuler ce jour-là</button>` : ''}<button type="button" id="mCancel" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Fermer</button>
          ${isCancelled ? '' : `<button type="button" id="mSave" data-write data-primary title="Entrée" class="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 rounded-lg shadow-md" ${!acts.length ? 'disabled' : ''}>Valider et enregistrer</button>`}</div>
      </div>`;

    const modal = openModal({ html, width: 'max-w-lg' });
    const $ = (id) => modal.el.querySelector('#' + id);
    const err = $('mError');
    const showErr = (msg, extra = '') => { err.innerHTML = esc(msg) + extra; err.classList.remove('hidden'); };

    /* default-location hint + the employer's colour */
    const refreshActivity = () => {
      const a = acts.find((x) => String(StateManager.aid(x)) === $('mAct')?.value);
      if ($('mActDot') && a) $('mActDot').style.backgroundColor = store.colorForActivity(StateManager.aid(a));
      const dl = a?.defaultLocationId, cur = Number($('mLoc').value);
      if (dl && dl !== cur) { $('mDefLocName').textContent = locs.find((l) => l.id === dl)?.name || ''; $('mDefLoc').classList.remove('hidden'); }
      else $('mDefLoc').classList.add('hidden');
      const priv = store.isPrivate(Number($('mAct')?.value));
      $('mVisWrap').classList.toggle('hidden', priv);
      $('mPrivHint').classList.toggle('hidden', !priv);
      paintNoteRule();
    };
    /* A7: the association may require a note on one-off changes (not on cancellations, congés, absences or Privé) */
    const noteRequired = () => !template && rules.noteRequired && ['active', 'recup'].includes(modal.el.querySelector('input[name=mSt]:checked')?.value || 'active')
      && !store.isPrivate(Number($('mAct')?.value));
    const paintNoteRule = () => $('mNoteReq')?.classList.toggle('hidden', !noteRequired());
    $('mNewLocBtn')?.addEventListener('click', () => { $('mNewLoc').classList.toggle('hidden'); $('mNewLocName').focus(); });
    $('mNewLocOk')?.addEventListener('click', async () => {
      const name = $('mNewLocName').value.trim(); if (!name) return;
      try {
        const loc = await this.api.post('/locations', { name, color: $('mNewLocColor').value });
        await this.onChanged({ refreshMeta: true, keepModal: true });
        const o = document.createElement('option'); o.value = loc.id; o.textContent = loc.name; $('mLoc').appendChild(o); $('mLoc').value = String(loc.id);
        $('mNewLoc').classList.add('hidden'); $('mNewLocName').value = ''; refreshActivity(); toast('Lieu créé', 'success');
      } catch (e) { showErr(e instanceof NetworkError ? 'Serveur injoignable : le lieu n\'a pas été créé.' : e.message); }
    });
    $('mAct')?.addEventListener('change', () => { const a = acts.find((x) => String(StateManager.aid(x)) === $('mAct').value); if (a?.defaultLocationId) $('mLoc').value = a.defaultLocationId; refreshActivity(); });
    $('mLoc').addEventListener('change', refreshActivity);
    refreshActivity();

    $('mDefLocBtn')?.addEventListener('click', async () => {
      try { await this.api.put(`/me/activities/${$('mAct').value}`, { defaultLocationId: Number($('mLoc').value) }); await this.onChanged({ refreshMeta: true, keepModal: true }); $('mDefLoc').classList.add('hidden'); toast('Lieu par défaut enregistré', 'success'); }
      catch (e) { showErr(e.message); }
    });
    const statusNow = () => modal.el.querySelector('input[name=mSt]:checked')?.value || 'active';
    const paintStatus = () => {
      const cur = statusNow();
      const tone = { active: 'border-indigo-300 bg-indigo-50 text-indigo-800', recup: 'border-sky-300 bg-sky-50 text-sky-800', conge: 'border-emerald-300 bg-emerald-50 text-emerald-800', absence: 'border-slate-400 bg-slate-100 text-slate-800' };
      modal.el.querySelectorAll('[data-st]').forEach((l) => { l.className = `flex items-center justify-center gap-1.5 p-2 rounded-xl border text-xs font-semibold cursor-pointer ${l.dataset.st === cur ? tone[cur] : 'border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100'}`; });
      $('mAbsWrap')?.classList.toggle('hidden', cur !== 'absence');
      const t = cur === 'absence' ? store.absenceType(Number($('mAbsType')?.value)) : null;
      if ($('mStatusHint')) $('mStatusHint').textContent = t ? `${t.name} : pas de travail ce jour-là, heures ${t.counted ? 'comptées' : 'non comptées'}${t.showDetail ? '' : ' ; les collègues voient seulement « Absent »'}.` : STATUS_HINT[cur];
      if (!template) $('mBadge').textContent = badgeFor(cur);
      paintNoteRule();
    };
    $('mAbsType')?.addEventListener('change', () => paintStatus());
    modal.el.querySelectorAll('input[name=mSt]').forEach((r) => r.addEventListener('change', paintStatus));
    if ($('mStatus')) paintStatus();
    modal.el.querySelectorAll('input[name=mRec]').forEach((r) => r.addEventListener('change', () => { $('mBadge').textContent = r.value === 'weekly' ? 'Hebdomadaire' : 'Bi-hebdomadaire'; }));
    $('mCancel').addEventListener('click', () => modal.close());

    /* error → helpful message; the form is never cleared */
    const fail = (e) => {
      if (e instanceof NetworkError) return showErr('Le serveur est injoignable : votre saisie est conservée, réessayez dès que la connexion est rétablie.');
      showErr(e.message || 'Erreur inattendue.');
    };

    const done = async (res, msg) => {
      modal.close();
      await this.onChanged({ result: res });
      toast(msg, 'success');
    };
    const common = { api: this.api, userId, selfId: self, appMode, item, date: ctx.date, parity: ctx.parity || parityOf(ctx.date), periodId: ctx.period?.id ?? null };
    $('mSwap')?.addEventListener('click', () => { modal.close(); this.onSwap?.(ctx.date); });

    $('mSave')?.addEventListener('click', async () => {
      err.classList.add('hidden');
      const start = $('mStart').value, end = $('mEnd').value;
      if (timeToMinutes(end) <= timeToMinutes(start)) return showErr('L\'heure de fin doit être après l\'heure de début.');
      if (!$('mAct')) return;
      const fields = { start, end, activityId: Number($('mAct').value), locationId: Number($('mLoc').value), comment: $('mComment').value.trim(), status: statusNow(),
        commentVisibility: store.isPrivate(Number($('mAct').value)) ? 'private' : $('mVis').value };
      if (fields.status === 'absence') fields.absenceTypeId = Number($('mAbsType').value);
      if (noteRequired() && !fields.comment) { $('mComment').focus(); return showErr('Un commentaire est obligatoire pour une modification ponctuelle (règle de l\'association).'); }
      if (template) {
        fields.dayOfWeek = Number($('mDay').value); fields.recurrence = modal.el.querySelector('input[name=mRec]:checked')?.value;
        // start / end dates: an empty field = open; sent only when they differ from what the slot has (or would get)
        const vf = $('mValidFrom'), vt = $('mValidTo');
        const from = vf.value.trim() ? readDate(vf) : null, to = vt.value.trim() ? readDate(vt) : null;
        if ((vf.value.trim() && !from) || (vt.value.trim() && !to)) return showErr('Date invalide : écrivez-la sous la forme jj/mm/aaaa, par exemple 09/11/2026.');
        if (from && to && to < from) return showErr('La date de fin précède la date de début.');
        if (from !== (item ? item.validFrom ?? null : effective)) fields.validFrom = from;
        if (to !== (item?.validTo ?? null)) fields.validTo = to;
      } else fields.date = readDate($('mDay'));
      if (!template && !fields.date) return showErr('Date invalide : écrivez-la sous la forme jj/mm/aaaa, par exemple 09/11/2026.');
      const btn = $('mSave'); btn.disabled = true;
      try {
        const res = await saveEvent({ ...common, fields });
        if (res === null) { btn.disabled = false; return; }          // declined to change past days: nothing saved
        const eff = res?.effectiveFrom;
        await done(res, template && eff ? `Enregistré — à partir du ${frShort(eff)}` : 'Enregistré');
      } catch (e) { btn.disabled = false; fail(e); }
    });

    $('mCancelDay')?.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: 'Confirmation requise', message: `Annuler ce créneau le ${frShort(ctx.date)} ? Ses heures ne seront plus comptées ce jour-là (le créneau habituel n'est pas rétabli).`, confirmLabel: 'Confirmer', danger: true }))) return;
      try { const res = await this.api.put(`/events/${item.eventId}`, { status: 'cancelled' }); await done(res, 'Créneau annulé pour ce jour-là'); } catch (e) { fail(e); }
    });
    $('mDelete')?.addEventListener('click', async () => {
      const text = isCancelled ? 'Rétablir ce créneau pour ce jour-là ?'
        : replacing ? `Annuler ce créneau uniquement le ${frShort(ctx.date)} ? Ses heures ne seront plus comptées ce jour-là.`
        : template ? `Mettre fin à ce créneau à partir du ${frLong(effective)} ?${pastWeek ? '' : ' Le passé n\'est pas modifié.'}`
        : 'Supprimer cette saisie ?';
      // a past week: the server's own confirmation (PAST_CONFIRM, with the days concerned) replaces this one
      if (!(template && pastWeek) && !(await confirmDialog({ title: 'Confirmation requise', message: text, confirmLabel: 'Confirmer', danger: !isCancelled }))) return;
      try {
        const res = await deleteEvent(common);
        if (res === null) return;
        await done(res, isCancelled ? 'Créneau rétabli' : 'Modification enregistrée');
      }
      catch (e) { fail(e); }
    });
    return modal;
  }

  /**
   * « Congés / absence » : every worked slot planned between two dates becomes a congé or an absence of the chosen
   * type, for whole days or only mornings / afternoons (cut at 13:00, a slot across it is split). One journal entry.
   * ctx: { from, to }  (defaults: the Monday–Friday of the week on screen)
   */
  openLeave(ctx) {
    const { store } = this;
    const userId = store.state.targetUserId, self = store.state.user.id, emp = store.employee(userId);
    const types = store.absenceTypes, cut = store.rules.halfDayCut || '13:00';
    const modal = openModal({ width: 'max-w-md', html: `
      <div class="px-6 py-4 border-b border-slate-100"><h3 id="modalTitle" class="font-bold text-slate-800 text-base"><i class="fa-solid fa-umbrella-beach text-emerald-600 mr-2"></i>Congés ou absence</h3>
        <p class="text-[0.6875rem] text-slate-500">${userId !== self ? esc(emp?.name || '') : 'Votre planning'}</p></div>
      <div class="p-6 space-y-4">
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="lvKind">Type</label>
          <select id="lvKind" class="${sel}"><option value="conge">Congé (heures comptées)</option>${types.map((t) => `<option value="${t.id}">${esc(t.name)} (heures ${t.counted ? 'comptées' : 'non comptées'})</option>`).join('')}</select></div>
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="lvFrom">Du</label>${dateField('lvFrom', ctx.from, { cls: sel })}</div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="lvTo">Au (inclus)</label>${dateField('lvTo', ctx.to, { cls: sel })}</div></div>
        <fieldset><legend class="block text-xs font-semibold text-slate-600 mb-1">Chaque jour</legend>
          <div class="grid grid-cols-3 gap-1.5 text-xs font-semibold">${[['day', 'Journée entière'], ['am', `Matin (avant ${cut})`], ['pm', `Après-midi (dès ${cut})`]].map(([v, l], i) => `<label class="flex items-center gap-1.5 p-2 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer has-[:checked]:border-emerald-300 has-[:checked]:bg-emerald-50 has-[:checked]:text-emerald-800"><input type="radio" name="lvPart" value="${v}" ${i === 0 ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></fieldset>
        <div><label class="block text-xs font-semibold text-slate-600 mb-1" for="lvComment">Commentaire (facultatif)</label><input id="lvComment" maxlength="500" class="${sel}" placeholder="ex. congés d'été"></div>
        <div id="lvHint" class="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl p-3 text-xs"></div>
        <div id="lvError" class="hidden text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2" role="alert"></div>
      </div>
      <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex justify-end space-x-2 rounded-b-2xl">
        <button type="button" id="lvCancel" class="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg">Fermer</button>
        <button type="button" id="lvSave" data-write data-primary title="Entrée" class="px-5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 rounded-lg shadow-md">Enregistrer</button></div>` });
    const $ = (id) => modal.el.querySelector('#' + id);
    const showErr = (m) => { $('lvError').textContent = m; $('lvError').classList.remove('hidden'); };
    const hint = () => {
      const k = $('lvKind').value, t = k === 'conge' ? null : store.absenceType(Number(k));
      $('lvHint').innerHTML = k === 'conge'
        ? 'Les créneaux <b>travaillés</b> prévus passent en <b>congé</b> : ils restent affichés, personne ne travaille, et <b>leurs heures sont comptées</b>.'
        : `Les créneaux <b>travaillés</b> prévus passent en <b>${esc(t.name)}</b> : heures <b>${t.counted ? 'comptées' : 'non comptées'}</b>${t.showDetail ? '' : ', et les collègues voient seulement « Absent »'}.`;
      $('lvHint').innerHTML += ' Les jours fériés et les créneaux « Privé » ne changent pas. Une seule ligne dans l\'historique : tout s\'annule en un clic.';
    };
    $('lvKind').addEventListener('change', hint); hint();
    $('lvCancel').addEventListener('click', () => modal.close());
    $('lvSave').addEventListener('click', async () => {
      $('lvError').classList.add('hidden');
      const from = readDate($('lvFrom')), to = readDate($('lvTo'));
      if (!from || !to) return showErr('Date invalide : écrivez les deux dates sous la forme jj/mm/aaaa, par exemple 09/11/2026.');
      if (to < from) return showErr('La date de fin doit être après la date de début.');
      const k = $('lvKind').value, part = modal.el.querySelector('input[name=lvPart]:checked').value;
      const body = { ...(userId !== self ? { userId } : {}), from, to, part, comment: $('lvComment').value.trim(), ...(k === 'conge' ? { kind: 'conge' } : { kind: 'absence', absenceTypeId: Number(k) }) };
      const btn = $('lvSave'); btn.disabled = true;
      try {
        const res = await this.api.post('/leave', body);
        modal.close();
        await this.onChanged({ result: res });
        toast(`${k === 'conge' ? 'Congés posés' : 'Absence enregistrée'} : ${res.count} créneau${res.count > 1 ? 'x' : ''}`, 'success');
      } catch (e) {
        btn.disabled = false;
        showErr(e instanceof NetworkError ? 'Le serveur est injoignable : rien n\'a été enregistré.' : e.message);
      }
    });
    return modal;
  }
}
