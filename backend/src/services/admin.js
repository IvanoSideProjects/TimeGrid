// Administration: accounts, employers (activities), locations, and each employee's list of employers.
// Everything here is admin-only (routes enforce it). Nothing is ever hard-deleted: things are archived with
// is_active = 0 so history stays readable. Account operations are logged for information (never undoable);
// employee-list changes are journalled and CAN be undone.
import { ChangeSet, logInfo } from '../db/changeset.js';
import { hashPassword, checkNewPassword, generateTemporaryPassword } from '../auth/password.js';
import { destroyUserSessions } from '../auth/sessions.js';
import { asObject, str, int, bool, oneOf, color as vColor } from '../lib/validate.js';
import { conflict, notFound, unprocessable } from '../lib/errors.js';

const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{1,39}$/;

const sqliteErr = (e) => String(e?.message ?? e);
const isUnique = (e) => /UNIQUE constraint failed/i.test(sqliteErr(e));

// ---- users --------------------------------------------------------------------------------

export function listUsers(db) {
  return db.all(
    `SELECT v.id, v.login, v.name, v.role, v.coemployeur_activity_id AS activityId, v.color, v.is_active AS isActive,
            v.must_change_password AS mustChangePassword, v.last_login_at AS lastLoginAt,
            (SELECT count(*) FROM user_activities ua JOIN activities a ON a.id = ua.activity_id
              WHERE ua.user_id = v.id AND ua.is_active = 1 AND a.is_private = 0) AS activityCount
       FROM v_users v ORDER BY v.role = 'coemployeur', v.name COLLATE NOCASE, v.id`)
    .map((u) => ({ ...u, isActive: !!u.isActive, mustChangePassword: !!u.mustChangePassword }));
}

function publicUser(db, id) {
  return listUsers(db).find((u) => u.id === id);
}

function activeAdminCount(db) {
  return db.get("SELECT count(*) AS n FROM users WHERE role = 'admin' AND is_active = 1").n;
}

export async function createUser(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const login = str(body.login, 'login', { min: 2, max: 40 }).toLowerCase();
  if (!LOGIN_RE.test(login)) throw unprocessable('INVALID_FIELD', 'L\'identifiant ne peut contenir que des lettres minuscules, chiffres, point, tiret et souligné.', { field: 'login' });
  const role = oneOf(body.role ?? 'user', 'role', ['user', 'admin', 'coemployeur']);
  const colorV = vColor(body.color ?? '#6366f1', 'color');
  let displayName = null, activityId = null;
  if (role === 'coemployeur') {
    activityId = int(body.activityId, 'activityId');
    if (!db.get('SELECT 1 AS x FROM activities WHERE id = ?', activityId)) throw unprocessable('UNKNOWN_ACTIVITY', 'Activité inconnue.');
  } else {
    displayName = str(body.name, 'name', { min: 1, max: 80 });
  }
  const provided = body.password !== undefined;
  const password = provided ? body.password : generateTemporaryPassword();
  if (provided) checkNewPassword(password, login);
  const hash = await hashPassword(password);

  const id = db.tx(() => {
    let newId;
    try {
      newId = db.run(
        `INSERT INTO users (login, display_name, role, coemployeur_activity_id, password_hash, must_change_password, color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`, login, displayName, role, activityId, hash, colorV, ctx.nowIso(), ctx.nowIso()).lastInsertRowid;
    } catch (e) {
      if (/activite Prive/.test(sqliteErr(e))) throw unprocessable('PRIVATE_ACTIVITY', 'L\'activité « Privé » ne peut pas avoir de compte co-employeur.');
      if (/uq_users_coemployeur_activity/.test(sqliteErr(e)) || (isUnique(e) && /coemployeur_activity_id/.test(sqliteErr(e)))) {
        throw conflict('COEMPLOYEUR_EXISTS', 'Cette structure a déjà un compte co-employeur.');
      }
      if (isUnique(e)) throw conflict('LOGIN_TAKEN', 'Cet identifiant est déjà utilisé.');
      throw e;
    }
    const label = db.get('SELECT name FROM v_users WHERE id = ?', newId).name;
    logInfo(db, { actor, action: 'user.create', targetUserId: newId, nowIso: ctx.nowIso(),
      summary: `Compte créé : ${label} (${login}, ${role === 'coemployeur' ? 'co-employeur' : role === 'admin' ? 'administrateur' : 'utilisateur'})` });
    return newId;
  });
  // The temporary password is shown ONCE, to the admin, and must be changed at first login.
  return { user: publicUser(db, id), temporaryPassword: provided ? undefined : password };
}

export async function updateUser(db, ctx, actor, id, rawBody) {
  const body = asObject(rawBody);
  const u = db.get('SELECT * FROM users WHERE id = ?', id);
  if (!u) throw notFound('Compte introuvable.');
  const patch = {}, notes = [];

  if (body.name !== undefined) {
    if (u.role === 'coemployeur') throw unprocessable('NAME_FROM_ACTIVITY', 'Un compte co-employeur porte le nom de son activité : renommez l\'activité.');
    patch.display_name = str(body.name, 'name', { min: 1, max: 80 }); notes.push('nom');
  }
  let activityColor;
  if (body.color !== undefined) {
    // A co-employeur's colour IS its employer's colour (v_users): change it there, so both stay identical.
    if (u.role === 'coemployeur') activityColor = vColor(body.color, 'color');
    else patch.color = vColor(body.color, 'color');
    notes.push('couleur');
  }
  if (body.role !== undefined) {
    const role = oneOf(body.role, 'role', ['user', 'admin']);
    if (u.role === 'coemployeur') throw unprocessable('ROLE_LOCKED', 'Le rôle d\'un compte co-employeur ne peut pas être changé : créez un autre compte.');
    if (role !== u.role) {
      if (u.role === 'admin' && u.is_active && activeAdminCount(db) <= 1) throw conflict('LAST_ADMIN', 'Il doit rester au moins un administrateur actif.');
      patch.role = role; notes.push(`rôle → ${role === 'admin' ? 'administrateur' : 'utilisateur'}`);
    }
  }
  if (body.isActive !== undefined) {
    const active = bool(body.isActive, 'isActive');
    if (!active && u.role === 'admin' && u.is_active && activeAdminCount(db) <= 1) throw conflict('LAST_ADMIN', 'Il doit rester au moins un administrateur actif.');
    if (!active && id === actor.id) throw conflict('SELF_DEACTIVATION', 'Vous ne pouvez pas désactiver votre propre compte.');
    if (active !== !!u.is_active) { patch.is_active = active ? 1 : 0; notes.push(active ? 'réactivé' : 'désactivé'); }
  }
  let temporaryPassword;
  if (body.resetPassword === true) {
    temporaryPassword = generateTemporaryPassword();
    patch.password_hash = await hashPassword(temporaryPassword);
    patch.must_change_password = 1; notes.push('mot de passe réinitialisé');
  }
  if (Object.keys(patch).length === 0 && activityColor === undefined) return { user: publicUser(db, id) };

  db.tx(() => {
    const keys = Object.keys(patch);
    if (activityColor !== undefined) db.run('UPDATE activities SET color = ? WHERE id = ?', activityColor, u.coemployeur_activity_id);
    try {
      if (keys.length) db.run(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => patch[k]), ctx.nowIso(), id);
    } catch (e) {
      if (/trg_users_role_guard|liste d'activites/.test(sqliteErr(e))) throw unprocessable('ROLE_LOCKED', 'Changement de rôle impossible pour ce compte.');
      throw e;
    }
    if (patch.is_active === 0 || patch.password_hash) destroyUserSessions(db, id);
    const label = db.get('SELECT name FROM v_users WHERE id = ?', id).name;
    logInfo(db, { actor, action: 'user.update', targetUserId: id, nowIso: ctx.nowIso(), summary: `Compte modifié : ${label} (${notes.join(', ')})` });
  });
  return { user: publicUser(db, id), temporaryPassword };
}

// ---- activities & locations -----------------------------------------------------------------

export function listActivities(db) {
  return db.all('SELECT id, name, color, default_location_id AS defaultLocationId, is_active AS isActive, is_private AS isPrivate FROM activities ORDER BY is_private, name COLLATE NOCASE')
    .map((a) => ({ ...a, isActive: !!a.isActive, isPrivate: !!a.isPrivate }));
}

export function listLocations(db) {
  return db.all('SELECT id, name, color, is_active AS isActive FROM locations ORDER BY id').map((l) => ({ ...l, isActive: !!l.isActive }));
}

function checkLocationRef(db, id) {
  if (id != null && !db.get('SELECT 1 AS x FROM locations WHERE id = ?', id)) throw unprocessable('UNKNOWN_LOCATION', 'Lieu inconnu.');
}

export function createActivity(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const name = str(body.name, 'name', { min: 1, max: 80 });
  const loc = body.defaultLocationId ?? null;
  checkLocationRef(db, loc);
  const col = vColor(body.color ?? '#6366f1', 'color');
  return db.tx(() => {
    let id;
    try { id = db.run('INSERT INTO activities (name, color, default_location_id, created_at) VALUES (?, ?, ?, ?)', name, col, loc, ctx.nowIso()).lastInsertRowid; }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Une activité porte déjà ce nom.'); throw e; }
    logInfo(db, { actor, action: 'activity.create', nowIso: ctx.nowIso(), summary: `Activité créée : ${name}` });
    return listActivities(db).find((a) => a.id === id);
  });
}

export function updateActivity(db, ctx, actor, id, rawBody) {
  const body = asObject(rawBody);
  const a = db.get('SELECT * FROM activities WHERE id = ?', id);
  if (!a) throw notFound('Activité introuvable.');
  if (a.is_private && (body.name !== undefined || body.isActive !== undefined || body.defaultLocationId !== undefined)) {
    throw unprocessable('PRIVATE_ACTIVITY', 'L\'activité « Privé » est intégrée à l\'application : seule sa couleur se change.');
  }
  const patch = {}, notes = [];
  if (body.name !== undefined) { patch.name = str(body.name, 'name', { min: 1, max: 80 }); notes.push(`renommée « ${a.name} » → « ${patch.name} »`); }
  if (body.color !== undefined) { patch.color = vColor(body.color, 'color'); notes.push('couleur'); }
  if (body.defaultLocationId !== undefined) { checkLocationRef(db, body.defaultLocationId); patch.default_location_id = body.defaultLocationId; notes.push('lieu par défaut'); }
  if (body.isActive !== undefined) { patch.is_active = bool(body.isActive, 'isActive') ? 1 : 0; notes.push(patch.is_active ? 'réactivée' : 'archivée'); }
  if (Object.keys(patch).length === 0) return listActivities(db).find((x) => x.id === id);
  return db.tx(() => {
    const keys = Object.keys(patch);
    try { db.run(`UPDATE activities SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => patch[k]), id); }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Une activité porte déjà ce nom.'); throw e; }
    logInfo(db, { actor, action: 'activity.update', nowIso: ctx.nowIso(), summary: `Activité ${a.name} : ${notes.join(', ')}` });
    return listActivities(db).find((x) => x.id === id);
  });
}

export function createLocation(db, ctx, actor, rawBody) {
  const body = asObject(rawBody);
  const name = str(body.name, 'name', { min: 1, max: 60 });
  const col = vColor(body.color ?? '#6b7280', 'color');
  return db.tx(() => {
    let id;
    try { id = db.run('INSERT INTO locations (name, color, created_at) VALUES (?, ?, ?)', name, col, ctx.nowIso()).lastInsertRowid; }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Un lieu porte déjà ce nom.'); throw e; }
    logInfo(db, { actor, action: 'location.create', nowIso: ctx.nowIso(), summary: `Lieu créé : ${name}` });
    return listLocations(db).find((l) => l.id === id);
  });
}

export function updateLocation(db, ctx, actor, id, rawBody) {
  const body = asObject(rawBody);
  const l = db.get('SELECT * FROM locations WHERE id = ?', id);
  if (!l) throw notFound('Lieu introuvable.');
  const patch = {}, notes = [];
  if (body.name !== undefined) { patch.name = str(body.name, 'name', { min: 1, max: 60 }); notes.push(`renommé « ${l.name} » → « ${patch.name} »`); }
  if (body.color !== undefined) { patch.color = vColor(body.color, 'color'); notes.push('couleur'); }
  if (body.isActive !== undefined) { patch.is_active = bool(body.isActive, 'isActive') ? 1 : 0; notes.push(patch.is_active ? 'réactivé' : 'archivé'); }
  if (Object.keys(patch).length === 0) return listLocations(db).find((x) => x.id === id);
  return db.tx(() => {
    const keys = Object.keys(patch);
    try { db.run(`UPDATE locations SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => patch[k]), id); }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Un lieu porte déjà ce nom.'); throw e; }
    logInfo(db, { actor, action: 'location.update', nowIso: ctx.nowIso(), summary: `Lieu ${l.name} : ${notes.join(', ')}` });
    return listLocations(db).find((x) => x.id === id);
  });
}

// ---- each employee's list of employers --------------------------------------------------------

/** An employee's list of employers. « Privé » (always there, never edited by an admin) only when asked for. */
export function getUserList(db, userId, { includePrivate = false } = {}) {
  return db.all(
    `SELECT ua.activity_id AS activityId, a.name, a.color, ua.default_location_id AS defaultLocationId,
            ua.sort_order AS sortOrder, ua.is_active AS isActive, a.is_private AS isPrivate
       FROM user_activities ua JOIN activities a ON a.id = ua.activity_id
      WHERE ua.user_id = ? ${includePrivate ? '' : 'AND a.is_private = 0'}
      ORDER BY a.is_private, ua.sort_order, a.name COLLATE NOCASE`, userId)
    .map((r) => ({ ...r, isActive: !!r.isActive, isPrivate: !!r.isPrivate }));
}

function requireEmployee(db, userId) {
  const u = db.get('SELECT id, role FROM users WHERE id = ?', userId);
  if (!u) throw notFound('Compte introuvable.');
  if (u.role === 'coemployeur') throw unprocessable('NO_LIST_FOR_COEMPLOYEUR', 'Un compte co-employeur n\'a pas de liste d\'activités.');
  return u;
}

/**
 * Replaces the employee's list with `items` (ordered). Removing an employer ARCHIVES the link when the
 * employee has timetable entries for it (history stays valid) and deletes it otherwise.
 * Journalled as one action, so a mistake in the list can be undone from the history.
 */
export function setUserList(db, ctx, actor, userId, rawBody) {
  requireEmployee(db, userId);
  const body = asObject(rawBody);
  if (!Array.isArray(body.items)) throw unprocessable('INVALID_FIELD', 'Le champ « items » doit être une liste.', { field: 'items' });
  if (body.items.length > 100) throw unprocessable('INVALID_FIELD', 'Liste trop longue.', { field: 'items' });

  const wanted = new Map();
  const privateId = db.get('SELECT id FROM activities WHERE is_private = 1')?.id ?? null;
  body.items.forEach((raw, i) => {
    const it = asObject(raw, 'élément de liste');
    const activityId = int(it.activityId, 'activityId');
    if (activityId === privateId) return;                         // « Privé » is always there and never edited here
    if (wanted.has(activityId)) throw unprocessable('DUPLICATE_ACTIVITY', 'Une activité apparaît deux fois dans la liste.');
    if (!db.get('SELECT 1 AS x FROM activities WHERE id = ?', activityId)) throw unprocessable('UNKNOWN_ACTIVITY', 'Activité inconnue.');
    if (it.defaultLocationId != null) checkLocationRef(db, it.defaultLocationId);
    wanted.set(activityId, {
      activityId, order: i,
      defaultLocationId: it.defaultLocationId,
      isActive: it.isActive !== undefined ? bool(it.isActive, 'isActive') : true,
    });
  });

  return db.tx(() => {
    const cs = new ChangeSet(db, { actor, action: 'list.update', targetUserId: userId, nowIso: ctx.nowIso() });
    const current = new Map(db.all('SELECT * FROM user_activities WHERE user_id = ?', userId).map((r) => [r.activity_id, r]));
    const name = (id) => db.get('SELECT name FROM activities WHERE id = ?', id).name;
    const added = [], removed = [], archived = [], restored = [];

    for (const [activityId, w] of wanted) {
      const cur = current.get(activityId);
      if (!cur) {
        try {
          cs.insert('user_activities', {
            user_id: userId, activity_id: activityId,
            default_location_id: w.defaultLocationId ?? null, sort_order: w.order, is_active: w.isActive ? 1 : 0 });
        } catch (e) { if (/liste d'activites/.test(sqliteErr(e))) throw unprocessable('NO_LIST_FOR_COEMPLOYEUR', 'Un compte co-employeur n\'a pas de liste d\'activités.'); throw e; }
        added.push(name(activityId));
      } else {
        const patch = { sort_order: w.order, is_active: w.isActive ? 1 : 0 };
        if (w.defaultLocationId !== undefined) patch.default_location_id = w.defaultLocationId;
        if (!cur.is_active && w.isActive) restored.push(name(activityId));
        if (cur.is_active && !w.isActive) archived.push(name(activityId));
        cs.update('user_activities', { user_id: userId, activity_id: activityId }, patch);
      }
    }
    for (const [activityId, cur] of current) {
      if (wanted.has(activityId) || activityId === privateId) continue;
      const used = db.get('SELECT 1 AS x FROM events WHERE user_id = ? AND activity_id = ? LIMIT 1', userId, activityId);
      if (used) {
        if (cur.is_active) { cs.update('user_activities', { user_id: userId, activity_id: activityId }, { is_active: 0 }); archived.push(name(activityId)); }
      } else {
        cs.delete('user_activities', { user_id: userId, activity_id: activityId });
        removed.push(name(activityId));
      }
    }

    const parts = [];
    if (added.length) parts.push(`ajout ${added.join(', ')}`);
    if (restored.length) parts.push(`réactivation ${restored.join(', ')}`);
    if (archived.length) parts.push(`archivage ${archived.join(', ')}`);
    if (removed.length) parts.push(`retrait ${removed.join(', ')}`);
    const who = db.get('SELECT name FROM v_users WHERE id = ?', userId).name;
    const auditId = cs.commit(`Liste de co-employeurs de ${who} modifiée : ${parts.length ? parts.join(' ; ') : 'ordre'}`);

    // Warn about archived employers that still have recurring slots running today or later.
    const today = ctx.today();
    const warnings = archived.concat(removed).length === 0 ? [] : db.all(
      `SELECT e.activity_id AS activityId, a.name, count(*) AS recurringSlots
         FROM events e JOIN activities a ON a.id = e.activity_id
         JOIN user_activities ua ON ua.user_id = e.user_id AND ua.activity_id = e.activity_id AND ua.is_active = 0
        WHERE e.user_id = ? AND e.mode <> 'ponctual' AND (e.valid_to IS NULL OR e.valid_to >= ?)
        GROUP BY e.activity_id`, userId, today);
    return { items: getUserList(db, userId), auditId, warnings };
  });
}

// ---- self-service preference (default place per employer): cosmetic, not journalled -----------
// Colours are no longer personal: each employer has ONE colour, set by an administrator.

export function updateOwnActivityPrefs(db, userId, activityId, rawBody) {
  const body = asObject(rawBody);
  const link = db.get('SELECT 1 AS x FROM user_activities WHERE user_id = ? AND activity_id = ?', userId, activityId);
  if (!link) throw notFound('Cette activité ne fait pas partie de votre liste.');
  if (body.defaultLocationId !== undefined) {
    checkLocationRef(db, body.defaultLocationId);
    db.run('UPDATE user_activities SET default_location_id = ? WHERE user_id = ? AND activity_id = ?', body.defaultLocationId, userId, activityId);
  }
  return getUserList(db, userId, { includePrivate: true }).find((r) => r.activityId === activityId);
}

// ---- absence types (A3): set by an administrator, never deleted (archived) -------------------------

export function listAbsenceTypes(db) {
  return db.all('SELECT id, name, color, counted, show_detail AS showDetail, sort_order AS sortOrder, is_active AS isActive FROM absence_types ORDER BY sort_order, name COLLATE NOCASE')
    .map((t) => ({ ...t, counted: !!t.counted, showDetail: !!t.showDetail, isActive: !!t.isActive }));
}

function readAbsenceTypeBody(body, existing) {
  const out = {}, notes = [];
  if (body.name !== undefined || !existing) { out.name = str(body.name, 'name', { min: 1, max: 40 }); if (existing) notes.push(`renommé « ${existing.name} » → « ${out.name} »`); }
  if (body.color !== undefined) { out.color = vColor(body.color, 'color'); notes.push('couleur'); }
  if (body.counted !== undefined) { out.counted = bool(body.counted, 'counted') ? 1 : 0; notes.push(out.counted ? 'heures comptées' : 'heures non comptées'); }
  if (body.showDetail !== undefined) { out.show_detail = bool(body.showDetail, 'showDetail') ? 1 : 0; notes.push(out.show_detail ? 'type visible' : 'affiché « Absent »'); }
  if (body.sortOrder !== undefined) out.sort_order = int(body.sortOrder, 'sortOrder', { min: 0, max: 1000 });
  if (body.isActive !== undefined) { out.is_active = bool(body.isActive, 'isActive') ? 1 : 0; notes.push(out.is_active ? 'réactivé' : 'archivé'); }
  return { out, notes };
}

export function createAbsenceType(db, ctx, actor, rawBody) {
  const { out } = readAbsenceTypeBody(asObject(rawBody), null);
  return db.tx(() => {
    const k = Object.keys(out);
    let id;
    try { id = db.run(`INSERT INTO absence_types (${k.join(', ')}, created_at) VALUES (${k.map(() => '?').join(', ')}, ?)`, ...k.map((c) => out[c]), ctx.nowIso()).lastInsertRowid; }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Un type d\'absence porte déjà ce nom.'); throw e; }
    logInfo(db, { actor, action: 'absencetype.create', nowIso: ctx.nowIso(), summary: `Type d'absence créé : ${out.name}` });
    return listAbsenceTypes(db).find((t) => t.id === id);
  });
}

export function updateAbsenceType(db, ctx, actor, id, rawBody) {
  const t = db.get('SELECT * FROM absence_types WHERE id = ?', id);
  if (!t) throw notFound('Type d\'absence introuvable.');
  const body = asObject(rawBody);
  const { out, notes } = readAbsenceTypeBody(body, t);
  if (Object.keys(out).length === 0) return listAbsenceTypes(db).find((x) => x.id === id);
  return db.tx(() => {
    if (out.counted !== undefined && out.counted !== t.counted && body.confirmRecalc !== true) {
      const usage = db.get(`SELECT count(*) AS entries,
        count(CASE WHEN specific_date < ? THEN 1 END) AS pastEntries
        FROM events WHERE absence_type_id = ?`, ctx.today(), id);
      if (usage.entries > 0) {
        throw conflict('CONFIRM_REQUIRED',
          `Ce changement recalcule les heures de toutes les entrées qui utilisent ce type d'absence : ${usage.entries} entrée${usage.entries > 1 ? 's' : ''}, dont ${usage.pastEntries} avant aujourd'hui. Les soldes passés changeront. Confirmer ?`);
      }
    }
    const k = Object.keys(out);
    try { db.run(`UPDATE absence_types SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...k.map((c) => out[c]), id); }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Un type d\'absence porte déjà ce nom.'); throw e; }
    logInfo(db, { actor, action: 'absencetype.update', nowIso: ctx.nowIso(), summary: `Type d'absence ${t.name} : ${notes.join(', ') || 'ordre'}` });
    return listAbsenceTypes(db).find((x) => x.id === id);
  });
}

// ---- groups: named sets of accounts, used for visibility (notes, timetables) and by the Vue Globale -----

export function listGroups(db) {
  const members = new Map();
  for (const m of db.all('SELECT group_id, user_id FROM group_members ORDER BY user_id')) {
    if (!members.has(m.group_id)) members.set(m.group_id, []);
    members.get(m.group_id).push(m.user_id);
  }
  return db.all('SELECT id, name, color, schedule_level AS scheduleLevel FROM groups ORDER BY name COLLATE NOCASE')
    .map((g) => ({ ...g, memberIds: members.get(g.id) ?? [] }));
}

const LEVEL_WORDS = { full: 'voit le planning complet', busy: 'voit « Indisponible » seulement', none: 'ne voit pas le planning des autres' };

function readGroupBody(db, body, existing) {
  const out = {}, notes = [];
  if (body.name !== undefined || !existing) { out.name = str(body.name, 'name', { min: 1, max: 60 }); if (existing && out.name !== existing.name) notes.push(`renommé « ${existing.name} » → « ${out.name} »`); }
  if (body.color !== undefined) { out.color = vColor(body.color, 'color'); notes.push('couleur'); }
  if (body.scheduleLevel !== undefined) {
    out.schedule_level = body.scheduleLevel === null ? null : oneOf(body.scheduleLevel, 'scheduleLevel', ['full', 'busy', 'none']);
    notes.push(out.schedule_level ? `visibilité : ${LEVEL_WORDS[out.schedule_level]}` : 'visibilité : règle par défaut');
  }
  let memberIds;
  if (body.memberIds !== undefined) {
    if (!Array.isArray(body.memberIds) || body.memberIds.length > 500) throw unprocessable('INVALID_FIELD', 'Le champ « memberIds » doit être une liste.', { field: 'memberIds' });
    memberIds = [...new Set(body.memberIds.map((v) => int(v, 'memberIds')))];
    for (const uid of memberIds) if (!db.get('SELECT 1 AS x FROM users WHERE id = ?', uid)) throw unprocessable('UNKNOWN_USER', 'Un des membres n\'existe pas.');
    notes.push(`${memberIds.length} membre${memberIds.length > 1 ? 's' : ''}`);
  }
  return { out, notes, memberIds };
}

export function createGroup(db, ctx, actor, rawBody) {
  const { out, memberIds = [] } = readGroupBody(db, asObject(rawBody), null);
  return db.tx(() => {
    const k = Object.keys(out);
    let id;
    try { id = db.run(`INSERT INTO groups (${k.join(', ')}, created_at) VALUES (${k.map(() => '?').join(', ')}, ?)`, ...k.map((c) => out[c]), ctx.nowIso()).lastInsertRowid; }
    catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Un groupe porte déjà ce nom.'); throw e; }
    for (const uid of memberIds) db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', id, uid);
    logInfo(db, { actor, action: 'group.create', nowIso: ctx.nowIso(), summary: `Groupe créé : ${out.name} (${memberIds.length} membre${memberIds.length > 1 ? 's' : ''})` });
    return listGroups(db).find((g) => g.id === id);
  });
}

export function updateGroup(db, ctx, actor, id, rawBody) {
  const g = db.get('SELECT * FROM groups WHERE id = ?', id);
  if (!g) throw notFound('Groupe introuvable.');
  const { out, notes, memberIds } = readGroupBody(db, asObject(rawBody), g);
  if (Object.keys(out).length === 0 && memberIds === undefined) return listGroups(db).find((x) => x.id === id);
  return db.tx(() => {
    const k = Object.keys(out);
    if (k.length) {
      try { db.run(`UPDATE groups SET ${k.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...k.map((c) => out[c]), id); }
      catch (e) { if (isUnique(e)) throw conflict('NAME_TAKEN', 'Un groupe porte déjà ce nom.'); throw e; }
    }
    if (memberIds !== undefined) {
      db.run('DELETE FROM group_members WHERE group_id = ?', id);
      for (const uid of memberIds) db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, ?)', id, uid);
    }
    logInfo(db, { actor, action: 'group.update', nowIso: ctx.nowIso(), summary: `Groupe ${g.name} : ${notes.join(', ')}` });
    return listGroups(db).find((x) => x.id === id);
  });
}

/** Deleting a group: notes that were opened to it become private again (never more visible than before). */
export function deleteGroup(db, ctx, actor, id) {
  const g = db.get('SELECT * FROM groups WHERE id = ?', id);
  if (!g) throw notFound('Groupe introuvable.');
  return db.tx(() => {
    const n = db.run('UPDATE events SET comment_visibility = \'private\' WHERE comment_visibility = ?', `group:${id}`).changes;
    db.run('DELETE FROM groups WHERE id = ?', id);
    logInfo(db, { actor, action: 'group.delete', nowIso: ctx.nowIso(), summary: `Groupe supprimé : ${g.name}${n ? ` (${n} note${n > 1 ? 's' : ''} redevenue${n > 1 ? 's' : ''} privée${n > 1 ? 's' : ''})` : ''}` });
    return { deleted: id, notesMadePrivate: n };
  });
}
