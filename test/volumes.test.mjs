import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asset, at } from '../examples/scenario.mjs';
import { proposalDigest } from '../domain/protocol.mjs';
import {
  setSignoffBody, volumeReceiptBody, volumeSetDraft, wholeReceiptBody, byPath,
} from '../examples/volumes.mjs';
import { readState } from '../views/status.mjs';
import { fixture } from './fixture.mjs';

const north = { site: 'north', channel: 'starter' };
const south = { site: 'south', channel: 'starter' };
const northVoice = { site: 'north', channel: 'voice' };

// Old approved set (primer-one): two volumes. Its guide volume is byte
// identical to the new set's guide volume across versions.
const OLD_GUIDE = asset('guide.txt', '社区语音助手使用指南');
const OLD_SAFETY = asset('notice.txt', '核对来电与真实服务台信息');
const NEW_GUIDE = asset('guide.txt', '社区语音助手使用指南');
const NEW_SAFETY = asset('notice.txt', '核对来电与真实服务台信息（2026 新版）');
const VOICE_ONE = asset('voice/01-opening.mp3', '合成语音卷开头');
const VOICE_TWO = asset('voice/02-guide.mp3', '合成语音卷讲解');
const VOICE_NOTES = asset('notes.txt', '语音导学备注');

function publishVolume(f, body, minute = 1, starts = minute + 2) {
  const proposed = f.submit('proposal-' + body.release, minute, 'writer', 'proposal', body);
  const approved = f.submit('approval-' + body.release, minute + 1, 'reviewer', 'approval',
    { release: body.release, digest: proposed.digest, starts: at(starts) });
  return { proposed, approved };
}

function starterSets() {
  const oldSet = volumeSetDraft({
    release: 'primer-one', version: 1, sites: ['north', 'south'],
    volumes: [
      { id: 'guide', title: '基础导读卷', files: [OLD_GUIDE] },
      { id: 'safety', title: '安全核对卷', files: [OLD_SAFETY] },
    ],
  });
  const newSet = volumeSetDraft({
    release: 'primer-two', version: 2, sites: ['north'],
    volumes: [
      { id: 'guide', title: '基础导读卷', files: [NEW_GUIDE] },
      { id: 'voice', title: '语音导学卷', files: [VOICE_ONE, VOICE_TWO] },
      { id: 'safety', title: '安全核对卷', files: [NEW_SAFETY] },
    ],
  });
  return { oldSet, newSet, oldFiles: [OLD_GUIDE, OLD_SAFETY].sort(byPath) };
}

test('multi-volume issuance: partial arrival, scoped wrong volume, resend, sign-off replacement, other station stays', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  const { oldSet, newSet, oldFiles } = starterSets();
  publishVolume(f, oldSet, 1, 3);
  assert.equal(f.submit('north-old', 4, 'northkey', 'receipt',
    wholeReceiptBody('north', 1, 'primer-one', oldFiles)).status, 'confirmed');
  assert.equal(f.submit('south-old', 5, 'southkey', 'receipt',
    wholeReceiptBody('south', 1, 'primer-one', oldFiles)).status, 'confirmed');
  assert.equal(f.query('station', south, 6).status, 'ready');
  assert.equal(f.query('station', south, 6).expected, 'primer-one');

  publishVolume(f, newSet, 6, 8);
  assert.equal(f.query('station', north, 7).expected, 'primer-one');
  assert.equal(f.query('release', { release: 'primer-two' }, 7).status, 'scheduled');
  const manifest = f.query('release', { release: 'primer-two' }, 8);
  assert.deepEqual(manifest.volumes.map((volume) => volume.id), ['guide', 'voice', 'safety']);
  assert.deepEqual(manifest.volumes[1].files.map((file) => file.path),
    ['voice/01-opening.mp3', 'voice/02-guide.mp3']);
  assert.equal(f.query('station', north, 9).expected, 'primer-two');
  assert.equal(f.query('station', north, 9).status, 'awaiting_current_receipt');

  // Partial arrival: the big voice volume arrives first and verifies alone.
  const voice = f.submit('north-voice-1', 9, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 2, 'primer-two', 'voice', [VOICE_ONE, VOICE_TWO]));
  assert.equal(voice.status, 'volume_confirmed');
  let ledger = f.query('volumes', { ...north, release: 'primer-two' }, 9);
  assert.equal(ledger.required, 3);
  assert.equal(ledger.verified, 1);
  assert.deepEqual(ledger.owed, ['guide', 'safety']);
  assert.equal(ledger.volumes[1].state, 'confirmed');

  // The old safety volume is mistakenly handed over as the new safety volume:
  // only that volume's comparison fails.
  const wrong = f.submit('north-safety-old', 10, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 3, 'primer-two', 'safety', [OLD_SAFETY]));
  assert.equal(wrong.status, 'volume_mismatch');
  assert.deepEqual(wrong.applied[0].difference.changed, ['notice.txt']);
  ledger = f.query('volumes', { ...north, release: 'primer-two' }, 10);
  assert.equal(ledger.volumes.find((volume) => volume.id === 'safety').state, 'mismatch');
  assert.equal(ledger.volumes.find((volume) => volume.id === 'voice').state, 'confirmed');
  assert.equal(ledger.volumes.find((volume) => volume.id === 'guide').state, 'missing');

  // The deviation is filed against exactly the wrong-volume sequence.
  f.submit('case-safety', 11, 'supervisor', 'case-open',
    { case: 'safety-wrong', ...north, sequence: 3, note: '旧版安全卷误交为新版安全卷' });

  // Re-send the correct safety volume: independent re-verification supersedes.
  const resent = f.submit('north-safety-new', 12, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 4, 'primer-two', 'safety', [NEW_SAFETY]));
  assert.equal(resent.status, 'volume_confirmed');
  ledger = f.query('volumes', { ...north, release: 'primer-two' }, 12);
  const safety = ledger.volumes.find((volume) => volume.id === 'safety');
  assert.equal(safety.state, 'confirmed');
  assert.equal(safety.attempts, 2);
  assert.equal(safety.latest.sequence, 4);

  // Cross-version identical content is proven, but the old release's evidence
  // cannot fill the new set: the R2 guide volume is still owed until an R2
  // scoped signed pickup arrives.
  const r1 = f.query('release', { release: 'primer-one' }, 12);
  const r2 = f.query('release', { release: 'primer-two' }, 12);
  assert.equal(r1.volumes[0].files[0].sha256, r2.volumes[0].files[0].sha256);
  assert.equal(ledger.volumes.find((volume) => volume.id === 'guide').state, 'missing');
  const historyForTwo = f.query('delivery-history', { ...north, release: 'primer-two', limit: 20 }, 12);
  assert.equal(historyForTwo.matched, 3);
  assert.ok(historyForTwo.items.every((row) => row.release === 'primer-two'));
  assert.equal(f.query('receipt', { ...north, sequence: 1 }, 12).body.release, 'primer-one');

  // A fresh R2-scoped guide pickup (same bytes, newly signed for this issue).
  assert.equal(f.submit('north-guide-1', 13, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 5, 'primer-two', 'guide', [NEW_GUIDE])).status, 'volume_confirmed');

  // Signing off before the gate... all volumes are now verified.
  const signoff = f.submit('north-signoff', 14, 'northkey', 'set-signoff',
    setSignoffBody('north', 6, 'primer-two', 'starter', '三卷齐备并逐卷复验'));
  assert.equal(signoff.status, 'confirmed');
  assert.deepEqual(signoff.applied[0].set.volumes, ['guide', 'voice', 'safety']);

  const station = f.query('station', north, 14);
  assert.equal(station.status, 'ready');
  assert.equal(station.expected, 'primer-two');
  assert.equal(station.last.sequence, 6);
  assert.equal(station.last.kind, 'set-signoff');
  assert.deepEqual(station.volumes.owed, []);
  assert.equal(station.volumes.verified, 3);

  const closure = f.submit('case-close-safety', 15, 'supervisor', 'case-close',
    { case: 'safety-wrong', sequence: 6, note: '补发正确安全卷后整套签收' });
  assert.equal(closure.state, 'closed');
  assert.equal(f.query('case', { case: 'safety-wrong' }, 15).status, 'closed');

  // The other targeted-by-old station keeps the original approved version.
  const southStation = f.query('station', south, 15);
  assert.equal(southStation.status, 'ready');
  assert.equal(southStation.expected, 'primer-one');
  assert.equal(southStation.last.release, 'primer-one');

  ledger = f.query('volumes', { ...north, release: 'primer-two' }, 15);
  assert.equal(ledger.complete, true);
  assert.equal(ledger.canSignoff, true);
  assert.equal(ledger.signoff.status, 'confirmed');
  const history = f.query('delivery-history', { ...north, limit: 20 }, 15);
  assert.equal(history.matched, 6);
  assert.equal(history.counts.confirmed, 2);
  assert.equal(history.counts.volume_confirmed, 3);
  assert.equal(history.counts.volume_mismatch, 1);
  assert.equal(f.register.audit().projection, 'verified');
});

test('volume frames share the lane sequence and drain out of arrival order', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  const set = volumeSetDraft({
    release: 'mix-set', version: 1, sites: ['north'],
    volumes: [
      { id: 'a', files: [asset('a.txt', 'A')] },
      { id: 'b', files: [asset('b.txt', 'B')] },
    ],
  });
  publishVolume(f, set, 1, 3);

  // Sequence 2 (volume b) arrives first with an earlier observation claim;
  // it stays pending until sequence 1 exists.
  const pending = f.submit('vb-first', 8, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 2, 'mix-set', 'b', [asset('b.txt', 'B')]), 7);
  assert.equal(pending.status, 'awaiting_prior_receipt');
  assert.deepEqual(pending.applied, []);
  let ledger = f.query('volumes', { ...north, release: 'mix-set' }, 8);
  assert.equal(ledger.volumes[0].state, 'missing');
  assert.equal(ledger.volumes[1].state, 'pending');

  // Sequence 1 (volume a) fills the gap; both drain in ordinal order.
  const drained = f.submit('va-second', 9, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 1, 'mix-set', 'a', [asset('a.txt', 'A')]), 5);
  assert.deepEqual(drained.applied.map((entry) => entry.sequence), [1, 2]);
  assert.deepEqual(drained.applied.map((entry) => entry.status),
    ['volume_confirmed', 'volume_confirmed']);
  ledger = f.query('volumes', { ...north, release: 'mix-set' }, 9);
  assert.equal(ledger.complete, true);
  assert.equal(f.query('station', north, 9).last.status, 'volume_confirmed');

  // A second, wrong transmission of the same volume only flags that volume.
  const wrongAgain = f.submit('vb-wrong', 10, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 3, 'mix-set', 'b', [asset('b.txt', 'wrong B')]));
  assert.equal(wrongAgain.status, 'volume_mismatch');
  ledger = f.query('volumes', { ...north, release: 'mix-set' }, 10);
  assert.equal(ledger.volumes[1].state, 'mismatch');
  assert.equal(ledger.volumes[0].state, 'confirmed');
  assert.equal(ledger.complete, false);

  // Re-send correct b as a new ordinal; the set can then be signed off.
  assert.equal(f.submit('vb-fixed', 11, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 4, 'mix-set', 'b', [asset('b.txt', 'B')])).status, 'volume_confirmed');
  const signoff = f.submit('mix-signoff', 12, 'northkey', 'set-signoff',
    setSignoffBody('north', 5, 'mix-set'));
  assert.equal(signoff.status, 'confirmed');
  assert.equal(f.query('station', north, 12).status, 'ready');
});

test('withdrawn incomplete set keeps received records but a late volume cannot revive it', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  const voiceSet = volumeSetDraft({
    release: 'voice-set', channel: 'voice', version: 1, sites: ['north'],
    title: '多卷语音课件',
    volumes: [
      { id: 'big-voice', title: '大型语音卷', files: [VOICE_ONE, VOICE_TWO] },
      { id: 'notes', title: '备注卷', files: [VOICE_NOTES] },
    ],
  });
  publishVolume(f, voiceSet, 1, 3);
  const voiceQuery = { ...northVoice, release: 'voice-set' };

  // One large voice volume is registered and verified before withdrawal.
  assert.equal(f.submit('voice-big', 4, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 1, 'voice-set', 'big-voice', [VOICE_ONE, VOICE_TWO], 'voice'))
    .status, 'volume_confirmed');
  let ledger = f.query('volumes', voiceQuery, 4);
  assert.equal(ledger.verified, 1);
  assert.deepEqual(ledger.owed, ['notes']);

  // Publisher withdraws the unfinished issuance early.
  const stopped = f.submit('voice-stop', 5, 'custodian', 'suspension',
    { release: 'voice-set', reason: '未完成发放，提前撤回' });
  assert.equal(stopped.status, 'suspended');

  // Already-received records remain queryable with their verdicts.
  ledger = f.query('volumes', voiceQuery, 6);
  assert.equal(ledger.usability, 'suspended');
  assert.equal(ledger.volumes[0].state, 'confirmed');
  assert.equal(ledger.canSignoff, false);
  assert.equal(f.query('receipt', { ...northVoice, sequence: 1 }, 6).status, 'volume_confirmed');
  const snapshot = f.register.history(stopped.position);
  const historical = readState(snapshot.state, 'volumes', voiceQuery, at(5));
  assert.equal(historical.volumes[0].state, 'confirmed');
  assert.equal(historical.usability, 'suspended');

  // The owed volume is supplemented after withdrawal: evidence is recorded
  // but the stopped set cannot verify or complete.
  const supplement = f.submit('voice-notes-late', 7, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 2, 'voice-set', 'notes', [VOICE_NOTES], 'voice'));
  assert.equal(supplement.status, 'volume_unavailable');
  assert.equal(supplement.applied[0].publication, 'suspended');
  const signoff = f.submit('voice-signoff-late', 8, 'northkey', 'set-signoff',
    setSignoffBody('north', 3, 'voice-set', 'voice'));
  assert.equal(signoff.status, 'set_unavailable');
  assert.equal(signoff.applied[0].publication, 'suspended');

  ledger = f.query('volumes', voiceQuery, 8);
  assert.equal(ledger.verified, 1);
  assert.equal(ledger.volumes[1].state, 'unavailable');
  assert.equal(ledger.complete, false);
  assert.equal(ledger.signoff.status, 'set_unavailable');
  assert.equal(ledger.canSignoff, false);
  assert.equal(f.query('receipt', { ...northVoice, sequence: 2 }, 8).status, 'volume_unavailable');
  assert.equal(f.query('station', northVoice, 8).status, 'suspended');
  assert.equal(f.register.audit().projection, 'verified');
});

test('a correctly measured late volume cannot complete a set withdrawn before sign-off', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  const set = volumeSetDraft({
    release: 'late-set', version: 1, sites: ['north'],
    volumes: [
      { id: 'a', files: [asset('a.txt', 'A')] },
      { id: 'b', files: [asset('b.txt', 'B')] },
    ],
  });
  publishVolume(f, set, 1, 2);
  assert.equal(f.submit('late-a', 3, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 1, 'late-set', 'a', [asset('a.txt', 'A')])).status, 'volume_confirmed');
  f.submit('late-stop', 4, 'custodian', 'suspension',
    { release: 'late-set', reason: '撤回' });
  // The final volume's observation predates the withdrawal but its signed
  // evidence is ingested afterwards (courier lag); it still matches.
  const lateB = f.submit('late-b', 6, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 2, 'late-set', 'b', [asset('b.txt', 'B')]), 3);
  assert.equal(lateB.status, 'volume_confirmed');
  // The sign-off arrives after withdrawal and the gate checks record time.
  const signoff = f.submit('late-signoff', 7, 'northkey', 'set-signoff',
    setSignoffBody('north', 3, 'late-set'), 3);
  assert.equal(signoff.status, 'set_unavailable');
  assert.equal(signoff.applied[0].atRecorded, 'suspended');
  assert.equal(f.query('station', north, 7).status, 'suspended');
});

test('volume manifest validation rejects partitions and unknown volumes', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  const badPartition = volumeSetDraft({
    release: 'bad-partition', version: 1, sites: ['north'],
    volumes: [
      { id: 'a', files: [asset('a.txt', 'A')] },
      { id: 'b', files: [asset('b.txt', 'B')] },
    ],
  });
  badPartition.files = [asset('a.txt', 'A')]; // missing b from the whole-set list
  assert.throws(() => f.submit('bad-partition', 1, 'writer', 'proposal', badPartition),
    { code: 'volume_partition' });

  const duplicatedFile = volumeSetDraft({
    release: 'dup-file', version: 1, sites: ['north'],
    volumes: [
      { id: 'a', files: [asset('same.txt', 'A')] },
      { id: 'b', files: [asset('same.txt', 'A')] },
    ],
  });
  assert.throws(() => f.submit('dup-file', 2, 'writer', 'proposal', duplicatedFile),
    { code: 'duplicate_volume_file' });

  const duplicateVolume = {
    ...volumeSetDraft({
      release: 'dup-volume', version: 1, sites: ['north'],
      volumes: [{ id: 'a', files: [asset('a.txt', 'A')] }],
    }),
    volumes: [
      { id: 'a', files: [asset('a.txt', 'A')] },
      { id: 'a', files: [asset('b.txt', 'B')] },
    ],
  };
  assert.throws(() => f.submit('dup-volume', 3, 'writer', 'proposal', duplicateVolume),
    { code: 'duplicate_item' });

  const set = volumeSetDraft({
    release: 'known-set', version: 1, sites: ['north'],
    volumes: [{ id: 'a', files: [asset('a.txt', 'A')] }],
  });
  publishVolume(f, set, 4, 6);
  const throughBefore = f.register.audit().through;
  assert.throws(() => f.submit('unknown-volume', 7, 'northkey', 'volume-receipt',
    volumeReceiptBody('north', 1, 'known-set', 'ghost', [asset('a.txt', 'A')])),
    { code: 'unknown_volume' });
  assert.equal(f.register.audit().through, throughBefore);
});

test('receipt-file bundles can carry mixed lane evidence atomically', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  const set = volumeSetDraft({
    release: 'bundle-set', version: 1, sites: ['north'],
    volumes: [
      { id: 'a', files: [asset('a.txt', 'A')] },
      { id: 'b', files: [asset('b.txt', 'B')] },
    ],
  });
  publishVolume(f, set, 1, 3);
  const first = f.signed('northkey', 'volume-receipt', 4,
    volumeReceiptBody('north', 1, 'bundle-set', 'a', [asset('a.txt', 'A')]));
  const second = f.signed('northkey', 'volume-receipt', 5,
    volumeReceiptBody('north', 2, 'bundle-set', 'b', [asset('b.txt', 'B')]));
  const signoff = f.signed('northkey', 'set-signoff', 6,
    setSignoffBody('north', 3, 'bundle-set'));
  const result = f.register.operation('bundle', at(7),
    { kind: 'receipt-file', items: [second, first, signoff, first] });
  assert.equal(result.unique, 3);
  assert.equal(result.repeated, 1);
  const lane = result.lanes.find((entry) => entry.site === 'north');
  assert.deepEqual(lane.applied.map((row) => row.status),
    ['volume_confirmed', 'volume_confirmed', 'confirmed']);
  assert.equal(f.query('station', north, 7).status, 'ready');
  assert.equal(f.register.audit().projection, 'verified');
});

test('proposal digest binds the volume partition and legacy proposals stay unchanged', () => {
  const files = [asset('a.txt', 'A'), asset('b.txt', 'B')].sort(byPath);
  const base = {
    release: 'digest-set', channel: 'starter', version: 1, title: '摘要绑定',
    sites: ['north'], files, expires: at(90),
  };
  const flatDigest = proposalDigest(base);
  const splitDigest = proposalDigest({
    ...base,
    volumes: [
      { id: 'va', title: 'A卷', files: [asset('a.txt', 'A')] },
      { id: 'vb', title: 'B卷', files: [asset('b.txt', 'B')] },
    ],
  });
  const mergedDigest = proposalDigest({
    ...base,
    volumes: [{ id: 'vm', title: '合卷', files: [asset('a.txt', 'A'), asset('b.txt', 'B')].sort(byPath) }],
  });
  assert.notEqual(flatDigest, splitDigest);
  assert.notEqual(splitDigest, mergedDigest);
  // Stripping the partition reproduces the pre-volume digest exactly.
  assert.equal(proposalDigest({ ...base, volumes: undefined }), flatDigest);
});
