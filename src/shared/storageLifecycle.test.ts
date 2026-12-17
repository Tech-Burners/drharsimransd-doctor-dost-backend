// infra/s3/lifecycle.json (client 2026-12-17: recordings and photos to Standard-IA after 90 days)
// must cover exactly the prefixes the code writes, and must never expire objects: deletion is the
// app's retention job, driven by admin-editable settings (photoRetentionYears, recordings 3 years).
import fs from 'fs';
import path from 'path';
import { CALL_PHOTO_KEY_PREFIX, RECORDING_KEY_PREFIX } from './storage';
import { photoKeyPrefix } from '../app/modules/callPhoto/callPhoto.constants';

type Rule = {
  Status: string;
  Filter: { And: { Prefix: string; ObjectSizeGreaterThan?: number } };
  Transitions: Array<{ Days: number; StorageClass: string }>;
  Expiration?: unknown;
  NoncurrentVersionExpiration?: unknown;
};

const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../../infra/s3/lifecycle.json'), 'utf8')) as { Rules: Rule[] };

describe('S3 lifecycle configuration', () => {
  it('moves call photos and recordings to STANDARD_IA after 90 days', () => {
    const byPrefix = new Map(config.Rules.map((r) => [r.Filter.And.Prefix, r]));
    expect([...byPrefix.keys()].sort()).toEqual([CALL_PHOTO_KEY_PREFIX, RECORDING_KEY_PREFIX].sort());
    for (const rule of config.Rules) {
      expect(rule.Status).toBe('Enabled');
      expect(rule.Transitions).toEqual([{ Days: 90, StorageClass: 'STANDARD_IA' }]);
      // Standard-IA bills small objects as 128 KB: thumbnails stay in Standard.
      expect(rule.Filter.And.ObjectSizeGreaterThan).toBe(131072);
    }
  });

  it('never expires anything (retention is the app job, from settings)', () => {
    for (const rule of config.Rules) {
      expect(rule.Expiration).toBeUndefined();
      expect(rule.NoncurrentVersionExpiration).toBeUndefined();
    }
  });

  it('the photo keys the code writes fall under the rule\'s prefix', () => {
    expect(photoKeyPrefix('p1', 'x1').startsWith(CALL_PHOTO_KEY_PREFIX)).toBe(true);
  });
});
