import { siteChannel } from '../domain/roster.mjs';
import { id, requireThat, shape } from '../domain/values.mjs';
import { releaseById } from '../distribution/catalog.mjs';
import { laneFor } from '../distribution/receipts.mjs';
import { buildVolumeLedger, usabilityAt } from '../distribution/volumes.mjs';

// Answer: which volumes belong to this approved issuance, which files each
// requires, what the station has verified for THIS release, and what is owed.
export function volumes(state, query, at) {
  shape(query, '分卷发放核对', ['site', 'channel', 'release']);
  const site = id(query.site, '站点');
  const channel = id(query.channel, '渠道');
  siteChannel(state, site, channel);
  const release = releaseById(state, id(query.release, '稿号'));
  requireThat(release.channel === channel && release.sites.includes(site),
    'receipt_target', '此课件稿没有发往此站点及渠道');
  requireThat(Array.isArray(release.volumes) && release.volumes.length > 0,
    'not_volume_set', '此稿不是分卷发放的整套课件');
  const lane = laneFor(state, site, channel);
  const ledger = buildVolumeLedger(release, lane);
  const usability = usabilityAt(state, release, at);
  return {
    site, channel, at, usability,
    ...ledger,
    canSignoff: ledger.complete && usability === 'published',
  };
}
