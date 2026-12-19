import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isObj } from '../../analyzer/detectors/manifests/shared.js';
import { buildPurl, parseSriIntegrity } from '../purl.js';
import type { Component, ComponentScope, LockfileParseResult } from '../types.js';

function pkgNameFromNodeModulesKey(key: string): string {
  const idx = key.lastIndexOf('node_modules/');
  return idx >= 0 ? key.slice(idx + 'node_modules/'.length) : key;
}

/** Parse npm package-lock.json (lockfileVersion 1, 2, or 3). */
export function parsePackageLock(text: string, manifest: string): LockfileParseResult {
  const warnings: string[] = [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ecosystem: 'npm', manifest, components: [], warnings: [`Malformed JSON in ${manifest}`] };
  }
  if (!isObj(data)) return { ecosystem: 'npm', manifest, components: [], warnings: [`Unexpected root in ${manifest}`] };

  const dir = path.posix.dirname(manifest);
  const relTo = (p: string) => (dir === '.' ? p : path.posix.join(dir, p));
  const components: Component[] = [];
  const seen = new Set<string>();

  if (isObj(data.packages)) {
    for (const [key, val] of Object.entries(data.packages)) {
      if (!key || !isObj(val)) continue;
      if (val.link === true) continue;
      const version = typeof val.version === 'string' ? val.version : '';
      const name = typeof val.name === 'string' ? val.name : pkgNameFromNodeModulesKey(key);
      if (!name || !version) continue;
      const scope: ComponentScope = val.dev === true ? 'dev' : val.dev === false ? 'prod' : 'prod';
      const licenses = typeof val.license === 'string' && val.license.trim() ? [val.license.trim()] : [];
      const dedupeKey = `${name}@${version}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      components.push({
        ecosystem: 'npm',
        name,
        version,
        purl: buildPurl('npm', name, version),
        scope,
        licenses,
        hashes: parseSriIntegrity(typeof val.integrity === 'string' ? val.integrity : undefined),
        manifest,
        packagePath: relTo(key),
      });
    }
    return { ecosystem: 'npm', manifest, components, warnings };
  }

  // Fallback for lockfileVersion 1 (`dependencies` tree).
  const walkDeps = (deps: unknown, prefix: string): void => {
    if (!isObj(deps)) return;
    for (const [name, val] of Object.entries(deps)) {
      if (!isObj(val)) continue;
      const version = typeof val.version === 'string' ? val.version : '';
      if (version) {
        const dedupeKey = `${name}@${version}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          components.push({
            ecosystem: 'npm',
            name,
            version,
            purl: buildPurl('npm', name, version),
            scope: val.dev === true ? 'dev' : 'prod',
            licenses: [],
            hashes: parseSriIntegrity(typeof val.integrity === 'string' ? val.integrity : undefined),
            manifest,
            packagePath: relTo(`${prefix}node_modules/${name}`),
          });
        }
      }
      if (isObj(val.dependencies)) walkDeps(val.dependencies, `${prefix}node_modules/${name}/`);
    }
  };
  walkDeps(data.dependencies, '');
  return { ecosystem: 'npm', manifest, components, warnings };
}

/** Parse pnpm-lock.yaml (v5, v6, v9). */
export function parsePnpmLock(text: string, manifest: string): LockfileParseResult {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch {
    return { ecosystem: 'npm', manifest, components: [], warnings: [`Malformed YAML in ${manifest}`] };
  }
  if (!isObj(doc)) return { ecosystem: 'npm', manifest, components: [], warnings: [`Unexpected root in ${manifest}`] };

  const dir = path.posix.dirname(manifest);
  const relTo = (p: string) => (dir === '.' ? p : path.posix.join(dir, p));
  const components: Component[] = [];
  const seen = new Set<string>();

  if (isObj(doc.packages)) {
    for (const [rawKey, val] of Object.entries(doc.packages)) {
      if (!isObj(val)) continue;
      // Strip peer-dep suffix like `foo@1.2.3(bar@4.5.6)` or `/foo/1.2.3` or `/@scope/foo@1.2.3`
      const clean = rawKey.replace(/^\//, '').replace(/\([^)]*\)$/, '');
      const at = clean.lastIndexOf('@');
      let name = '';
      let version = '';
      if (at > 0) {
        name = clean.slice(0, at);
        version = clean.slice(at + 1);
      } else {
        const slash = clean.lastIndexOf('/');
        if (slash > 0) {
          name = clean.slice(0, slash);
          version = clean.slice(slash + 1);
        }
      }
      if (!name || !version) continue;
      const dedupeKey = `${name}@${version}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const resolution = isObj(val.resolution) ? val.resolution : undefined;
      const integrity = resolution && typeof resolution.integrity === 'string' ? resolution.integrity : undefined;
      components.push({
        ecosystem: 'npm',
        name,
        version,
        purl: buildPurl('npm', name, version),
        scope: val.dev === true ? 'dev' : val.dev === false ? 'prod' : 'unknown',
        licenses: [],
        hashes: parseSriIntegrity(integrity),
        manifest,
        packagePath: relTo(`node_modules/${name}`),
      });
    }
  }
  return { ecosystem: 'npm', manifest, components, warnings: [] };
}

/** Parse yarn.lock (v1 classic text or v2+/berry YAML). */
export function parseYarnLock(text: string, manifest: string): LockfileParseResult {
  const dir = path.posix.dirname(manifest);
  const relTo = (p: string) => (dir === '.' ? p : path.posix.join(dir, p));
  const components: Component[] = [];
  const seen = new Set<string>();

  // Berry (v2+) has `__metadata:`
  if (/^__metadata:/m.test(text)) {
    let doc: unknown;
    try {
      doc = parseYaml(text);
    } catch {
      return { ecosystem: 'npm', manifest, components: [], warnings: [`Malformed YAML in ${manifest}`] };
    }
    if (isObj(doc)) {
      for (const [key, val] of Object.entries(doc)) {
        if (key === '__metadata' || !isObj(val)) continue;
        const version = typeof val.version === 'string' ? val.version : '';
        const firstSpec = key.split(',')[0]?.trim() ?? '';
        const idx = firstSpec.indexOf('@npm:');
        const name = idx > 0 ? firstSpec.slice(0, idx) : firstSpec.slice(0, firstSpec.lastIndexOf('@'));
        if (!name || !version) continue;
        const dedupeKey = `${name}@${version}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        components.push({
          ecosystem: 'npm',
          name,
          version,
          purl: buildPurl('npm', name, version),
          scope: 'unknown',
          licenses: [],
          hashes: typeof val.checksum === 'string' ? [{ alg: 'SHA-512', value: val.checksum.split('/').pop() ?? val.checksum }] : [],
          manifest,
          packagePath: relTo(`node_modules/${name}`),
        });
      }
    }
    return { ecosystem: 'npm', manifest, components, warnings: [] };
  }

  // Yarn v1 classic format
  const blocks = text.split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const header = lines.find((l) => l && !l.startsWith('#') && !l.startsWith(' ') && l.endsWith(':'));
    if (!header) continue;
    const firstSpec = header.slice(0, -1).split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
    const at = firstSpec.lastIndexOf('@');
    if (at <= 0) continue;
    const name = firstSpec.slice(0, at);
    let version = '';
    let integrity = '';
    for (const line of lines) {
      const vm = line.match(/^\s+version\s+["']([^"']+)["']/);
      if (vm) version = vm[1]!;
      const im = line.match(/^\s+integrity\s+["']?([^"'\s]+)["']?/);
      if (im) integrity = im[1]!;
    }
    if (!version) continue;
    const dedupeKey = `${name}@${version}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    components.push({
      ecosystem: 'npm',
      name,
      version,
      purl: buildPurl('npm', name, version),
      scope: 'unknown',
      licenses: [],
      hashes: parseSriIntegrity(integrity),
      manifest,
      packagePath: relTo(`node_modules/${name}`),
    });
  }
  return { ecosystem: 'npm', manifest, components, warnings: [] };
}
