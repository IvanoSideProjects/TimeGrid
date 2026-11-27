import { requireRole } from '../auth/middleware.js';
import * as admin from '../services/admin.js';
import * as holidays from '../services/holidays.js';
import { getSettings, updateSettings } from '../services/settings.js';
import { int, queryInt } from '../lib/validate.js';

const idOf = (req) => int(Number(req.params.id), 'id', { min: 1 });

export function registerAdminRoutes(router, { db }) {
  const only = requireRole('admin');

  router.get('/api/admin/users', only, () => ({ users: admin.listUsers(db) }));
  router.post('/api/admin/users', only, async (req, res) => { const out = await admin.createUser(db, req.ctx, req.user, req.body); res.statusCode = 201; return out; });
  router.patch('/api/admin/users/:id', only, (req) => admin.updateUser(db, req.ctx, req.user, idOf(req), req.body));

  router.get('/api/admin/users/:id/activities', only, (req) => ({ items: admin.getUserList(db, idOf(req)) }));
  router.put('/api/admin/users/:id/activities', only, (req) => admin.setUserList(db, req.ctx, req.user, idOf(req), req.body));

  router.get('/api/admin/activities', only, () => ({ activities: admin.listActivities(db) }));
  router.post('/api/admin/activities', only, (req, res) => { const out = admin.createActivity(db, req.ctx, req.user, req.body); res.statusCode = 201; return out; });
  router.patch('/api/admin/activities/:id', only, (req) => admin.updateActivity(db, req.ctx, req.user, idOf(req), req.body));

  router.get('/api/admin/locations', only, () => ({ locations: admin.listLocations(db) }));
  router.post('/api/admin/locations', only, (req, res) => { const out = admin.createLocation(db, req.ctx, req.user, req.body); res.statusCode = 201; return out; });
  router.patch('/api/admin/locations/:id', only, (req) => admin.updateLocation(db, req.ctx, req.user, idOf(req), req.body));

  // A3: absence types · groups (visibility, Vue Globale) · rules (mandatory note, planning alerts, default visibility)
  router.get('/api/admin/absence-types', only, () => ({ absenceTypes: admin.listAbsenceTypes(db) }));
  router.post('/api/admin/absence-types', only, (req, res) => { const out = admin.createAbsenceType(db, req.ctx, req.user, req.body); res.statusCode = 201; return out; });
  router.patch('/api/admin/absence-types/:id', only, (req) => admin.updateAbsenceType(db, req.ctx, req.user, idOf(req), req.body));
  router.get('/api/admin/groups', only, () => ({ groups: admin.listGroups(db) }));
  router.post('/api/admin/groups', only, (req, res) => { const out = admin.createGroup(db, req.ctx, req.user, req.body); res.statusCode = 201; return out; });
  router.patch('/api/admin/groups/:id', only, (req) => admin.updateGroup(db, req.ctx, req.user, idOf(req), req.body));
  router.delete('/api/admin/groups/:id', only, (req) => admin.deleteGroup(db, req.ctx, req.user, idOf(req)));
  router.get('/api/admin/settings', only, () => getSettings(db));
  router.put('/api/admin/settings', only, (req) => updateSettings(db, req.ctx, req.user, req.body));

  // Jours fériés: national calendar (computed) + the association's adjustments.
  router.get('/api/admin/holidays', only, (req) => holidays.holidaysForYear(db, queryInt(req.query.year, 'year') ?? Number(req.ctx.today().slice(0, 4))));
  router.put('/api/admin/holidays/:date', only, (req) => holidays.setHoliday(db, req.ctx, req.user, req.params.date, req.body));
  router.delete('/api/admin/holidays/:date', only, (req) => holidays.deleteHoliday(db, req.ctx, req.user, req.params.date));
}
