import { requireSettled } from '../auth/middleware.js';
import { getFeed, saveFeed, deleteFeed, renderFeed } from '../services/ical.js';

export function registerIcalRoutes(router, { db, cfg }) {
  // The person manages his own link (create, level of detail, regenerate, delete).
  router.get('/api/me/calendar-feed', requireSettled, (req) => getFeed(db, req.user));
  router.post('/api/me/calendar-feed', requireSettled, (req) => saveFeed(db, req.ctx, req.user, req.body));
  router.delete('/api/me/calendar-feed', requireSettled, (req) => deleteFeed(db, req.ctx, req.user));

  // What calendar applications read. NO session: the token in the address is the access control (they cannot log in).
  // The address is never written to the request log (http/app.js) nor to nginx's (nginx template).
  router.get('/api/ical/:file', (req, res) => {
    const token = String(req.params.file).replace(/\.ics$/i, '');
    const { text } = renderFeed(db, cfg, req.ctx, token);
    res.writeHead(200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Content-Disposition': 'inline; filename="timegrid.ics"',
      'Cache-Control': 'private, max-age=900',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(text);
  });
}
