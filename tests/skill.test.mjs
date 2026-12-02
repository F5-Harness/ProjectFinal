import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, '..');
const SCAN_CLI = path.join(SKILL_ROOT, 'scripts', 'disk-scan.mjs');
const CLEAN_CLI = path.join(SKILL_ROOT, 'scripts', 'disk-clean.mjs');
const MONITOR_CLI = path.join(SKILL_ROOT, 'scripts', 'disk-monitor.mjs');

function runJson(script, args, extraEnv = {}) {
  const out = execFileSync(process.execPath, [script, ...args, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
  return JSON.parse(out);
}

describe('disk-management Agent Skill CLI suite', () => {
  let tmpRoot;
  let auditDir;

  before(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-skill-test-'));
    auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-skill-audit-'));

    fs.mkdirSync(path.join(tmpRoot, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'copy'), { recursive: true });
    const dupBytes = Buffer.alloc(64 * 1024, 0x55);
    fs.writeFileSync(path.join(tmpRoot, 'docs', 'a.bin'), dupBytes);
    fs.writeFileSync(path.join(tmpRoot, 'copy', 'a-dup.bin'), dupBytes);
    fs.writeFileSync(path.join(tmpRoot, 'docs', 'note.txt'), 'hello');

    const proj = path.join(tmpRoot, 'demo-app');
    fs.mkdirSync(path.join(proj, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'package.json'), '{"name":"demo-app"}');
    fs.writeFileSync(path.join(proj, 'node_modules', 'dep', 'index.js'), Buffer.alloc(4096, 0x61));
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(auditDir, { recursive: true, force: true });
  });

  it('disk-scan.mjs overview returns real drives and cache catalog', () => {
    const res = runJson(SCAN_CLI, ['overview']);
    assert.ok(Array.isArray(res.drives) && res.drives.length > 0);
    assert.ok(Array.isArray(res.targets) && res.targets.length > 0);
  });

  it('disk-scan.mjs tree, duplicates, and dev-artifacts accurately analyze fixtures', () => {
    const tree = runJson(SCAN_CLI, ['tree', '--path', tmpRoot]);
    assert.ok(tree.totalFiles >= 4);
    assert.equal(tree.largestFiles[0].bytes, 64 * 1024);

    const dups = runJson(SCAN_CLI, ['duplicates', '--path', tmpRoot, '--min-mb', '0.01']);
    assert.equal(dups.duplicateGroups.length, 1);
    assert.equal(dups.duplicateGroups[0].wastedBytes, 64 * 1024);

    const dev = runJson(SCAN_CLI, ['dev-artifacts', '--path', tmpRoot, '--min-mb', '0.001']);
    assert.equal(dev.artifacts.length, 1);
    assert.equal(dev.artifacts[0].artifactName, 'node_modules');
    assert.equal(dev.artifacts[0].projectName, 'demo-app');
  });

  it('disk-clean.mjs recycle blocks C:\\Windows\\System32 and requires --confirm before recycling', () => {
    const disposable = path.join(tmpRoot, 'temp-remove.txt');
    fs.writeFileSync(disposable, 'move me to recycle bin');

    // Dry-run without --confirm: blocks System32 AND leaves disposable file intact
    const dry = runJson(
      CLEAN_CLI,
      ['recycle', '--paths', `C:\\Windows\\System32;${disposable}`],
      { DISK_SKILL_DATA_DIR: auditDir },
    );
    assert.equal(dry.dryRun, true);
    assert.equal(dry.blockedCount, 1);
    assert.equal(fs.existsSync(disposable), true);

    // Real run with --confirm: blocks System32, recycles disposable file, writes Audit Log
    const real = runJson(
      CLEAN_CLI,
      ['recycle', '--paths', `C:\\Windows\\System32;${disposable}`, '--confirm'],
      { DISK_SKILL_DATA_DIR: auditDir },
    );
    assert.equal(real.dryRun, false);
    assert.equal(real.blockedCount, 1);
    assert.equal(fs.existsSync(disposable), false);

    const hist = runJson(CLEAN_CLI, ['history', '--limit', '5'], { DISK_SKILL_DATA_DIR: auditDir });
    assert.equal(hist.records.length, 1);
    assert.equal(hist.records[0].destination, 'windows-recycle-bin');
  });

  it('disk-clean.mjs auto-clean-safe skips non-safe targets like temp', () => {
    const res = runJson(
      CLEAN_CLI,
      ['auto-clean-safe', '--ids', 'temp', '--dry-run'],
      { DISK_SKILL_DATA_DIR: auditDir },
    );
    assert.deepEqual(res.targetsCleaned, []);
    assert.ok(res.skippedNonSafe.includes('temp'));
  });

  it('disk-monitor.mjs check evaluates drives cleanly', () => {
    const res = runJson(MONITOR_CLI, ['check', '--warn-pct', '15', '--crit-pct', '8', '--min-gb', '20']);
    assert.ok(Array.isArray(res.drives) && res.drives.length > 0);
    assert.ok(Array.isArray(res.alerts));
  });
});
