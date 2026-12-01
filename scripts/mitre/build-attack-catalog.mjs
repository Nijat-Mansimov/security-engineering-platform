#!/usr/bin/env node
// Builds the compact MITRE ATT&CK Enterprise catalogue used by the platform
// from the official STIX 2.1 bundle (mitre-attack/attack-stix-data).
//
//   node scripts/mitre/build-attack-catalog.mjs 19.2
//
// Output: database/seeds/mitre/enterprise-attack.json (committed). Only
// non-revoked, non-deprecated tactics and (sub-)techniques are kept.
// ATT&CK® is a registered trademark of The MITRE Corporation; data © MITRE,
// used under the ATT&CK Terms of Use (attribution in docs/detection/README.md).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const version = process.argv[2];
if (!/^\d+\.\d+$/.test(version ?? '')) {
  console.error('usage: build-attack-catalog.mjs <attack-version e.g. 19.2>');
  process.exit(1);
}
const url = `https://raw.githubusercontent.com/mitre-attack/attack-stix-data/master/enterprise-attack/enterprise-attack-${version}.json`;
const response = await fetch(url);
if (!response.ok) throw new Error(`download failed: ${response.status}`);
const raw = Buffer.from(await response.arrayBuffer());
const bundle = JSON.parse(raw.toString('utf8'));

const externalId = (o) =>
  o.external_references?.find((r) => r.source_name === 'mitre-attack')?.external_id;
const active = (o) => !o.revoked && !o.x_mitre_deprecated;

const tacticsObjects = bundle.objects.filter((o) => o.type === 'x-mitre-tactic' && active(o));
const matrix = bundle.objects.find((o) => o.type === 'x-mitre-matrix');
const order = new Map((matrix?.tactic_refs ?? []).map((ref, i) => [ref, i]));
const tactics = tacticsObjects
  .map((t) => ({
    id: externalId(t),
    shortName: t.x_mitre_shortname,
    name: t.name,
    order: order.get(t.id) ?? 99,
  }))
  .sort((a, b) => a.order - b.order)
  .map(({ id, shortName, name }, i) => ({ id, shortName, name, order: i + 1 }));

const techniques = bundle.objects
  .filter((o) => o.type === 'attack-pattern' && active(o) && externalId(o))
  .map((t) => {
    const id = externalId(t);
    return {
      id,
      name: t.name,
      parentId: t.x_mitre_is_subtechnique ? id.split('.')[0] : null,
      tactics: (t.kill_chain_phases ?? [])
        .filter((k) => k.kill_chain_name === 'mitre-attack')
        .map((k) => k.phase_name)
        .sort(),
      platforms: (t.x_mitre_platforms ?? []).slice().sort(),
    };
  })
  .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));

const catalog = {
  source: 'MITRE ATT&CK Enterprise',
  version,
  sourceUrl: url,
  sourceSha256: createHash('sha256').update(raw).digest('hex'),
  tactics,
  techniques,
};
writeFileSync(
  'database/seeds/mitre/enterprise-attack.json',
  `${JSON.stringify(catalog, null, 1)}\n`,
);
console.log(`ATT&CK ${version}: ${tactics.length} tactics, ${techniques.length} techniques`);
