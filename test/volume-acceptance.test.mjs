import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../examples/volume-acceptance.mjs', import.meta.url));

test('q005 volume acceptance runs the complete delivery story through the CLI', () => {
  const child = spawnSync(process.execPath,
    ['--disable-warning=ExperimentalWarning', script], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(child.status, 0, child.stderr);
  const summary = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.deepEqual(summary.main.firstOwed, ['guide', 'safety']);
  assert.equal(summary.main.wrongVolume, 'safety');
  assert.equal(summary.main.wrongStatus, 'volume_mismatch');
  assert.equal(summary.main.case, 'closed');
  assert.equal(summary.main.r2Verified, 3);
  assert.equal(summary.main.r2Signoff, 'confirmed');
  assert.equal(summary.main.north, 'ready:primer-two');
  assert.equal(summary.main.south, 'ready:primer-one');
  assert.equal(summary.withdrawal.historyAtStop, 'confirmed');
  assert.equal(summary.withdrawal.lateSupplement, 'volume_unavailable');
  assert.equal(summary.withdrawal.lateSignoff, 'set_unavailable');
  assert.equal(summary.withdrawal.northVoiceStation, 'suspended');
  assert.equal(summary.audit, 'verified:20');
});
