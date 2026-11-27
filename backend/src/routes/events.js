import { requireSettled } from '../auth/middleware.js';
import { createEvent, updateEvent, deleteEvent, createLeave, createSwap, copyWeek, importEvents } from '../services/events.js';
import { listPeriods, createPeriod, updatePeriod, deletePeriod } from '../services/periods.js';
import { int, queryInt } from '../lib/validate.js';

const idOf = (req) => int(Number(req.params.id), 'id', { min: 1 });
const created = (res, out) => { res.statusCode = 201; return out; };

export function registerEventRoutes(router, { db }) {
  router.post('/api/events', requireSettled, (req, res) => created(res, createEvent(db, req.ctx, req.user, req.body)));
  // Congés / absences over a date range, whole or half days (one journal entry). Before the :id routes.
  router.post('/api/leave', requireSettled, (req, res) => created(res, createLeave(db, req.ctx, req.user, req.body)));
  // A1: exchange the slots of two days (one journal entry)
  router.post('/api/swap', requireSettled, (req, res) => created(res, createSwap(db, req.ctx, req.user, req.body)));
  // A4: copy one week's slots to another week / another person (one journal entry)
  router.post('/api/copy-week', requireSettled, (req, res) => created(res, copyWeek(db, req.ctx, req.user, req.body)));
  // D3: entries kept on the import review screen (one journal entry)
  router.post('/api/import', requireSettled, (req, res) => created(res, importEvents(db, req.ctx, req.user, req.body)));
  router.put('/api/events/:id', requireSettled, (req) => updateEvent(db, req.ctx, req.user, idOf(req), req.body));
  router.patch('/api/events/:id', requireSettled, (req) => updateEvent(db, req.ctx, req.user, idOf(req), req.body));
  router.delete('/api/events/:id', requireSettled, (req) => deleteEvent(db, req.ctx, req.user, idOf(req), req.query));

  // A2: periods (seasonal timetables)
  router.get('/api/periods', requireSettled, (req) => ({ periods: listPeriods(db, req.ctx, req.user, queryInt(req.query.user, 'user') ?? req.user.id) }));
  router.post('/api/periods', requireSettled, (req, res) => created(res, createPeriod(db, req.ctx, req.user, req.body)));
  router.patch('/api/periods/:id', requireSettled, (req) => updatePeriod(db, req.ctx, req.user, idOf(req), req.body));
  router.delete('/api/periods/:id', requireSettled, (req) => deletePeriod(db, req.ctx, req.user, idOf(req)));
}
