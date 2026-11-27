import { requireSettled } from '../auth/middleware.js';
import { listHistory, getHistoryEntry, revertEntry } from '../services/history.js';
import { int, queryInt } from '../lib/validate.js';

export function registerHistoryRoutes(router, { db }) {
  router.get('/api/history', requireSettled, (req) => ({
    entries: listHistory(db, req.user, { userId: queryInt(req.query.user, 'user'), before: queryInt(req.query.before, 'before'), limit: queryInt(req.query.limit, 'limit') ?? 50 }),
  }));
  router.get('/api/history/:id', requireSettled, (req) => getHistoryEntry(db, req.user, int(Number(req.params.id), 'id', { min: 1 })));
  router.post('/api/history/:id/revert', requireSettled, (req) => revertEntry(db, req.ctx, req.user, int(Number(req.params.id), 'id', { min: 1 }), req.body));
}
