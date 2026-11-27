// Recovery tool for a forgotten administrator password (no SQL needed):
//   docker compose exec backend node src/cli/reset-password.js <login>
// Prints a temporary password; the account must choose its own at the next login.
import { loadConfig } from '../config.js';
import { openDb } from '../db/connection.js';
import { hashPassword, generateTemporaryPassword } from '../auth/password.js';
import { destroyUserSessions } from '../auth/sessions.js';
import { logInfo } from '../db/changeset.js';

const login = (process.argv[2] || '').trim().toLowerCase();
if (!login) { console.error('usage : node src/cli/reset-password.js <identifiant>'); process.exit(2); }

const cfg = loadConfig();
const db = openDb(cfg.dbPath);
const user = db.get('SELECT id, role FROM users WHERE login = ?', login);
if (!user) { console.error(`aucun compte « ${login} »`); db.close(); process.exit(1); }

const temp = generateTemporaryPassword();
const hash = await hashPassword(temp);
db.tx(() => {
  db.run('UPDATE users SET password_hash = ?, must_change_password = 1, is_active = 1, updated_at = ? WHERE id = ?', hash, new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), user.id);
  destroyUserSessions(db, user.id);
  logInfo(db, { actor: { id: null, name: 'Ligne de commande' }, action: 'user.update', targetUserId: user.id, nowIso: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), summary: `Mot de passe réinitialisé en ligne de commande : ${login}` });
});
console.log(`Mot de passe temporaire pour « ${login} » : ${temp}`);
console.log('Il devra être changé à la prochaine connexion.');
db.close();
