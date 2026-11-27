// The server scripts (export-data.sh, import-data.sh, update.sh), run for real with bash against stand-ins for
// `docker` and `crontab`. The docker stand-in runs `docker compose run … app node …` with the local node, mapping
// /app/data to the install's data/ folder, so the export copies and checks a real (demo) database.
// Skipped where bash is missing (the Alpine test stage of the Docker build); CI and Git Bash run them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { makeDb, backendRoot, tmpDir } from './helpers.js';

const repoRoot = path.resolve(backendRoot, '..');
const BASH = process.platform === 'win32'
  ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe'].find((p) => fs.existsSync(p))
  : (spawnSync('bash', ['--version']).status === 0 ? 'bash' : undefined);
const skip = BASH ? false : 'bash not available';

const STUB_DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
[ "$1" = compose ] || { [ "$1" = build ] && [ -n "\${FAIL_BUILD:-}" ] && exit 1; exit 0; }
shift
if [ "$1" = run ]; then
  shift; while [ "$1" != app ]; do shift; done; shift
  root="$(cygpath -m "$PWD" 2>/dev/null || pwd)"
  args=(); for a in "$@"; do args+=("\${a//\\/app\\/data/$root/data}"); done
  exec "\${args[@]}"
fi
exit 0
`;
const STUB_CRONTAB = `#!/usr/bin/env bash
if [ "$1" = -l ]; then cat "$CRON_FILE" 2>/dev/null; else cat > "$CRON_FILE"; fi
`;

function sandbox() {
  const root = tmpDir('deploy-');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), STUB_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'crontab'), STUB_CRONTAB, { mode: 0o755 });
  const log = path.join(root, 'docker.log');
  const env = {
    ...process.env, PATH: `${bin}${path.delimiter}${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
    STUB_LOG: log, CRON_FILE: path.join(root, 'crontab.txt'), NODE_NO_WARNINGS: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.org', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.org',
  };
  const run = (script, args, cwd, extra = {}) => {
    const r = spawnSync(BASH, [script, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const dockerLog = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  return { root, run, dockerLog, cron: () => fs.readFileSync(env.CRON_FILE, 'utf8') };
}

const counts = (file) => {
  const d = new DatabaseSync(file);
  const q = (s) => Object.values(d.prepare(s).get())[0];
  const out = { integrity: q('PRAGMA integrity_check'), schema: q('PRAGMA user_version'), users: q('SELECT COUNT(*) FROM users'), events: q('SELECT COUNT(*) FROM events') };
  d.close();
  return out;
};

/** An "old" install: compose file, .env, certificates and a demo database, as on the server. */
function oldInstall(root) {
  const old = path.join(root, 'timegrid-old');
  fs.mkdirSync(path.join(old, 'data'), { recursive: true });
  fs.mkdirSync(path.join(old, 'certbot', 'conf', 'live', 'example.org'), { recursive: true });
  fs.writeFileSync(path.join(old, 'certbot', 'conf', 'live', 'example.org', 'fullchain.pem'), 'CERT');
  fs.writeFileSync(path.join(old, 'docker-compose.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(old, '.env'), `DOMAIN=example.org\nBACKUP_DIR=${path.join(root, 'backups').replace(/\\/g, '/')}\n`);
  const { db, file } = makeDb();
  db.close();
  fs.copyFileSync(file, path.join(old, 'data', 'timegrid.db'));
  return old;
}

/** A "fresh clone": the scripts and files import-data.sh needs, nothing else. */
function freshClone(root) {
  const dir = path.join(root, 'timegrid-new');
  fs.mkdirSync(dir);
  for (const f of ['import-data.sh', 'update.sh', 'backup_to_csv.sh', '.env.example']) fs.copyFileSync(path.join(repoRoot, f), path.join(dir, f));
  return dir;
}

test('export-data.sh then import-data.sh: the same database, .env and certificates end up in the new install', { skip }, () => {
  const s = sandbox();
  const old = oldInstall(s.root);
  const before = counts(path.join(old, 'data', 'timegrid.db'));
  fs.writeFileSync(path.join(s.root, 'crontab.txt'), `0 2 1 * * ${old.replace(/\\/g, '/')}/backup_to_csv.sh >> /var/log/timegrid-backup.log 2>&1\n`);

  const ex = s.run(path.join(repoRoot, 'export-data.sh'), [old, 'out.tar.gz'], s.root);
  assert.equal(ex.status, 0, ex.out);
  assert.match(ex.out, /integrity=ok/);
  assert.ok(fs.existsSync(path.join(s.root, 'out.tar.gz')));
  assert.ok(!fs.existsSync(path.join(old, 'data', 'export-tmp.db')), 'temporary copy removed');
  assert.deepEqual(counts(path.join(old, 'data', 'timegrid.db')), before, 'the old database is untouched');
  assert.match(s.dockerLog(), /compose stop app[\s\S]*compose run --rm --no-deps -T app node[\s\S]*compose down/, 'stop, copy, then down');

  const dir = freshClone(s.root);
  const im = s.run(path.join(dir, 'import-data.sh'), [path.join(s.root, 'out.tar.gz')], s.root);
  assert.equal(im.status, 0, im.out);
  assert.deepEqual(counts(path.join(dir, 'data', 'timegrid.db')), before, 'same database');
  assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), /DOMAIN=example\.org/);
  assert.equal(fs.readFileSync(path.join(dir, 'certbot', 'conf', 'live', 'example.org', 'fullchain.pem'), 'utf8'), 'CERT');
  const cron = s.cron();
  assert.ok(cron.includes('timegrid-new/backup_to_csv.sh'), cron);
  assert.ok(!cron.includes('timegrid-old/backup_to_csv.sh'), 'the old install\'s backup line is replaced');

  // a second import never overwrites
  const again = s.run(path.join(dir, 'import-data.sh'), [path.join(s.root, 'out.tar.gz')], s.root);
  assert.equal(again.status, 1);
  assert.match(again.out, /rien n'est écrasé/);
});

test('import-data.sh refuses an archive whose database does not match its checksum', { skip }, () => {
  const s = sandbox();
  const old = oldInstall(s.root);
  assert.equal(s.run(path.join(repoRoot, 'export-data.sh'), [old, 'out.tar.gz'], s.root).status, 0);
  const tamper = spawnSync(BASH, ['-c', 'mkdir x && tar -xzf out.tar.gz -C x && echo junk >> x/timegrid-data/timegrid.db && tar -czf bad.tar.gz -C x timegrid-data'], { cwd: s.root, encoding: 'utf8' });
  assert.equal(tamper.status, 0, tamper.stderr);
  const dir = freshClone(s.root);
  const im = s.run(path.join(dir, 'import-data.sh'), [path.join(s.root, 'bad.tar.gz')], s.root);
  assert.equal(im.status, 1, im.out);
  assert.match(im.out, /empreinte/);
  assert.ok(!fs.existsSync(path.join(dir, 'data', 'timegrid.db')));
});

test('export-data.sh stops at once, old install left as is, when the copy cannot be made', { skip }, () => {
  const s = sandbox();
  const old = oldInstall(s.root);
  fs.writeFileSync(path.join(old, 'data', 'timegrid.db'), 'not a database');
  const ex = s.run(path.join(repoRoot, 'export-data.sh'), [old, 'out.tar.gz'], s.root);
  assert.equal(ex.status, 1, ex.out);
  assert.match(ex.out, /L'ancienne installation est intacte/);
  assert.ok(!fs.existsSync(path.join(s.root, 'out.tar.gz')));
  assert.ok(!/compose down/.test(s.dockerLog()), 'not taken down');
});

test('update.sh: one command pulls from GitHub, backs up, tests, restarts; nothing to do when up to date; a failed build leaves the running version', { skip }, () => {
  const s = sandbox();
  const git = (cwd, ...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const origin = path.join(s.root, 'origin.git');
  git(s.root, 'init', '-q', '--bare', '-b', 'main', origin);
  const dev = path.join(s.root, 'dev');
  git(s.root, 'clone', '-q', origin, dev);
  fs.copyFileSync(path.join(repoRoot, 'update.sh'), path.join(dev, 'update.sh'));
  fs.writeFileSync(path.join(dev, 'backup_to_csv.sh'), '#!/usr/bin/env bash\necho "backup ok"\n');
  git(dev, 'add', '.'); git(dev, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'v1'); git(dev, 'push', '-q', 'origin', 'HEAD:main');
  const server = path.join(s.root, 'server');
  git(s.root, 'clone', '-q', origin, server);

  const up1 = s.run('./update.sh', [], server);
  assert.equal(up1.status, 0, up1.out);
  assert.match(up1.out, /Déjà à jour/);
  assert.equal(s.dockerLog(), '', 'nothing rebuilt when there is nothing new');

  fs.writeFileSync(path.join(dev, 'NEW.txt'), 'patch');
  git(dev, 'add', '.'); git(dev, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'patch 1.0.1'); git(dev, 'push', '-q', 'origin', 'HEAD:main');
  const up2 = s.run('./update.sh', [], server);
  assert.equal(up2.status, 0, up2.out);
  assert.ok(fs.existsSync(path.join(server, 'NEW.txt')), 'the patch was pulled');
  assert.match(up2.out, /backup ok[\s\S]*tests : ok[\s\S]*mise à jour terminée : \w+ patch 1\.0\.1/);
  assert.match(s.dockerLog(), /build --target test[\s\S]*compose up -d --build/);

  fs.writeFileSync(path.join(dev, 'NEW2.txt'), 'broken');
  git(dev, 'add', '.'); git(dev, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'broken'); git(dev, 'push', '-q', 'origin', 'HEAD:main');
  fs.writeFileSync(path.join(s.root, 'docker.log'), '');
  const up3 = s.run('./update.sh', [], server, { FAIL_BUILD: '1' });
  assert.notEqual(up3.status, 0, 'a failed test build stops the update');
  assert.ok(!/compose up/.test(s.dockerLog()), 'the running version is not restarted');
});
