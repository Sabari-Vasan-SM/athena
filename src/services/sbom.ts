import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../core/config.js';
import { resolveLocalLicenses, type LocalLicenseOptions } from '../core/supply-chain/licenses.js';
import { collectProjectComponents } from '../core/supply-chain/lockfiles/index.js';
import { renderSbom, type SbomFormat } from '../core/supply-chain/sbom.js';
import type { Component } from '../core/supply-chain/types.js';
import { ATHENA_VERSION } from './version.js';

export interface GenerateSbomOptions extends LocalLicenseOptions {
  format: SbomFormat;
  signal?: AbortSignal;
  timestamp?: string;
}

export interface GeneratedSbom {
  format: SbomFormat;
  content: string;
  lockfiles: string[];
  components: Component[];
  warnings: string[];
}

export async function generateSbom(root: string, opts: GenerateSbomOptions): Promise<GeneratedSbom> {
  const { config } = await loadConfig(root);
  const supply = await collectProjectComponents(root, config, opts.signal);
  const components = await resolveLocalLicenses(root, supply.components, opts);

  const pkgRaw = await fs.readFile(path.join(root, 'package.json'), 'utf8').then((t) => JSON.parse(t)).catch(() => null) as { name?: unknown; version?: unknown } | null;
  const projectName = typeof pkgRaw?.name === 'string' && pkgRaw.name.trim() ? pkgRaw.name.trim() : path.basename(root);
  const projectVersion = typeof pkgRaw?.version === 'string' && pkgRaw.version.trim() ? pkgRaw.version.trim() : undefined;

  const content = renderSbom(opts.format, components, {
    projectName,
    projectVersion,
    toolVersion: ATHENA_VERSION,
    timestamp: opts.timestamp,
  });

  return {
    format: opts.format,
    content,
    lockfiles: supply.lockfiles,
    components,
    warnings: supply.warnings,
  };
}
