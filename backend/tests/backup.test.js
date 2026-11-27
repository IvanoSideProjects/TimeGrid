import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { makeDb, backendRoot, tmpDir } from './helpers.js';

test('CSV backup: readable files, French headers, consistent database copy, no password hash anywhere', () => {
  const { db, file } = makeDb();
  db.close();
  const out = path.join(tmpDir('bk-'), '2026-10');
  const log = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(backendRoot, 'src/cli/export-csv.js'), out, '--month', '2026-10'],
    { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  assert.match(log, /creneaux\.csv : \d+ ligne/);
  const files = fs.readdirSync(out);
  for (const f of ['salaries.csv', 'activites.csv', 'lieux.csv', 'listes_coemployeurs.csv', 'creneaux.csv', 'recap_mensuel_2026-10.csv', 'recap_cumul_2026.csv', 'jours_feries_2026.csv', 'journal.csv', 'LISEZMOI.txt']) assert.ok(files.includes(f), f);
  const copy = files.find((f) => f.endsWith('.db'));
  assert.ok(copy);
  for (const f of files.filter((x) => x.endsWith('.csv'))) {
    const t = fs.readFileSync(path.join(out, f), 'utf8');
    assert.ok(t.startsWith('﻿'), `${f} has a BOM for Excel`);
    assert.ok(!/scrypt\$|password_hash/i.test(t), `${f} contains no hash`);
  }
  const recap = fs.readFileSync(path.join(out, 'recap_mensuel_2026-10.csv'), 'utf8');
  assert.match(recap, /Salarié;Co-employeur;Heures du modèle;Heures comptées;dont congés \(h\);dont jours fériés \(h\)/);
  assert.match(recap, /Alice;Structure Nord;16,00;20,00;0,00;0,00;0,00;4,00;Excédent/, 'prototype numbers, decimal comma');
  const feries = fs.readFileSync(path.join(out, 'jours_feries_2026.csv'), 'utf8');
  assert.match(feries, /2026-11-11;Armistice 1918;national/);
  assert.match(feries, /2026-05-25;Lundi de Pentecôte;national/);
  assert.match(fs.readFileSync(path.join(out, 'activites.csv'), 'utf8'), /Structure Nord;#3b82f6;/);
  const c = new DatabaseSync(path.join(out, copy));
  assert.equal(c.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.ok(c.prepare('SELECT count(*) AS n FROM events').get().n > 20);
  c.close();
});

test('CSV backup without --month (how cron runs it): defaults to the month that just ended', () => {
  const { db, file } = makeDb();
  db.close();
  const out = path.join(tmpDir('bk-'), 'x');
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(backendRoot, 'src/cli/export-csv.js'), out], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  const names = fs.readdirSync(out);
  assert.ok(names.some((f) => /^recap_mensuel_\d{4}-\d{2}\.csv$/.test(f)), names.join(','));
});
