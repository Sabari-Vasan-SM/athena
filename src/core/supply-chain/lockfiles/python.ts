import { parse as parseToml } from 'smol-toml';
import { isObj } from '../../analyzer/detectors/manifests/shared.js';
import { buildPurl, parseHexOrGoHash } from '../purl.js';
import type { Component, ComponentHash, ComponentScope, LockfileParseResult } from '../types.js';

function parseTomlPackages(text: string, manifest: string, kind: 'poetry' | 'uv'): LockfileParseResult {
  let doc: unknown;
  try {
    doc = parseToml(text);
  } catch {
    return { ecosystem: 'pypi', manifest, components: [], warnings: [`Malformed TOML in ${manifest}`] };
  }
  if (!isObj(doc) || !Array.isArray(doc.package)) {
    return { ecosystem: 'pypi', manifest, components: [], warnings: [] };
  }

  const components: Component[] = [];
  const seen = new Set<string>();
  for (const pkg of doc.package) {
    if (!isObj(pkg)) continue;
    const name = typeof pkg.name === 'string' ? pkg.name : '';
    const version = typeof pkg.version === 'string' ? pkg.version : '';
    if (!name || !version) continue;
    const key = `${name.toLowerCase()}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const hashes: ComponentHash[] = [];
    if (kind === 'poetry' && Array.isArray(pkg.files)) {
      const first = pkg.files[0];
      if (isObj(first) && typeof first.hash === 'string') hashes.push(...parseHexOrGoHash(first.hash));
    } else if (kind === 'uv') {
      const sdist = isObj(pkg.sdist) ? pkg.sdist : undefined;
      if (sdist && typeof sdist.hash === 'string') hashes.push(...parseHexOrGoHash(sdist.hash));
      else if (Array.isArray(pkg.wheels) && isObj(pkg.wheels[0]) && typeof pkg.wheels[0].hash === 'string') {
        hashes.push(...parseHexOrGoHash(pkg.wheels[0].hash));
      }
    }

    const cat = typeof pkg.category === 'string' ? pkg.category : '';
    const scope: ComponentScope = cat === 'dev' ? 'dev' : cat === 'main' ? 'prod' : 'unknown';
    components.push({
      ecosystem: 'pypi',
      name,
      version,
      purl: buildPurl('pypi', name, version),
      scope,
      licenses: [],
      hashes,
      manifest,
    });
  }
  return { ecosystem: 'pypi', manifest, components, warnings: [] };
}

export const parsePoetryLock = (text: string, manifest: string): LockfileParseResult => parseTomlPackages(text, manifest, 'poetry');
export const parseUvLock = (text: string, manifest: string): LockfileParseResult => parseTomlPackages(text, manifest, 'uv');

export function parsePipfileLock(text: string, manifest: string): LockfileParseResult {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ecosystem: 'pypi', manifest, components: [], warnings: [`Malformed JSON in ${manifest}`] };
  }
  if (!isObj(doc)) return { ecosystem: 'pypi', manifest, components: [], warnings: [`Unexpected root in ${manifest}`] };

  const components: Component[] = [];
  const seen = new Set<string>();
  const addSection = (section: unknown, scope: ComponentScope) => {
    if (!isObj(section)) return;
    for (const [name, val] of Object.entries(section)) {
      if (!isObj(val) || typeof val.version !== 'string') continue;
      const version = val.version.replace(/^==\s*/, '').trim();
      if (!version) continue;
      const key = `${name.toLowerCase()}@${version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const hashes: ComponentHash[] = [];
      if (Array.isArray(val.hashes) && typeof val.hashes[0] === 'string') {
        hashes.push(...parseHexOrGoHash(val.hashes[0]));
      }
      components.push({
        ecosystem: 'pypi',
        name,
        version,
        purl: buildPurl('pypi', name, version),
        scope,
        licenses: [],
        hashes,
        manifest,
      });
    }
  };
  addSection(doc.default, 'prod');
  addSection(doc.develop, 'dev');
  return { ecosystem: 'pypi', manifest, components, warnings: [] };
}

export function parseRequirementsTxt(text: string, manifest: string): LockfileParseResult {
  const components: Component[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').replace(/\\$/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) continue;
    const m = line.match(/^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?\s*===\s*([^\s;]+)|^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?\s*==\s*([^\s;]+)/);
    if (!m) continue;
    const name = (m[1] ?? m[3])!;
    const version = (m[2] ?? m[4])!;
    const key = `${name.toLowerCase()}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    components.push({
      ecosystem: 'pypi',
      name,
      version,
      purl: buildPurl('pypi', name, version),
      scope: /dev|test/i.test(manifest) ? 'dev' : 'prod',
      licenses: [],
      hashes: [],
      manifest,
    });
  }
  return { ecosystem: 'pypi', manifest, components, warnings: [] };
}
