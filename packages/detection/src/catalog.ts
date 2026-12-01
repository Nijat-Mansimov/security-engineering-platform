/** MITRE ATT&CK catalogue lookups needed for validation. */
export interface AttackCatalog {
  version: string;
  tactics: ReadonlyMap<string, { shortName: string; name: string }>;
  tacticIdByShortName: ReadonlyMap<string, string>;
  techniques: ReadonlyMap<string, { name: string; tactics: readonly string[] }>;
}

export interface AttackCatalogData {
  version: string;
  tactics: { id: string; shortName: string; name: string }[];
  techniques: { id: string; name: string; tactics: string[] }[];
}

export function buildCatalog(data: AttackCatalogData): AttackCatalog {
  return {
    version: data.version,
    tactics: new Map(data.tactics.map((t) => [t.id, { shortName: t.shortName, name: t.name }])),
    tacticIdByShortName: new Map(data.tactics.map((t) => [t.shortName, t.id])),
    techniques: new Map(data.techniques.map((t) => [t.id, { name: t.name, tactics: t.tactics }])),
  };
}
