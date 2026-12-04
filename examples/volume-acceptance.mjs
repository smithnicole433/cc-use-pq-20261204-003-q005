// q005 acceptance: actually run one multi-volume courseware issuance through
// the project CLI — real per-volume directories are measured with `measure`,
// signed evidence is submitted to the SQLite ledger, and every required beat
// is checked through the query views.
//
// Story:
//   1. primer-one (v1, two volumes) is already installed at north and south.
//   2. primer-two (v2, three volumes; its guide volume is byte-identical to
//      the old guide volume) is approved for north only.
//   3. Volumes arrive partially and out of manifest order; the big voice
//      volume verifies first.
//   4. The old safety volume is mistakenly delivered as the new safety volume
//      -> only that volume is discrepant; a case is opened.
//   5. The correct safety volume is re-sent and the R2-scoped guide volume
//      is registered (identical bytes do not transfer from the old release).
//   6. Whole-set sign-off replaces north's current version; the case closes;
//      south keeps using primer-one.
//   7. A second incomplete voice-channel issuance is withdrawn early: records
//      stay queryable, but the supplemented volume and sign-off cannot revive it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { at, scenario, withFolder } from './scenario.mjs';
import { setSignoffBody, volumeReceiptBody, volumeSetDraft, wholeReceiptBody, byPath } from './volumes.mjs';

const entry = fileURLToPath(new URL('../bin/lesson-receipts.mjs', import.meta.url));

const GUIDE_TEXT = '社区语音助手使用指南';
const OLD_SAFETY_TEXT = '核对来电与真实服务台信息';
const NEW_SAFETY_TEXT = '核对来电与真实服务台信息（2026 新版）';
const VOICE_OPENING = 'SYNTHETIC-VOICE-VOLUME-01-OPENING';
const VOICE_GUIDE = 'SYNTHETIC-VOICE-VOLUME-02-GUIDE';
const NOTES_TEXT = '语音导学备注：音量与回放核对要点';

withFolder((folder) => {
  const kit = join(folder, 'kit');
  const dirs = {
    oldGuide: join(kit, 'old-guide'),
    oldSafety: join(kit, 'old-safety'),
    newGuide: join(kit, 'new-guide'),
    newVoice: join(kit, 'new-voice'),
    newSafety: join(kit, 'new-safety'),
    voiceNotes: join(kit, 'voice-notes'),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const write = (dir, name, content) => writeFileSync(join(dir, name), content, 'utf8');
  write(dirs.oldGuide, 'guide.txt', GUIDE_TEXT);
  write(dirs.newGuide, 'guide.txt', GUIDE_TEXT); // byte-identical across versions
  write(dirs.oldSafety, 'notice.txt', OLD_SAFETY_TEXT);
  write(dirs.newSafety, 'notice.txt', NEW_SAFETY_TEXT);
  write(dirs.newVoice, '01-opening.mp3', VOICE_OPENING);
  write(dirs.newVoice, '02-guide.mp3', VOICE_GUIDE);
  write(dirs.voiceNotes, 'notes.txt', NOTES_TEXT);

  // The publisher/station measurement path hashes each stable volume directory.
  function measure(folderPath) {
    const child = spawnSync(process.execPath, [entry, 'measure', folderPath], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout).files;
  }
  const oldGuideFiles = measure(dirs.oldGuide);
  const oldSafetyFiles = measure(dirs.oldSafety);
  const newGuideFiles = measure(dirs.newGuide);
  const newVoiceFiles = measure(dirs.newVoice);
  const newSafetyFiles = measure(dirs.newSafety);
  const voiceNotesFiles = measure(dirs.voiceNotes);
  assert.deepEqual(newGuideFiles, oldGuideFiles, '跨版本相同卷的实测摘要应一致');

  const { signed, roster } = scenario();
  const db = join(folder, 'volume-delivery.sqlite');
  let writes = 0;

  function invoke(args, input) {
    const child = spawnSync(process.execPath, [entry, ...args], {
      input: input === undefined ? undefined : JSON.stringify(input),
      encoding: 'utf8',
      timeout: 60000,
    });
    assert.equal(child.status, 0, `CLI failed: ${child.stderr}`);
    return JSON.parse(child.stdout);
  }
  const op = (verb, request, minute, input) => {
    writes += 1;
    return invoke([db, verb, request, at(minute), '-'], input);
  };
  const submit = (request, received, key, kind, captured, body) =>
    op('submit', request, received, signed(key, kind, captured, body));
  const query = (view, input, minute) => invoke([db, 'query', view, at(minute), '-'], input);
  const volumeQuery = (site, channel, release, minute) =>
    query('volumes', { site, channel, release }, minute);

  op('init', 'initialize', 0, roster);

  // ---- Previous approved version, already installed at both stations ----
  const primerOne = volumeSetDraft({
    release: 'primer-one', version: 1, sites: ['north', 'south'],
    volumes: [
      { id: 'guide', title: '基础导读卷', files: oldGuideFiles },
      { id: 'safety', title: '安全核对卷', files: oldSafetyFiles },
    ],
  });
  const r1Proposal = submit('r1-proposal', 1, 'writer', 'proposal', 1, primerOne);
  submit('r1-approval', 2, 'reviewer', 'approval', 2,
    { release: 'primer-one', digest: r1Proposal.digest, starts: at(3) });
  const oldWholeFiles = [...oldGuideFiles, ...oldSafetyFiles].sort(byPath);
  assert.equal(submit('north-old', 4, 'northkey', 'receipt', 4,
    wholeReceiptBody('north', 1, 'primer-one', oldWholeFiles)).status, 'confirmed');
  assert.equal(submit('south-old', 5, 'southkey', 'receipt', 5,
    wholeReceiptBody('south', 1, 'primer-one', oldWholeFiles)).status, 'confirmed');
  assert.equal(query('station', { site: 'south', channel: 'starter' }, 6).status, 'ready');

  // ---- New multi-volume version for north only ----
  const primerTwo = volumeSetDraft({
    release: 'primer-two', version: 2, sites: ['north'],
    volumes: [
      { id: 'guide', title: '基础导读卷', files: newGuideFiles },
      { id: 'voice', title: '语音导学卷', files: newVoiceFiles },
      { id: 'safety', title: '安全核对卷', files: newSafetyFiles },
    ],
  });
  const r2Proposal = submit('r2-proposal', 6, 'writer', 'proposal', 6, primerTwo);
  submit('r2-approval', 7, 'reviewer', 'approval', 7,
    { release: 'primer-two', digest: r2Proposal.digest, starts: at(9) });

  assert.equal(query('station', { site: 'north', channel: 'starter' }, 8).expected, 'primer-one');
  const releaseView = query('release', { release: 'primer-two' }, 9);
  assert.equal(releaseView.status, 'published');
  assert.deepEqual(releaseView.volumes.map((volume) => volume.id), ['guide', 'voice', 'safety']);

  // Beat 1: partial arrival — the large voice volume is registered first.
  const voiceArrival = submit('r2-voice-1', 9, 'northkey', 'volume-receipt', 9,
    volumeReceiptBody('north', 2, 'primer-two', 'voice', newVoiceFiles));
  assert.equal(voiceArrival.status, 'volume_confirmed');
  let ledger = volumeQuery('north', 'starter', 'primer-two', 9);
  assert.equal(ledger.verified, 1);
  assert.deepEqual(ledger.owed, ['guide', 'safety']);

  // Beat 2: the same-content OLD safety volume is mistakenly delivered as
  // the new safety volume. Only the safety volume raises an exception.
  const wrongOldSafety = submit('r2-safety-old', 10, 'northkey', 'volume-receipt', 10,
    volumeReceiptBody('north', 3, 'primer-two', 'safety', oldSafetyFiles));
  assert.equal(wrongOldSafety.status, 'volume_mismatch');
  assert.deepEqual(wrongOldSafety.applied[0].difference.changed, ['notice.txt']);
  ledger = volumeQuery('north', 'starter', 'primer-two', 10);
  assert.equal(ledger.volumes.find((v) => v.id === 'safety').state, 'mismatch');
  assert.equal(ledger.volumes.find((v) => v.id === 'voice').state, 'confirmed');
  assert.equal(ledger.volumes.find((v) => v.id === 'guide').state, 'missing');

  submit('case-safety', 11, 'supervisor', 'case-open', 11,
    { case: 'safety-wrong', site: 'north', channel: 'starter', sequence: 3,
      note: '旧版安全卷误交为新版安全卷，仅该卷目录不符' });

  // Beat 3a: re-send the correct new safety volume; independent re-verification.
  const safetyResend = submit('r2-safety-new', 12, 'northkey', 'volume-receipt', 12,
    volumeReceiptBody('north', 4, 'primer-two', 'safety', newSafetyFiles));
  assert.equal(safetyResend.status, 'volume_confirmed');
  ledger = volumeQuery('north', 'starter', 'primer-two', 12);
  const safetyVolume = ledger.volumes.find((v) => v.id === 'safety');
  assert.equal(safetyVolume.state, 'confirmed');
  assert.equal(safetyVolume.attempts, 2);

  // The guide volume has identical bytes in both versions, but the old
  // release's verified record must not count toward this issuance.
  assert.equal(ledger.volumes.find((v) => v.id === 'guide').state, 'missing');
  const oldRelease = query('release', { release: 'primer-one' }, 12);
  const newRelease = query('release', { release: 'primer-two' }, 12);
  assert.equal(oldRelease.volumes[0].files[0].sha256, newRelease.volumes[0].files[0].sha256);

  // A fresh R2-scoped signed pickup of the identical guide volume is what
  // actually verifies it for this distribution.
  assert.equal(submit('r2-guide-1', 13, 'northkey', 'volume-receipt', 13,
    volumeReceiptBody('north', 5, 'primer-two', 'guide', newGuideFiles)).status, 'volume_confirmed');

  // Beat 3b: all required volumes verified and the set still approved ->
  // whole-set sign-off replaces the current installed version at north.
  const signoff = submit('r2-signoff', 14, 'northkey', 'set-signoff', 14,
    setSignoffBody('north', 6, 'primer-two', 'starter', '三卷齐备，逐卷复验后整套签收'));
  assert.equal(signoff.status, 'confirmed');
  const northStation = query('station', { site: 'north', channel: 'starter' }, 15);
  assert.equal(northStation.status, 'ready');
  assert.equal(northStation.expected, 'primer-two');
  assert.equal(northStation.last.sequence, 6);

  const closed = submit('case-close-safety', 15, 'supervisor', 'case-close', 15,
    { case: 'safety-wrong', sequence: 6, note: '补发新版安全卷并完成整套签收' });
  assert.equal(closed.state, 'closed');

  // Beat 4: the other station was not targeted by the new set and still
  // uses the original approved version.
  const southStation = query('station', { site: 'south', channel: 'starter' }, 15);
  assert.equal(southStation.status, 'ready');
  assert.equal(southStation.expected, 'primer-one');

  ledger = volumeQuery('north', 'starter', 'primer-two', 15);
  assert.equal(ledger.complete, true);
  assert.equal(ledger.canSignoff, true);
  assert.equal(ledger.signoff.status, 'confirmed');
  const r2Final = ledger;

  // ---- Early withdrawal of an incomplete voice-channel issuance ----------
  const voiceSet = volumeSetDraft({
    release: 'voice-set', channel: 'voice', version: 1, sites: ['north'],
    title: '多卷语音导学课件',
    volumes: [
      { id: 'big-voice', title: '大型语音卷', files: newVoiceFiles },
      { id: 'notes', title: '备注卷', files: voiceNotesFiles },
    ],
  });
  const voiceProposal = submit('voice-proposal', 20, 'writer', 'proposal', 20, voiceSet);
  submit('voice-approval', 21, 'reviewer', 'approval', 21,
    { release: 'voice-set', digest: voiceProposal.digest, starts: at(22) });
  assert.equal(submit('voice-big-1', 23, 'northkey', 'volume-receipt', 23,
    volumeReceiptBody('north', 1, 'voice-set', 'big-voice', newVoiceFiles, 'voice')).status,
  'volume_confirmed');
  ledger = volumeQuery('north', 'voice', 'voice-set', 23);
  assert.deepEqual(ledger.owed, ['notes']);

  const withdrawal = submit('voice-suspend', 24, 'custodian', 'suspension', 24,
    { release: 'voice-set', reason: '本次分卷发放未完成，发布人员提前撤回' });
  assert.equal(withdrawal.status, 'suspended');

  // Received records remain queryable after withdrawal, including history
  // reconstructed at the withdrawal log position.
  ledger = volumeQuery('north', 'voice', 'voice-set', 25);
  assert.equal(ledger.usability, 'suspended');
  assert.equal(ledger.volumes[0].state, 'confirmed');
  const historyAtStop = invoke(
    [db, 'as-known', String(withdrawal.position), 'volumes', at(24), '-'],
    { site: 'north', channel: 'voice', release: 'voice-set' });
  assert.equal(historyAtStop.through, withdrawal.position);
  assert.equal(historyAtStop.result.volumes[0].state, 'confirmed');
  const voiceHistory = query('delivery-history', { site: 'north', channel: 'voice' }, 25);
  assert.equal(voiceHistory.items[0].status, 'volume_confirmed');

  // Supplementing the last owed volume after withdrawal is recorded but can
  // no longer verify the set; the sign-off is refused as unavailable.
  const lateNotes = submit('voice-notes-late', 26, 'northkey', 'volume-receipt', 26,
    volumeReceiptBody('north', 2, 'voice-set', 'notes', voiceNotesFiles, 'voice'));
  assert.equal(lateNotes.status, 'volume_unavailable');
  const lateSignoff = submit('voice-signoff-late', 27, 'northkey', 'set-signoff', 27,
    setSignoffBody('north', 3, 'voice-set', 'voice'));
  assert.equal(lateSignoff.status, 'set_unavailable');
  ledger = volumeQuery('north', 'voice', 'voice-set', 27);
  assert.equal(ledger.verified, 1);
  assert.equal(ledger.complete, false);
  assert.equal(ledger.signoff.status, 'set_unavailable');
  assert.equal(query('station', { site: 'north', channel: 'voice' }, 27).status, 'suspended');
  assert.equal(query('receipt', { site: 'north', channel: 'voice', sequence: 1 }, 27).status,
    'volume_confirmed');

  const audit = invoke([db, 'audit']);
  assert.equal(audit.projection, 'verified');
  assert.equal(audit.through, writes);

  console.log(JSON.stringify({
    main: {
      firstVerified: 1,
      firstOwed: ['guide', 'safety'],
      wrongVolume: 'safety',
      wrongStatus: 'volume_mismatch',
      case: 'closed',
      r2Verified: r2Final.verified,
      r2Signoff: r2Final.signoff.status,
      north: `${northStation.status}:${northStation.expected}`,
      south: `${southStation.status}:${southStation.expected}`,
    },
    withdrawal: {
      confirmedBeforeStop: 1,
      historyAtStop: historyAtStop.result.volumes[0].state,
      lateSupplement: lateNotes.status,
      lateSignoff: lateSignoff.status,
      northVoiceStation: query('station', { site: 'north', channel: 'voice' }, 27).status,
    },
    audit: `${audit.projection}:${audit.through}`,
  }));
});
