import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { isObj } from '../analyzer/detectors/manifests/shared.js';
import type { Component } from './types.js';

export interface LocalLicenseOptions {
  /** Override Cargo home for tests (default: $CARGO_HOME or ~/.cargo). */
  cargoHome?: string;
  /** Override Python site-packages directories for tests. */
  sitePackagesDirs?: string[];
}

function extractPkgJsonLicenses(raw: unknown): string[] {
  if (!isObj(raw)) return [];
  if (typeof raw.license === 'string' && raw.license.trim()) return [raw.license.trim()];
  if (isObj(raw.license) && typeof raw.license.type === 'string' && raw.license.type.trim()) return [raw.license.type.trim()];
  if (Array.isArray(raw.licenses)) {
    return raw.licenses
      .map((l) => (typeof l === 'string' ? l : isObj(l) && typeof l.type === 'string' ? l.type : ''))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

async function findPythonSitePackages(root: string, override?: string[]): Promise<string[]> {
  if (override) return override;
  const dirs: string[] = [];
  for (const venv of ['.venv', 'venv']) {
    const lib = path.join(root, venv, 'lib');
    const entries = await fs.readdir(lib, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.isDirectory() && e.name.startsWith('python')) {
        dirs.push(path.join(lib, e.name, 'site-packages'));
      }
    }
    const winSp = path.join(root, venv, 'Lib', 'site-packages');
    if (await fs.stat(winSp).then((s) => s.isDirectory()).catch(() => false)) dirs.push(winSp);
  }
  return dirs;
}

async function buildPythonLicenseIndex(siteDirs: string[]): Promise<Map<string, string[]>> {
  const index = new Map<string, string[]>();
  for (const dir of siteDirs) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (!e.isDirectory() || !e.name.endsWith('.dist-info')) continue;
      const meta = await fs.readFile(path.join(dir, e.name, 'METADATA'), 'utf8').catch(() => null);
      if (!meta) continue;
      let name = '';
      let version = '';
      let licExpr = '';
      let licHeader = '';
      for (const line of meta.split(/\r?\n/)) {
        if (!line) break; // end of RFC 822 headers
        if (line.startsWith('Name: ')) name = line.slice(6).trim().toLowerCase().replace(/[_.]+/g, '-');
        else if (line.startsWith('Version: ')) version = line.slice(9).trim();
        else if (line.startsWith('License-Expression: ')) licExpr = line.slice(20).trim();
        else if (line.startsWith('License: ')) licHeader = line.slice(9).trim();
      }
      const lic = licExpr || (licHeader && !/^(unknown|none)$/i.test(licHeader) ? licHeader : '');
      if (name && version && lic) index.set(`${name}@${version}`, [lic]);
    }
  }
  return index;
}

async function findCargoRegistrySrcDirs(cargoHome: string): Promise<string[]> {
  const srcRoot = path.join(cargoHome, 'registry', 'src');
  const entries = await fs.readdir(srcRoot, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => path.join(srcRoot, e.name));
}

async function readCargoLicense(srcDirs: string[], name: string, version: string): Promise<string[]> {
  for (const dir of srcDirs) {
    const tomlPath = path.join(dir, `${name}-${version}`, 'Cargo.toml');
    const text = await fs.readFile(tomlPath, 'utf8').catch(() => null);
    if (!text) continue;
    try {
      const doc = parseToml(text);
      if (isObj(doc) && isObj(doc.package) && typeof doc.package.license === 'string' && doc.package.license.trim()) {
        return [doc.package.license.trim()];
      }
    } catch {
      // Ignore malformed Cargo.toml in local cache
    }
  }
  return [];
}

/**
 * Enrich components with licenses from local-only sources (never network):
 * - lockfile-provided license (npm v2/v3, composer.lock)
 * - local `node_modules/<pkg>/package.json`
 * - local `.venv`/`venv` `site-packages/*.dist-info/METADATA`
 * - local Cargo registry cache (`$CARGO_HOME/registry/src`)
 */
export async function resolveLocalLicenses(root: string, components: Component[], opts: LocalLicenseOptions = {}): Promise<Component[]> {
  const hasPypi = components.some((c) => c.ecosystem === 'pypi' && !c.licenses.length);
  const hasCargo = components.some((c) => c.ecosystem === 'cargo' && !c.licenses.length);

  const pyIndex = hasPypi ? await buildPythonLicenseIndex(await findPythonSitePackages(root, opts.sitePackagesDirs)) : new Map<string, string[]>();
  const cargoHome = opts.cargoHome ?? process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo');
  const cargoSrcDirs = hasCargo ? await findCargoRegistrySrcDirs(cargoHome) : [];

  const out: Component[] = [];
  for (const c of components) {
    if (c.licenses.length) {
      out.push(c);
      continue;
    }
    let licenses: string[] = [];
    if (c.ecosystem === 'npm') {
      const candidate = c.packagePath ? path.join(root, c.packagePath, 'package.json') : path.join(root, 'node_modules', c.name, 'package.json');
      const raw = await fs.readFile(candidate, 'utf8').then((t) => JSON.parse(t)).catch(() => null);
      licenses = extractPkgJsonLicenses(raw);
    } else if (c.ecosystem === 'pypi') {
      const norm = c.name.toLowerCase().replace(/[_.]+/g, '-');
      licenses = pyIndex.get(`${norm}@${c.version}`) ?? [];
    } else if (c.ecosystem === 'cargo' && cargoSrcDirs.length) {
      licenses = await readCargoLicense(cargoSrcDirs, c.name, c.version);
    }
    out.push(licenses.length ? { ...c, licenses } : c);
  }
  return out;
}

/** Extract individual SPDX identifiers from an expression like `(MIT OR Apache-2.0)`. */
export function spdxTokens(expr: string): string[] {
  return expr
    .replace(/[()]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && !/^(OR|AND|WITH)$/i.test(t));
}

/** Match a component's license list against a configured deny/warn list. */
export function matchLicensePolicy(licenses: string[], list: string[]): string | null {
  if (!licenses.length || !list.length) return null;
  const targets = new Map(list.map((x) => [x.trim().toLowerCase(), x.trim()]));
  for (const lic of licenses) {
    const exact = targets.get(lic.trim().toLowerCase());
    if (exact) return exact;
    for (const tok of spdxTokens(lic)) {
      const hit = targets.get(tok.toLowerCase());
      if (hit) return hit;
    }
  }
  return null;
}
