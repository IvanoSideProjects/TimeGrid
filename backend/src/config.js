// All configuration comes from environment variables, with defaults that work in the Docker image.
// Nothing here is secret except INITIAL_ADMIN_PASSWORD, which is only read at first start.
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, '..');

const bool = (v, dflt) => (v === undefined || v === '' ? dflt : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const num = (v, dflt) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? dflt : Number(v));

export function loadConfig(env = process.env) {
  const dbPath = env.DB_PATH || path.join(backendRoot, '..', 'data', 'timegrid.db');
  return {
    port: num(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    dbPath,
    // Safety copies taken automatically right before a schema upgrade (see db/migrate.js).
    preMigrationBackupDir: env.PRE_MIGRATION_BACKUP_DIR || path.join(path.dirname(dbPath), 'pre-migration'),
    schemaFile: path.join(backendRoot, 'db', 'schema.sql'),
    migrationsDir: path.join(backendRoot, 'db', 'migrations'),
    // "today" is the association's date, not the server's.
    timeZone: env.APP_TIMEZONE || 'Europe/Paris',
    // Behind nginx the real client address and protocol arrive in X-Forwarded-* headers.
    trustProxy: bool(env.TRUST_PROXY, false),
    // 'auto' = Secure cookie when the request came in over HTTPS (needs trustProxy behind nginx).
    cookieSecure: env.COOKIE_SECURE === undefined || env.COOKIE_SECURE === '' ? 'auto' : bool(env.COOKIE_SECURE, false),
    sessionIdleDays: num(env.SESSION_IDLE_DAYS, 14),
    sessionMaxDays: num(env.SESSION_MAX_DAYS, 90),
    // First start on an empty database: create this administrator (must change the password at first login).
    initialAdminLogin: env.INITIAL_ADMIN_LOGIN || '',
    initialAdminPassword: env.INITIAL_ADMIN_PASSWORD || '',
    // Brute-force protection (in memory, per process; resets on restart, which is acceptable).
    loginMaxFailuresPerLogin: num(env.LOGIN_MAX_FAILURES, 5),
    loginMaxFailuresPerIp: num(env.LOGIN_MAX_FAILURES_IP, 30),
    loginWindowSeconds: num(env.LOGIN_WINDOW_SECONDS, 15 * 60),
    logRequests: bool(env.LOG_REQUESTS, true),
  };
}
