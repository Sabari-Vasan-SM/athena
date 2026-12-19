import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AthenaConfig } from '../../config.js';
import { mapLimit, walkProject } from '../../fs/walker.js';
import type { Component, LockfileParseResult } from '../types.js';
import { parsePackageLock, parsePnpmLock, parseYarnLock } from './npm.js';
import { parseCargoLock, parseComposerLock, parseGemfileLock, parseGoSum } from './other.js';
import { parsePipfileLock, parsePoetryLock, parseRequirementsTxt, parseUvLock } from './python.js';

export type LockfileKind =
  | 'package-lock'
  | 'pnpm-lock'
  | 'yarn-lock'
  | 'poetry-lock'
  | 'uv-lock'
  | 'pipfile-lock'
  | 'requirements'
  | 'go-sum'
  | 'cargo-lock'
  | 'composer-lock'
  | 'gemfile-lock';

const PARSERS: Record<LockfileKind, (text: string, manifest: string) => LockfileParseResult> = {
  'package-lock': parsePackageLock,
  'pnpm-lock': parsePnpmLock,
  'yarn-lock': parseYarnLock,
  'poetry-lock': parsePoetryLock,
  'uv-lock': parseUvLock,
  'pipfile-lock': parsePipfileLock,
  requirements: parseRequirementsTxt,
  'go-sum': parseGoSum,
  'cargo-lock': parseCargoLock,
  'composer-lock': parseComposerLock,
  'gemfile-lock': parseGemfileLock,
};

export function classifyLockfile(relPath: string): LockfileKind | null {
  const base = path.posix.basename(relPath).toLowerCase();
  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') return 'package-lock';
  if (base === 'pnpm-lock.yaml') return 'pnpm-lock';
  if (base === 'yarn.lock') return 'yarn-lock';
  if (base === 'poetry.lock') return 'poetry-lock';
  if (base === 'uv.lock') return 'uv-lock';
  if (base === 'pipfile.lock') return 'pipfile-lock';
  if (/^requirements(?:[-_].+)?\.txt$/.test(base)) return 'requirements';
  if (base === 'go.sum') return 'go-sum';
  if (base === 'cargo.lock') return 'cargo-lock';
  if (base === 'composer.lock') return 'composer-lock';
  if (base === 'gemfile.lock') return 'gemfile-lock';
  return null;
}

export function parseLockfile(relPath: string, text: string): LockfileParseResult | null {
  const kind = classifyLockfile(relPath);
  return kind ? PARSERS[kind](text, relPath) : null;
}

export interface ProjectSupplyResult {
  lockfiles: string[];
  components: Component[];
  warnings: string[];
}

/** Collect and deduplicate resolved components across all lockfiles in a project. */
export async function collectProjectComponents(root: string, config?: AthenaConfig, signal?: AbortSignal): Promise<ProjectSupplyResult> {
  const walk = await walkProject(root, { config: config ?? AthenaConfig.parse({}), signal });
  const lockEntries = walk.files
    .map((f) => ({ f, kind: classifyLockfile(f.path) }))
    .filter((x): x is { f: (typeof walk.files)[number]; kind: LockfileKind } => x.kind !== null)
    .sort((a, b) => a.f.path.localeCompare(b.f.path));

  const parsed = await mapLimit(lockEntries, 8, async ({ f, kind }) => {
    signal?.throwIfAborted();
    if (f.large || f.binary) return { kind, path: f.path, res: { ecosystem: 'npm' as const, manifest: f.path, components: [], warnings: [`${f.path} skipped (too large or binary)`] } };
    const text = await fs.readFile(path.join(root, f.path), 'utf8').catch(() => null);
    if (text === null) return { kind, path: f.path, res: { ecosystem: 'npm' as const, manifest: f.path, components: [], warnings: [`${f.path} could not be read`] } };
    return { kind, path: f.path, res: PARSERS[kind](text, f.path) };
  });

  const components: Component[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const lockfiles: string[] = [];
  for (const item of parsed) {
    lockfiles.push(item.path);
    warnings.push(...item.res.warnings);
    for (const c of item.res.components) {
      const key = `${c.purl}::${c.manifest}`;
      if (seen.has(key)) continue;
      seen.add(key);
      components.push(c);
    }
  }
  components.sort((a, b) => a.purl.localeCompare(b.purl) || a.manifest.localeCompare(b.manifest));
  return { lockfiles, components, warnings };
}
