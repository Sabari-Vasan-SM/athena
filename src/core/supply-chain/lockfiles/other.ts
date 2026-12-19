import { parse as parseToml } from 'smol-toml';
import { isObj } from '../../analyzer/detectors/manifests/shared.js';
import { buildPurl, parseHexOrGoHash } from '../purl.js';
import type { Component, ComponentScope, LockfileParseResult } from '../types.js';

export function parseGoSum(text: string, manifest: string): LockfileParseResult {
  const components: Component[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 3) continue;
    const mod = parts[0]!;
    const verRaw = parts[1]!;
    const hashRaw = parts[2]!;
    // Prefer the module tree hash over `/go.mod` when both exist.
    const isGoMod = verRaw.endsWith('/go.mod');
    const version = verRaw.replace(/\/go\.mod$/, '');
    const key = `${mod}@${version}`;
    if (seen.has(key)) {
      if (!isGoMod) {
        const existing = components.find((c) => c.name === mod && c.version === version);
        if (existing && !existing.hashes.length) existing.hashes = parseHexOrGoHash(hashRaw);
      }
      continue;
    }
    seen.add(key);
    components.push({
      ecosystem: 'golang',
      name: mod,
      version,
      purl: buildPurl('golang', mod, version),
      scope: 'unknown',
      licenses: [],
      hashes: isGoMod ? [] : parseHexOrGoHash(hashRaw),
      manifest,
    });
  }
  return { ecosystem: 'golang', manifest, components, warnings: [] };
}

export function parseCargoLock(text: string, manifest: string): LockfileParseResult {
  let doc: unknown;
  try {
    doc = parseToml(text);
  } catch {
    return { ecosystem: 'cargo', manifest, components: [], warnings: [`Malformed TOML in ${manifest}`] };
  }
  if (!isObj(doc) || !Array.isArray(doc.package)) {
    return { ecosystem: 'cargo', manifest, components: [], warnings: [] };
  }
  const components: Component[] = [];
  const seen = new Set<string>();
  for (const pkg of doc.package) {
    if (!isObj(pkg)) continue;
    const name = typeof pkg.name === 'string' ? pkg.name : '';
    const version = typeof pkg.version === 'string' ? pkg.version : '';
    if (!name || !version) continue;
    // Root workspace crate usually has no `source` and no `checksum`.
    if (typeof pkg.source !== 'string' && typeof pkg.checksum !== 'string') continue;
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    components.push({
      ecosystem: 'cargo',
      name,
      version,
      purl: buildPurl('cargo', name, version),
      scope: 'unknown',
      licenses: [],
      hashes: parseHexOrGoHash(typeof pkg.checksum === 'string' ? pkg.checksum : undefined),
      manifest,
    });
  }
  return { ecosystem: 'cargo', manifest, components, warnings: [] };
}

export function parseComposerLock(text: string, manifest: string): LockfileParseResult {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ecosystem: 'composer', manifest, components: [], warnings: [`Malformed JSON in ${manifest}`] };
  }
  if (!isObj(doc)) return { ecosystem: 'composer', manifest, components: [], warnings: [`Unexpected root in ${manifest}`] };
  const components: Component[] = [];
  const seen = new Set<string>();
  const addList = (list: unknown, scope: ComponentScope) => {
    if (!Array.isArray(list)) return;
    for (const pkg of list) {
      if (!isObj(pkg)) continue;
      const name = typeof pkg.name === 'string' ? pkg.name : '';
      const version = typeof pkg.version === 'string' ? pkg.version : '';
      if (!name || !version) continue;
      const key = `${name.toLowerCase()}@${version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const licenses = Array.isArray(pkg.license)
        ? pkg.license.filter((l): l is string => typeof l === 'string' && Boolean(l.trim()))
        : typeof pkg.license === 'string' && pkg.license.trim()
          ? [pkg.license.trim()]
          : [];
      const dist = isObj(pkg.dist) ? pkg.dist : undefined;
      const sha = dist && typeof dist.shasum === 'string' ? parseHexOrGoHash(dist.shasum) : [];
      components.push({
        ecosystem: 'composer',
        name,
        version,
        purl: buildPurl('composer', name, version),
        scope,
        licenses,
        hashes: sha,
        manifest,
      });
    }
  };
  addList(doc.packages, 'prod');
  addList(doc['packages-dev'], 'dev');
  return { ecosystem: 'composer', manifest, components, warnings: [] };
}

export function parseGemfileLock(text: string, manifest: string): LockfileParseResult {
  const components: Component[] = [];
  const seen = new Set<string>();
  let inSpecs = false;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\S/.test(raw)) {
      inSpecs = false;
      continue;
    }
    if (/^\s{2}specs:\s*$/.test(raw)) {
      inSpecs = true;
      continue;
    }
    if (!inSpecs) continue;
    const m = raw.match(/^\s{4}([A-Za-z0-9._-]+)\s+\(([^)\s]+)\)\s*$/);
    if (!m) continue;
    const name = m[1]!;
    const version = m[2]!;
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    components.push({
      ecosystem: 'gem',
      name,
      version,
      purl: buildPurl('gem', name, version),
      scope: 'unknown',
      licenses: [],
      hashes: [],
      manifest,
    });
  }
  return { ecosystem: 'gem', manifest, components, warnings: [] };
}
