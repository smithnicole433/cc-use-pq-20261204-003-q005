import { compareInventory } from '../domain/protocol.mjs';
import { requireThat } from '../domain/values.mjs';
import { releaseState } from './catalog.mjs';

// Lane evidence kinds that occupy one station/channel sequence.
export const LANE_KINDS = new Set(['receipt', 'volume-receipt', 'set-signoff']);

export function volumeOf(release, volumeId) {
  const volumes = Array.isArray(release.volumes) ? release.volumes : [];
  const volume = volumes.find((entry) => entry.id === volumeId);
  requireThat(volume, 'unknown_volume', '该稿的分卷清单中没有此卷：' + volumeId);
  return volume;
}

// Usability vocabulary aligned with catalogEntry, evaluated at an instant.
export function usabilityAt(state, release, at) {
  if (!release.approval) return 'proposed';
  if (release.approval.starts > at) return 'scheduled';
  return releaseState(state, release, at);
}

export function volumeFrames(lane, releaseId, volumeId) {
  return Object.values(lane.frames)
    .filter((frame) => frame.kind === 'volume-receipt' &&
      frame.body.release === releaseId && frame.body.volume === volumeId)
    .sort((left, right) => left.body.sequence - right.body.sequence);
}

function frameSummary(frame) {
  return {
    sequence: frame.body.sequence, observed: frame.observed, received: frame.received,
    appliedAt: frame.appliedAt, key: frame.key, digest: frame.digest,
    status: frame.outcome?.status ?? 'awaiting_prior_receipt',
    outcome: frame.outcome ?? null,
  };
}

// Derive the per-volume state of ONE approved set from signed lane evidence.
// Selection is strictly (release, volume): identical bytes in another version
// never merge into this set's progress.
export function buildVolumeLedger(release, lane) {
  const volumes = (release.volumes ?? []).map((volume) => {
    const frames = volumeFrames(lane, release.release, volume.id);
    const latest = frames.at(-1) ?? null;
    let state = 'missing';
    if (latest?.outcome) {
      if (latest.outcome.status === 'volume_confirmed') state = 'confirmed';
      else if (latest.outcome.status === 'volume_mismatch') state = 'mismatch';
      else if (latest.outcome.status === 'volume_unavailable') state = 'unavailable';
      else state = latest.outcome.status;
    } else if (latest) {
      state = 'pending';
    }
    return {
      id: volume.id, title: volume.title, files: volume.files,
      state, attempts: frames.length,
      latest: latest ? frameSummary(latest) : null,
    };
  });
  const signoffFrames = Object.values(lane.frames)
    .filter((frame) => frame.kind === 'set-signoff' && frame.body.release === release.release)
    .sort((left, right) => left.body.sequence - right.body.sequence);
  const latestSignoff = signoffFrames.at(-1) ?? null;
  const verified = volumes.filter((volume) => volume.state === 'confirmed').length;
  const owed = volumes.filter((volume) => volume.state !== 'confirmed').map((volume) => volume.id);
  return {
    release: release.release, channel: release.channel, version: release.version,
    digest: release.digest,
    volumes, required: volumes.length, verified, owed,
    complete: volumes.length > 0 && owed.length === 0,
    signoff: latestSignoff ? frameSummary(latestSignoff) : null,
  };
}

// Compact progress carried by the station readiness view.
export function volumeSummary(release, lane) {
  if (!release || !Array.isArray(release.volumes) || release.volumes.length === 0) return null;
  const ledger = buildVolumeLedger(release, lane);
  return {
    required: ledger.required, verified: ledger.verified, owed: ledger.owed,
    complete: ledger.complete, signoff: ledger.signoff?.status ?? null,
  };
}

// Adjudicate one independently reported volume against THAT volume's manifest.
export function decideVolume(state, release, frame) {
  const { volume: volumeId, files } = frame.body;
  const volume = volumeOf(release, volumeId);
  const publication = usabilityAt(state, release, frame.observed);
  if (publication !== 'published') {
    return { status: 'volume_unavailable', volume: volumeId, publication, expected: release.release };
  }
  const difference = compareInventory(volume.files, files);
  if (Object.values(difference).some((items) => items.length)) {
    return { status: 'volume_mismatch', volume: volumeId, difference };
  }
  return { status: 'volume_confirmed', volume: volumeId, digest: release.digest };
}

// Whole-set sign-off is the only action that replaces the station's current
// installed version. It requires every required volume to have a latest
// confirmed receipt scoped to this release, and the set still approved and
// usable both at the site observation and at ledger ingestion.
export function decideSetSignoff(state, release, lane, frame, received) {
  const ledger = buildVolumeLedger(release, lane);
  const observedStatus = usabilityAt(state, release, frame.observed);
  const recordedStatus = usabilityAt(state, release, received);
  if (observedStatus !== 'published' || recordedStatus !== 'published') {
    return {
      status: 'set_unavailable',
      publication: recordedStatus === 'published' ? observedStatus : recordedStatus,
      atObserved: observedStatus, atRecorded: recordedStatus,
    };
  }
  if (!ledger.complete) {
    return {
      status: 'set_incomplete',
      missing: ledger.owed,
      volumes: Object.fromEntries(ledger.volumes.map((volume) => [volume.id, volume.state])),
    };
  }
  return {
    status: 'confirmed', digest: release.digest,
    set: { release: release.release, volumes: ledger.volumes.map((volume) => volume.id) },
  };
}
