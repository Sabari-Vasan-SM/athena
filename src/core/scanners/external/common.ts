import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Category, CoverageInput, FindingInput, Severity } from '../../findings/finding.js';
import { walkProject } from '../../fs/walker.js';
import type { ExternalEngine, Policy } from '../../policy/policy.js';
import type { ScanContext } from '../types.js';
import { detectTool, type ToolInfo } from './run-tool.js';

/** Shared pieces of the external-engine adapters. */

export type CoverageStatus = CoverageInput['status'];

export interface ToolEvent {
  tool: ExternalEngine;
  phase: 'start' | 'end';
  status?: CoverageStatus;
  durationMs?: number;
}

export interface ExternalOptions {
  policy: Pick<Policy, 'external'>;
  /** Per-tool timeout (default 300 s). */
  timeoutMs?: number;
  /** Progress callback: a tool started / finished. */
  onTool?: (event: ToolEvent) => void;
}

export const DEFAULT_EXTERNAL_TIMEOUT_MS = 300_000;

/** Context the pure parse functions need. */
export interface ParseContext {
  root: string;
  engineVersion?: string;
  /** Read a project-relative file (for fingerprints). Defaults to reading from `root`. */
  readFile?: (rel: string) => Promise<string | null>;
}

export const RULE_ID = /^[a-z0-9][a-z0-9._/-]{1,120}$/;

/** Turn a tool's rule id into something that fits the Finding ruleId pattern under `prefix`. */
export function sanitizeRuleId(prefix: string, id: string): string {
  const room = 121 - prefix.length;
  let s = id
    .toLowerCase()
    .replace(/[^a-z0-9._/-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-./]+|[-./]+$/g, '');
  if (s.length > room) s = s.slice(0, room).replace(/[-./]+$/g, '');
  const out = `${prefix}${s || 'unknown'}`;
  return RULE_ID.test(out) ? out : `${prefix}unknown`;
}

/** Project-relative POSIX path for a tool-reported path, or null when it points outside the project. */
export function relPath(root: string, file: string): string | null {
  if (!file) return null;
  const abs = path.isAbsolute(file) ? path.normalize(file) : path.resolve(root, file);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

export const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
export const posInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : undefined);
export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : []);
export const uniq = <T>(xs: (T | undefined)[]): T[] => [...new Set(xs.filter((x): x is T => x !== undefined))];

export const GHSA = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/i;

/** All `CWE-<n>` ids in a string or list (e.g. "CWE-89: SQL Injection"). */
export function extractCwes(v: unknown): string[] {
  const out: string[] = [];
  for (const s of strings(v)) for (const m of s.matchAll(/CWE-(\d+)/gi)) out.push(`CWE-${m[1]}`);
  return uniq(out);
}

/** CRITICAL/HIGH/MEDIUM(MODERATE)/LOW/INFO → Severity; anything else (UNKNOWN, missing) → unrated. */
export function mapSeverityWord(v: unknown): Severity {
  switch (String(v ?? '').toUpperCase()) {
    case 'CRITICAL':
      return 'critical';
    case 'HIGH':
      return 'high';
    case 'MEDIUM':
    case 'MODERATE':
      return 'medium';
    case 'LOW':
      return 'low';
    case 'INFO':
    case 'NEGLIGIBLE':
      return 'info';
    default:
      return 'unrated';
  }
}

/** CVSS base score → Severity (CVSS v3 qualitative ratings). */
export function cvssSeverity(score: number): Severity {
  if (!Number.isFinite(score) || score <= 0) return 'unrated';
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'medium';
  return 'low';
}

/**
 * Tool messages can interpolate matched text (Semgrep metavariables). Remove the given
 * values and anything that looks like a credential before a message is stored.
 */
export function redactMessage(message: string, values: string[] = []): string {
  let out = message;
  for (const v of [...values].sort((a, b) => b.length - a.length)) {
    if (v.trim().length >= 4) out = out.split(v).join('…');
  }
  // Long opaque tokens (keys, hashes, base64) and quoted strings with secret-ish content.
  out = out.replace(/[A-Za-z0-9_\-+/=]{20,}/g, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[redacted]' : m));
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]');
  return out.replace(/\s+/g, ' ').trim();
}

/** Read project-relative files once per parse (cached). */
export function fileReader(ctx: ParseContext): (rel: string) => Promise<string | null> {
  const cache = new Map<string, Promise<string | null>>();
  const read = ctx.readFile ?? ((rel: string) => fs.readFile(path.join(ctx.root, rel), 'utf8').catch(() => null));
  return (rel) => {
    let p = cache.get(rel);
    if (!p) {
      p = read(rel);
      cache.set(rel, p);
    }
    return p;
  };
}

/** The 1-based line of a file, or undefined. */
export async function lineOf(read: (rel: string) => Promise<string | null>, rel: string, line: number | undefined): Promise<string | undefined> {
  if (!line) return undefined;
  const text = await read(rel);
  if (text === null) return undefined;
  return text.split(/\r?\n/)[line - 1];
}

export function coverage(engine: string, category: Category, status: CoverageStatus, extra: Partial<CoverageInput> & { durationMs?: number } = {}): CoverageInput {
  return { engine, category, status, network: false, durationMs: 0, ...extra };
}

export type Prepared = { tool: ToolInfo; engine: { id: string; version?: string } } | { skip: CoverageInput[] };

/** Policy and availability checks every adapter starts with. */
export async function prepareTool(tool: ExternalEngine, categories: Category[], opts: ExternalOptions, ctx: ScanContext, versionArgs?: string[]): Promise<Prepared> {
  if (opts.policy.external[tool] === 'off') return { skip: categories.map((c) => coverage(tool, c, 'skipped', { reason: 'off in policy' })) };
  const t = Date.now();
  const info = await detectTool(tool, versionArgs, ctx.signal);
  if (!info) return { skip: categories.map((c) => coverage(tool, c, 'unavailable', { reason: 'not installed', durationMs: Date.now() - t })) };
  return { tool: info, engine: { id: tool, ...(info.version ? { version: info.version } : {}) } };
}

export function networkDenied(opts: ExternalOptions, ctx: ScanContext): boolean {
  return Boolean(ctx.offline) || opts.policy.external.network === 'deny';
}

/**
 * Files Athena considers in scope: `ctx.files` when the scan is limited, otherwise the
 * project walk (respects .gitignore and config exclusions — external tools scanning a
 * directory would otherwise report node_modules, build output, …). Shared per context.
 */
const scopes = new WeakMap<ScanContext, Promise<Set<string>>>();
export function scopeFiles(ctx: ScanContext): Promise<Set<string>> {
  let p = scopes.get(ctx);
  if (!p) {
    p = ctx.files ? Promise.resolve(new Set(ctx.files)) : walkProject(ctx.root, { config: ctx.config, signal: ctx.signal }).then((w) => new Set(w.files.map((f) => f.path)));
    scopes.set(ctx, p);
  }
  return p;
}

/** Keep findings that point at in-scope files; package findings (no location) are kept. */
export async function filterToScope(findings: FindingInput[], ctx: ScanContext): Promise<FindingInput[]> {
  if (!findings.some((f) => f.location)) return findings;
  const scope = await scopeFiles(ctx);
  return findings.filter((f) => !f.location || scope.has(f.location.file));
}

export function notify(opts: ExternalOptions, event: ToolEvent): void {
  try {
    opts.onTool?.(event);
  } catch {
    /* a progress callback must not break a scan */
  }
}
