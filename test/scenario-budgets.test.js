import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

function run(t, scenarios, args = []) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'traceglass-scenarios-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'scenarios.json');
  writeFileSync(config, JSON.stringify(scenarios));
  const result = spawnSync(process.execPath, [
    'bin/traceglass.mjs', 'analyze', 'examples/checkout.har',
    '--scenario-budgets', config, ...args,
  ], { cwd: root, encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

test('scenario limits can pass while informational global limits fail', t => {
  const { status, stdout } = run(t, [
    { name: 'Checkout', query: 'method:GET type:document /checkout', budgets: { p95Ms: 300, failed: 0 } },
  ], ['--format', 'json']);
  assert.equal(status, 0);
  const { budgets } = JSON.parse(stdout);
  assert.ok(budgets.some(result => !result.scope && result.status === 'fail'));
  assert.deepEqual(budgets.filter(result => result.scope === 'Checkout')
    .map(({ key, actual, status }) => [key, actual, status]), [
    ['minRequests', 1, 'pass'], ['p95Ms', 184, 'pass'], ['failed', 0, 'pass'],
  ]);
});

test('a missing scenario fails coverage and skips its metric limits', t => {
  const { status, stdout } = run(t, [
    { name: 'Search', query: '/missing-test-route', budgets: { p95Ms: 50 } },
  ], ['--format', 'json']);
  assert.equal(status, 2);
  assert.deepEqual(JSON.parse(stdout).budgets.filter(result => result.scope === 'Search')
    .map(({ key, actual, status }) => [key, actual, status]), [['minRequests', 0, 'fail']]);
});

test('scenario failures report the limit in CSV stderr', t => {
  const { status, stdout, stderr } = run(t, [
    { name: 'Checkout', query: 'method:GET type:document /checkout', budgets: { p95Ms: 100 } },
  ], ['--format', 'csv']);
  assert.equal(status, 2);
  assert.doesNotMatch(stdout, /Scenario/);
  assert.match(stderr, /Scenario \[fail\] Checkout .* p95 request duration: 184 \/ 100 ms/);
});

test('unknown budget keys are rejected', t => {
  const { status, stderr } = run(t, [
    { name: 'Checkout', query: '/checkout', budgets: { p99Ms: 100 } },
  ]);
  assert.equal(status, 1);
  assert.match(stderr, /Unknown budget: p99Ms/);
});
