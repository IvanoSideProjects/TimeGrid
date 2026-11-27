// Brute-force protection for the login form. In memory on purpose: nothing to maintain, and a restart
// merely forgives everybody. Two counters: failures per (address, login) and failures per address.
import { tooMany } from '../lib/errors.js';

export class LoginLimiter {
  constructor({ perLogin, perIp, windowSeconds, now = () => Date.now() }) {
    this.perLogin = perLogin; this.perIp = perIp; this.windowMs = windowSeconds * 1000; this.now = now;
    this.hits = new Map();
  }

  _get(key) {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || h.resetAt <= t) return null;
    return h;
  }

  _bump(key) {
    const t = this.now();
    let h = this._get(key);
    if (!h) { h = { count: 0, resetAt: t + this.windowMs }; this.hits.set(key, h); }
    h.count++;
    if (this.hits.size > 10_000) this._sweep();
  }

  _sweep() {
    const t = this.now();
    for (const [k, h] of this.hits) if (h.resetAt <= t) this.hits.delete(k);
  }

  /** Throws 429 when this address / login has used up its attempts. Call BEFORE checking the password. */
  check(ip, login) {
    const a = this._get(`l|${ip}|${login}`), b = this._get(`i|${ip}`);
    const blocked = (a && a.count >= this.perLogin) ? a : (b && b.count >= this.perIp) ? b : null;
    if (blocked) {
      const wait = Math.max(1, Math.ceil((blocked.resetAt - this.now()) / 1000));
      throw tooMany(`Trop de tentatives. Réessayez dans ${Math.ceil(wait / 60)} minute(s).`, wait);
    }
  }

  failure(ip, login) { this._bump(`l|${ip}|${login}`); this._bump(`i|${ip}`); }
  success(ip, login) { this.hits.delete(`l|${ip}|${login}`); }
}
