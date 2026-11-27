import { requireSettled } from '../auth/middleware.js';
import { scheduleFor, globalFor } from '../services/schedule.js';
import { recapForEmployee, recapOverview, recapForCoemployeur } from '../services/recap.js';
import { date as vDate, oneOf, queryInt } from '../lib/validate.js';
import { forbidden, unprocessable } from '../lib/errors.js';

export function registerScheduleRoutes(router, { db }) {
  // One employee over a date range. Week view = 7 days, month view = up to 42, "template" = recurring slots only.
  router.get('/api/schedule', requireSettled, (req) => {
    const from = vDate(req.query.from, 'from');
    const to = vDate(req.query.to, 'to');
    const view = oneOf(req.query.view ?? 'actual', 'view', ['actual', 'template']);
    const userId = queryInt(req.query.user, 'user') ?? (req.user.role === 'coemployeur' ? undefined : req.user.id);
    if (userId === undefined) throw unprocessable('INVALID_FIELD', 'Le paramètre « user » est requis.', { field: 'user' });
    return scheduleFor(db, req.user, userId, from, to, view);
  });

  // "Vue Globale": everybody the account may see, one week.
  router.get('/api/global', requireSettled, (req) => globalFor(db, req.user, vDate(req.query.date, 'date')));

  // Recap. Employees and admins: per employer. Co-employeurs: per employee, for their own activity only.
  router.get('/api/recap', requireSettled, (req) => {
    const from = vDate(req.query.from, 'from');
    const to = vDate(req.query.to, 'to');
    if (req.user.role === 'coemployeur') return { kind: 'coemployeur', ...recapForCoemployeur(db, req.user, from, to) };
    return { kind: 'employee', ...recapForEmployee(db, req.user, queryInt(req.query.user, 'user') ?? req.user.id, from, to) };
  });

  // Admin: one line per employee (the "recap of everybody" table). A plain user gets only his own line.
  router.get('/api/recap/overview', requireSettled, (req) => {
    if (req.user.role === 'coemployeur') throw forbidden('Utilisez /api/recap pour le relevé de votre structure.');
    return recapOverview(db, req.user, vDate(req.query.from, 'from'), vDate(req.query.to, 'to'));
  });
}
