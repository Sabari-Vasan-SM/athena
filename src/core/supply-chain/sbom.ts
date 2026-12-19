import crypto from 'node:crypto';
import type { Component, ComponentScope } from './types.js';

export const SBOM_FORMATS = ['cyclonedx', 'spdx'] as const;
export type SbomFormat = (typeof SBOM_FORMATS)[number];

export interface SbomOptions {
  projectName: string;
  projectVersion?: string;
  toolVersion: string;
  /** Deterministic default (`1970-01-01T00:00:00.000Z`) so identical inputs produce identical output. */
  timestamp?: string;
}

const DEFAULT_TIMESTAMP = '1970-01-01T00:00:00.000Z';

function deterministicUuid(seed: string): string {
  const hex = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 32);
  // Format as UUIDv4-shaped identifier deterministically
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function sortedComponents(components: Component[]): Component[] {
  return [...components].sort((a, b) => a.purl.localeCompare(b.purl) || a.manifest.localeCompare(b.manifest));
}

function cyclonedxScope(scope: ComponentScope): 'required' | 'optional' | 'excluded' {
  if (scope === 'dev') return 'optional';
  return 'required';
}

function spdxId(raw: string): string {
  return `SPDXRef-${raw.replace(/[^A-Za-z0-9.-]/g, '-')}`;
}

/**
 * Render a deterministic CycloneDX 1.6 JSON SBOM (zero external dependencies).
 */
export function renderCycloneDx(components: Component[], opts: SbomOptions): Record<string, unknown> {
  const sorted = sortedComponents(components);
  const seed = JSON.stringify({ name: opts.projectName, version: opts.projectVersion ?? '', purls: sorted.map((c) => c.purl) });
  const rootRef = `pkg:generic/${encodeURIComponent(opts.projectName)}@${encodeURIComponent(opts.projectVersion ?? '0.0.0')}`;

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: `urn:uuid:${deterministicUuid(seed)}`,
    version: 1,
    metadata: {
      timestamp: opts.timestamp ?? DEFAULT_TIMESTAMP,
      tools: {
        components: [
          {
            type: 'application',
            name: 'athena',
            version: opts.toolVersion,
          },
        ],
      },
      component: {
        type: 'application',
        'bom-ref': rootRef,
        name: opts.projectName,
        ...(opts.projectVersion ? { version: opts.projectVersion } : {}),
      },
    },
    components: sorted.map((c) => ({
      type: 'library',
      'bom-ref': `${c.purl}#${c.manifest}`,
      name: c.name,
      version: c.version,
      purl: c.purl,
      scope: cyclonedxScope(c.scope),
      ...(c.hashes.length ? { hashes: c.hashes.map((h) => ({ alg: h.alg, content: h.value })) } : {}),
      ...(c.licenses.length ? { licenses: c.licenses.map((l) => ({ license: { id: l } })) } : {}),
      properties: [
        { name: 'athena:ecosystem', value: c.ecosystem },
        { name: 'athena:manifest', value: c.manifest },
        { name: 'athena:scope', value: c.scope },
      ],
    })),
    dependencies: [
      {
        ref: rootRef,
        dependsOn: sorted.map((c) => `${c.purl}#${c.manifest}`),
      },
    ],
  };
}

/**
 * Render a deterministic SPDX 2.3 JSON SBOM (zero external dependencies).
 */
export function renderSpdx(components: Component[], opts: SbomOptions): Record<string, unknown> {
  const sorted = sortedComponents(components);
  const seed = JSON.stringify({ name: opts.projectName, version: opts.projectVersion ?? '', purls: sorted.map((c) => c.purl) });
  const digest = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
  const rootSpdxId = 'SPDXRef-DOCUMENT-ROOT';

  const usedIds = new Map<string, number>();
  const packages = sorted.map((c) => {
    const base = spdxId(`${c.ecosystem}-${c.name}-${c.version}`);
    const n = (usedIds.get(base) ?? 0) + 1;
    usedIds.set(base, n);
    const id = n === 1 ? base : `${base}-${n}`;
    const licenseExpr = c.licenses.length ? c.licenses.join(' AND ') : 'NOASSERTION';
    return {
      SPDXID: id,
      name: c.name,
      versionInfo: c.version,
      downloadLocation: 'NOASSERTION',
      filesAnalyzed: false,
      licenseConcluded: licenseExpr,
      licenseDeclared: licenseExpr,
      copyrightText: 'NOASSERTION',
      ...(c.hashes.length
        ? {
            checksums: c.hashes.map((h) => ({
              algorithm: h.alg.replace('-', ''),
              checksumValue: h.value,
            })),
          }
        : {}),
      externalRefs: [
        {
          referenceCategory: 'PACKAGE-MANAGER',
          referenceType: 'purl',
          referenceLocator: c.purl,
        },
      ],
      comment: `manifest=${c.manifest}; scope=${c.scope}`,
    };
  });

  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: `${opts.projectName}-sbom`,
    documentNamespace: `https://athena.sabari.me/spdx/${encodeURIComponent(opts.projectName)}-${digest}`,
    creationInfo: {
      created: opts.timestamp ?? DEFAULT_TIMESTAMP,
      creators: [`Tool: athena-${opts.toolVersion}`],
    },
    packages: [
      {
        SPDXID: rootSpdxId,
        name: opts.projectName,
        ...(opts.projectVersion ? { versionInfo: opts.projectVersion } : {}),
        downloadLocation: 'NOASSERTION',
        filesAnalyzed: false,
        licenseConcluded: 'NOASSERTION',
        licenseDeclared: 'NOASSERTION',
        copyrightText: 'NOASSERTION',
      },
      ...packages,
    ],
    relationships: [
      {
        spdxElementId: 'SPDXRef-DOCUMENT',
        relationshipType: 'DESCRIBES',
        relatedSpdxElement: rootSpdxId,
      },
      ...packages.map((p) => ({
        spdxElementId: rootSpdxId,
        relationshipType: 'DEPENDS_ON',
        relatedSpdxElement: p.SPDXID,
      })),
    ],
  };
}

export function renderSbom(format: SbomFormat, components: Component[], opts: SbomOptions): string {
  const doc = format === 'cyclonedx' ? renderCycloneDx(components, opts) : renderSpdx(components, opts);
  return `${JSON.stringify(doc, null, 2)}\n`;
}
