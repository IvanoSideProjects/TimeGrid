import { requireSettled } from '../auth/middleware.js';
import { listEmployeesFor, viewerContext } from '../services/visibility.js';
import { createLocation, listActivities, listLocations, getUserList, updateOwnActivityPrefs, listAbsenceTypes, listGroups } from '../services/admin.js';
import { getSettings } from '../services/settings.js';
import { publicUser } from './auth.js';
import { forbidden } from '../lib/errors.js';
import { latestVersion } from '../db/migrate.js';
import { int } from '../lib/validate.js';

export function registerMetaRoutes(router, { db, cfg }) {
  // Public: used by the Docker health check and by the front end to tell "server down" from "not signed in".
  router.get('/api/health', (req) => {
    db.get('SELECT 1 AS ok');
    return { status: 'ok', schemaVersion: Number(db.pragma('user_version')), expectedSchemaVersion: latestVersion(cfg.migrationsDir), time: req.ctx.nowIso() };
  });

  // Everything needed to draw any timetable: employers and places with their colours, absence types, groups,
  // the association's rules (mandatory note, planning alerts) and what this account may see of the others.
  router.get('/api/meta', requireSettled, (req) => {
    const settings = getSettings(db);
    const vctx = viewerContext(db, req.user);
    const activities = listActivities(db);
    return {
      today: req.ctx.today(), timeZone: cfg.timeZone, user: publicUser(req.user),
      locations: listLocations(db).filter((l) => l.isActive),
      activities,
      privateActivityId: activities.find((a) => a.isPrivate)?.id ?? null,
      absenceTypes: listAbsenceTypes(db),
      groups: listGroups(db).map((g) => ({ id: g.id, name: g.name, color: g.color, memberIds: g.memberIds })),
      myGroupIds: [...vctx.groupIds],
      visibilityLevel: vctx.level,
      rules: { noteRequired: settings.noteRequired, alerts: settings.alerts, halfDayCut: '13:00' },
    };
  });

  // The people this account may look at, with each person's list of employers (the activity picker uses it).
  // « Privé » is only in one's own list: nobody else may put a slot there.
  router.get('/api/employees', requireSettled, (req) => {
    const vctx = viewerContext(db, req.user);
    return {
      employees: listEmployeesFor(db, vctx).map((e) => ({ id: e.id, name: e.name, color: e.color, role: e.role, activities: getUserList(db, e.id, { includePrivate: e.id === req.user.id }) })),
    };
  });

  // Places can be created by any employee or admin (a co-employeur cannot); renaming / archiving stays with admins.
  router.post('/api/locations', requireSettled, (req, res) => {
    if (req.user.role === 'coemployeur') throw forbidden();
    const loc = createLocation(db, req.ctx, req.user, req.body);
    res.statusCode = 201;
    return loc;
  });

  // An employee's default place per employer. Membership of the list and colours stay with the admins.
  router.put('/api/me/activities/:activityId', requireSettled, (req) => {
    if (req.user.role === 'coemployeur') throw forbidden();
    return updateOwnActivityPrefs(db, req.user.id, int(Number(req.params.activityId), 'activityId'), req.body);
  });
}
