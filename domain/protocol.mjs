import {
  choice, compare, digest, hash, id, instant, integer, list, requireThat, shape, text,
} from './values.mjs';

const kinds = [
  'proposal', 'approval', 'suspension', 'revocation', 'receipt',
  'volume-receipt', 'set-signoff', 'case-open', 'case-close',
];

export function fileName(value, label) {
  requireThat(typeof value === 'string' && value.length <= 160 &&
    value.split('/').every((part) => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(part)),
  'bad_file', label + ' 须为课件根目录中的规范路径');
  return value;
}

function asset(raw, label) {
  shape(raw, label, ['path', 'bytes', 'sha256']);
  return {
    path: fileName(raw.path, label),
    bytes: integer(raw.bytes, 1, 16 * 1024 * 1024, label + '.bytes'),
    sha256: digest(raw.sha256, label),
  };
}

export function inventory(raw, minimum = 1) {
  const files = list(raw, minimum, 200, '文件清单', asset, (file) => file.path);
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  requireThat(total <= 64 * 1024 * 1024, 'bundle_size', '课件超出 64 MiB');
  const sorted = files.sort((left, right) => compare(left.path, right.path));
  const names = new Set(sorted.map((file) => file.path));
  for (const file of sorted) {
    const segments = file.path.split('/');
    for (let end = 1; end < segments.length; end++) {
      requireThat(!names.has(segments.slice(0, end).join('/')),
        'file_parent', '清单中的文件不能同时为目录');
    }
  }
  return sorted;
}

function volumeEntry(raw, label) {
  shape(raw, label, ['id', 'files'], ['title']);
  return {
    id: id(raw.id, label + '.id'),
    title: raw.title === undefined ? id(raw.id, label + '.title') : text(raw.title, label + '.title', 120),
    files: inventory(raw.files, 1),
  };
}

function proposal(raw) {
  shape(raw, '编审稿', ['release', 'channel', 'version', 'title', 'sites', 'files', 'expires'], ['volumes']);
  const files = inventory(raw.files);
  const volumes = raw.volumes === undefined
    ? undefined
    : list(raw.volumes, 1, 50, '分卷清单', volumeEntry, (volume) => volume.id);
  if (volumes) {
    // The volumes are a strict partition of the approved complete set: every
    // declared file belongs to exactly one volume with identical measurements.
    const members = new Map();
    for (const volume of volumes) {
      for (const file of volume.files) {
        requireThat(!members.has(file.path), 'duplicate_volume_file',
          '同一文件不能分属多个卷：' + file.path);
        members.set(file.path, file);
      }
    }
    requireThat(members.size === files.length, 'volume_partition',
      '分卷文件集合须与整套 files 清单完全一致');
    for (const file of files) {
      const member = members.get(file.path);
      requireThat(member && member.bytes === file.bytes && member.sha256 === file.sha256,
        'volume_partition', '分卷文件须与整套清单的路径、长度和摘要一致：' + file.path);
    }
  }
  return {
    release: id(raw.release, '稿号'), channel: id(raw.channel, '渠道'),
    version: integer(raw.version, 1, 1_000_000, '发布版本'),
    title: text(raw.title, '课件名称'),
    sites: list(raw.sites, 1, 100, '目标站点', id, (entry) => entry).sort(compare),
    files, expires: instant(raw.expires, '稿件截止'),
    ...(volumes ? { volumes } : {}),
  };
}

function approval(raw) {
  shape(raw, '批准', ['release', 'digest', 'starts']);
  return {
    release: id(raw.release, '稿号'),
    digest: digest(raw.digest, '审阅摘要'),
    starts: instant(raw.starts, '生效时间'),
  };
}

function suspension(raw) {
  shape(raw, '停用', ['release', 'reason']);
  return { release: id(raw.release, '稿号'), reason: text(raw.reason, '停用原因') };
}

function revocation(raw) {
  shape(raw, '资格撤回', ['key', 'reason']);
  return { key: id(raw.key, '资格代号'), reason: text(raw.reason, '撤回原因') };
}

function receipt(raw) {
  shape(raw, '站点回执', ['site', 'channel', 'sequence', 'release', 'state'], ['files']);
  const state = choice(raw.state, ['installed', 'removed'], '回执状态');
  requireThat(state === 'installed' ? Object.hasOwn(raw, 'files') : !Object.hasOwn(raw, 'files'),
    'receipt_files', '安装需实测清单，移除只登记目标稿');
  return {
    site: id(raw.site, '站点'), channel: id(raw.channel, '渠道'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '连续序号'),
    release: id(raw.release, '稿号'), state,
    ...(state === 'installed' ? { files: inventory(raw.files, 0) } : {}),
  };
}

function volumeReceipt(raw) {
  shape(raw, '分卷回执', ['site', 'channel', 'sequence', 'release', 'volume', 'files']);
  return {
    site: id(raw.site, '站点'), channel: id(raw.channel, '渠道'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '连续序号'),
    release: id(raw.release, '稿号'), volume: id(raw.volume, '卷号'),
    files: inventory(raw.files, 0),
  };
}

function setSignoff(raw) {
  shape(raw, '整套签收', ['site', 'channel', 'sequence', 'release'], ['note']);
  return {
    site: id(raw.site, '站点'), channel: id(raw.channel, '渠道'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '连续序号'),
    release: id(raw.release, '稿号'),
    ...(raw.note === undefined ? {} : { note: text(raw.note, '签收备注') }),
  };
}

function caseOpen(raw) {
  shape(raw, '异常立案', ['case', 'site', 'channel', 'sequence', 'note']);
  return {
    case: id(raw.case, '案号'), site: id(raw.site, '站点'), channel: id(raw.channel, '渠道'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '异常序号'),
    note: text(raw.note, '异常备注'),
  };
}

function caseClose(raw) {
  shape(raw, '异常结案', ['case', 'sequence', 'note']);
  return {
    case: id(raw.case, '案号'),
    sequence: integer(raw.sequence, 1, Number.MAX_SAFE_INTEGER - 1, '恢复序号'),
    note: text(raw.note, '结案备注'),
  };
}

const decoders = {
  proposal, approval, suspension, revocation, receipt,
  'volume-receipt': volumeReceipt, 'set-signoff': setSignoff,
  'case-open': caseOpen, 'case-close': caseClose,
};

export function envelope(raw) {
  shape(raw, '签署材料', ['kind', 'authority', 'key', 'at', 'body', 'signature']);
  const kind = choice(raw.kind, kinds, '材料类型');
  return {
    kind, authority: id(raw.authority, '机构'), key: id(raw.key, '资格'),
    time: instant(raw.at), body: decoders[kind](raw.body), signature: raw.signature,
    original: raw,
  };
}

export function proposalDigest(body) {
  // The reviewed digest binds the complete set and, when split into volumes,
  // the exact per-volume partition and each volume's file measurements.
  return hash({
    release: body.release, channel: body.channel, version: body.version, title: body.title,
    sites: body.sites, files: body.files, expires: body.expires,
    ...(body.volumes ? { volumes: body.volumes } : {}),
  });
}

export function compareInventory(expected, actual) {
  const delivered = new Map(actual.map((file) => [file.path, file]));
  const wanted = new Set(expected.map((file) => file.path));
  const missing = [];
  const changed = [];
  for (const file of expected) {
    const found = delivered.get(file.path);
    if (!found) missing.push(file.path);
    else if (found.bytes !== file.bytes || found.sha256 !== file.sha256) changed.push(file.path);
  }
  return {
    missing, changed,
    unexpected: actual.filter((file) => !wanted.has(file.path)).map((file) => file.path),
  };
}
