#!/usr/bin/env node
/**
 * Research-library integration test.
 *
 * Proves:
 *  - studies init/list/dashboard create a self-contained campaign and an exploration;
 *  - an external --root workspace can append history with workspace-relative payload paths;
 *  - studies verify uses the engine-side judge/historian without copying the engine;
 *  - studies archive keeps a hash inventory and moves a red-or-green workspace.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'drwho-studies-test-'));
let failures = 0;
function run(script, argv, cwd = ROOT) {
  const proc = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...argv], { cwd, encoding: 'utf8', timeout: 180000 });
  return { status: proc.status, out: `${proc.stdout || ''}${proc.stderr || ''}` };
}
function json(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function studies(argv) { return run('studies.mjs', argv); }
function check(condition, message, detail) {
  if (condition) console.log(`ok ${message}`);
  else { failures++; console.error(`FAIL ${message}${detail ? `\n  ${String(detail).slice(0, 1200)}` : ''}`); }
}

try {
  const exp = studies(['init', 'exp-test', '--kind', 'exploration', '--title', 'Exploration test', '--library', lib]);
  check(exp.status === 0, 'init exploration', exp.out);
  check(fs.existsSync(path.join(lib, 'explorations', 'exp-test', 'study.json')), 'exploration study.json exists');

  const camp = studies(['init', 'camp-test', '--kind', 'campaign', '--title', 'Campaign test', '--library', lib]);
  check(camp.status === 0, 'init campaign (self-contained)', camp.out);
  const campDir = path.join(lib, 'campaigns', 'camp-test');
  check(fs.existsSync(path.join(campDir, 'history', 'WORKSPACE.json')), 'campaign workspace identity exists');
  check(fs.existsSync(path.join(campDir, 'scripts', 'judge.mjs')), 'campaign keeps a local engine snapshot');

  const externalAppend = (() => {
    const payload = path.join(campDir, 'writing', 'cross-root-probe.json');
    fs.mkdirSync(path.dirname(payload), { recursive: true });
    fs.writeFileSync(payload, JSON.stringify({ probe: 'cross-root' }) + '\n', 'utf8');
    return run('historian.mjs', ['append', 'seed-payload', payload, '--root', campDir], ROOT);
  })();
  check(externalAppend.status === 0, 'historian append works across --root', externalAppend.out);
  const events = fs.readFileSync(path.join(campDir, 'history', 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  check(events.length === 1 && events[0].payload_path === 'writing/cross-root-probe.json', 'history payload_path is workspace-relative', JSON.stringify(events[0]));

  const histVerify = run('historian.mjs', ['verify', '--root', campDir], ROOT);
  check(histVerify.status === 0, 'historian verify across --root', histVerify.out);

  const verify = studies(['verify', 'camp-test', '--library', lib]);
  check(verify.status === 0, 'studies verify passes cross-root campaign', verify.out);

  const inherited = studies(['init', 'camp-inherit', '--kind', 'campaign', '--from', 'camp-test', '--library', lib]);
  check(inherited.status === 0 && fs.existsSync(path.join(lib, 'campaigns', 'camp-inherit', 'inheritance.json')), 'init --from writes inheritance record', inherited.out);

  const archive = studies(['archive', 'camp-test', '--library', lib, '--reason', 'integration test']);
  check(archive.status === 0, 'studies archive moves campaign', archive.out);
  const archivedDir = path.join(lib, 'archives', 'camp-test');
  check(fs.existsSync(path.join(archivedDir, 'history', 'WORKSPACE.json')), 'archived workspace preserves identity');
  const notePath = path.join(lib, 'archives', 'camp-test.archive.json');
  check(fs.existsSync(notePath), 'archive note exists');
  const note = fs.existsSync(notePath) ? json(notePath) : null;
  check(note && note.inventory_count > 0 && /^sha256:[0-9a-f]{64}$/.test(note.inventory_sha256 || ''), 'archive note has inventory hash');

  const listed = studies(['list', '--library', lib]);
  check(listed.status === 0, 'studies list succeeds', listed.out);
  const catalog = json(path.join(lib, 'catalog.json'));
  check(catalog.counts.campaigns === 1, 'catalog counts active campaign', JSON.stringify(catalog.counts));
  check(catalog.counts.explorations === 1, 'catalog counts exploration', JSON.stringify(catalog.counts));
  check(catalog.counts.archives === 1, 'catalog counts archive', JSON.stringify(catalog.counts));
  check(fs.existsSync(path.join(lib, 'dashboard.html')), 'dashboard exists');

  const dash = studies(['dashboard', '--library', lib]);
  check(dash.status === 0 && /catalog:/.test(dash.out), 'dashboard command succeeds', dash.out);
} finally {
  fs.rmSync(lib, { recursive: true, force: true });
}

console.log(`\nstudies integration: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failure(s))`);
process.exit(failures === 0 ? 0 : 1);
