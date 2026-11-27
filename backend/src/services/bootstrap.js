// First start on an empty database: make the application usable with no manual SQL.
import { hashPassword, checkNewPassword } from '../auth/password.js';

const DEFAULT_LOCATIONS = [['Sur_Site', '#10b981'], ['Teletravail', '#3b82f6'], ['Hors_Site', '#f97316']];

export async function bootstrap(db, cfg, log = () => {}) {
  if (db.get('SELECT count(*) AS n FROM locations').n === 0) {
    for (const [name, color] of DEFAULT_LOCATIONS) db.run('INSERT INTO locations (name, color) VALUES (?, ?)', name, color);
    log('lieux par défaut créés');
  }
  const admins = db.get("SELECT count(*) AS n FROM users WHERE role = 'admin' AND is_active = 1").n;
  if (admins > 0) return;
  if (!cfg.initialAdminLogin || !cfg.initialAdminPassword) {
    log('ATTENTION : aucun administrateur. Renseignez INITIAL_ADMIN_LOGIN et INITIAL_ADMIN_PASSWORD (voir .env) puis redémarrez.');
    return;
  }
  checkNewPassword(cfg.initialAdminPassword, cfg.initialAdminLogin);
  const hash = await hashPassword(cfg.initialAdminPassword);
  db.run(`INSERT INTO users (login, display_name, role, password_hash, must_change_password) VALUES (?, ?, 'admin', ?, 1)`,
    cfg.initialAdminLogin.toLowerCase(), 'Administrateur', hash);
  log(`administrateur initial créé : ${cfg.initialAdminLogin} (mot de passe à changer à la première connexion)`);
}
