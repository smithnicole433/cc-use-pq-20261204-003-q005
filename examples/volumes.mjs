import { at } from './scenario.mjs';

// Build a proposal body whose release is a strict partition into volumes.
// Each volume carries its own measured file list; the top-level `files` is the
// sorted union so the existing whole-set digest and receipt checks still apply.
export function volumeSetDraft({
  release, version = 1, channel = 'starter', sites, title, volumes, expires = at(90),
}) {
  const members = new Map();
  for (const volume of volumes) {
    for (const file of volume.files) {
      members.set(file.path, file);
    }
  }
  const files = [...members.values()].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return {
    release, channel, version,
    title: title ?? '分卷培训课件 ' + release,
    sites, files, expires,
    volumes: volumes.map((volume) => ({
      id: volume.id,
      title: volume.title ?? volume.id,
      files: volume.files,
    })),
  };
}

// A station's independently measured pickup of ONE volume of ONE approved set.
export function volumeReceiptBody(site, sequence, release, volume, files, channel = 'starter') {
  return { site, channel, sequence, release, volume, files };
}

// The station's whole-set sign-off after every required volume is verified.
export function setSignoffBody(site, sequence, release, channel = 'starter', note) {
  return {
    site, channel, sequence, release,
    ...(note ? { note } : {}),
  };
}

// The legacy whole-file receipt used by the previous approved version still
// installed at a station.
export function wholeReceiptBody(site, sequence, release, files, channel = 'starter', state = 'installed') {
  const body = { site, channel, sequence, release, state };
  if (state === 'installed') body.files = files;
  return body;
}

export const byPath = (left, right) =>
  (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
