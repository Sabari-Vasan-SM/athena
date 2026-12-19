import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CoverageInput, FindingInput } from '../findings/finding.js';
import { codeFingerprint, normalizeLine, occurrenceCounter } from '../findings/fingerprint.js';
import { mapLimit, sniffBinary, walkProject, type FileEntry } from '../fs/walker.js';
import { athenaDir } from '../paths.js';
import { TEST_FILE } from '../patterns.js';
import { readFileIndex } from '../state/state.js';
import { SastCache, type CachedResult } from '../sast/cache.js';
import { analyzeFile, defaultMessage, languageOf, MAX_SAST_FILE_BYTES } from '../sast/engine.js';
import type { SastLanguage, SastRule } from '../sast/rule.js';
import { RULESET_VERSION, SAST_RULES } from '../sast/rules/index.js';
import type { Scanner, ScanContext, ScannerOutput } from './types.js';

export const SAST_ENGINE = 'athena-sast';

/** Source languages Athena has no SAST rules for, by extension — named in coverage so the gap is visible. */
const UNSUPPORTED_SOURCE: Record<string, string> = {
  c: 'C',
  h: 'C',
  cc: 'C++',
  cpp: 'C++',
  cxx: 'C++',
  hpp: 'C++',
  cs: 'C#',
  kt: 'Kotlin',
  kts: 'Kotlin',
  swift: 'Swift',
  rs: 'Rust',
  scala: 'Scala',
  dart: 'Dart',
  ex: 'Elixir',
  exs: 'Elixir',
  erl: 'Erlang',
  lua: 'Lua',
  pl: 'Perl',
  r: 'R',
  m: 'Objective-C',
  groovy: 'Groovy',
  clj: 'Clojure',
  hs: 'Haskell',
  sh: 'Shell',
  ps1: 'PowerShell',
};

const RULES_BY_ID = new Map<string, SastRule>(SAST_RULES.map((r) => [r.id, r]));

export interface SastScanOptions {
  /** A project walk to reuse (otherwise the project is walked). */
  walk?: FileEntry[];
  /** Rules to run (tests); default: every built-in rule. Disables the cache. */
  rules?: SastRule[];
  /** Keep results in memory only. */
  noCache?: boolean;
}

/** Convert one file's cached result into findings (fingerprints never contain masked values). */
export function sastFindings(file: string, result: CachedResult): FindingInput[] {
  const next = occurrenceCounter();
  const out: FindingInput[] = [];
  result.matches.forEach((m, i) => {
    const rule = RULES_BY_ID.get(m.ruleId);
    if (!rule) return;
    const norm = result.lines[i] ?? '';
    const confidence = m.confidence ?? rule.confidence;
    const potential = confidence === 'low';
    out.push({
      // The stored line is already normalized and masked: hash it as-is.
      fingerprint: codeFingerprint({ ruleId: rule.id, file, lineText: norm, occurrence: next(rule.id, file, norm) }),
      ruleId: rule.id,
      category: 'sast',
      severity: rule.severity,
      confidence,
      label: 'DETECTED',
      potential,
      title: rule.title,
      message: `${m.message ?? defaultMessage(rule)} (${file}:${m.line})`,
      cwe: rule.cwe,
      owasp: rule.owasp,
      location: { file, startLine: m.line, startColumn: m.column, ...(m.endLine ? { endLine: m.endLine } : {}), ...(m.endColumn ? { endColumn: m.endColumn } : {}) },
      engine: { id: SAST_ENGINE },
      help: { text: rule.help, ...(rule.helpUrl ? { url: rule.helpUrl } : {}) },
    });
  });
  return out;
}

/** Analyze text and attach the normalized, masked line of each match (what the cache stores). */
export function analyzeForCache(rel: string, text: string, rules?: SastRule[]): CachedResult {
  const r = analyzeFile(rel, text, rules);
  const lines = text.split('\n');
  return { ...r, lines: r.matches.map((m) => normalizeLine(lines[m.line - 1] ?? '', m.mask)) };
}

export async function scanSast(ctx: ScanContext, opts: SastScanOptions = {}): Promise<ScannerOutput> {
  const started = Date.now();
  let files = opts.walk ?? (await walkProject(ctx.root, { config: ctx.config, signal: ctx.signal })).files;
  if (ctx.files) {
    const scope = new Set(ctx.files);
    files = files.filter((f) => scope.has(f.path));
  }
  const useCache = !opts.noCache && !opts.rules;
  const athena = athenaDir(ctx.root);
  const hasAthena = useCache && (await fs.stat(athena).then((s) => s.isDirectory()).catch(() => false));
  const cache = new SastCache(hasAthena ? athena : null, RULESET_VERSION);
  const index = hasAthena ? await readFileIndex(athena) : {};

  const unsupported = new Map<string, number>();
  const skipped = { tooLarge: 0, binary: 0, minified: 0, unreadable: 0, unsupported: 0 };
  const parseErrors: string[] = [];
  const ruleErrors = new Set<string>();
  const languages = new Set<SastLanguage>();
  const live = new Set<string>();
  const findings: FindingInput[] = [];
  let scanned = 0;

  let testFiles = 0;
  const candidates = files.filter((f) => {
    if (languageOf(f.path)) {
      // Test code deliberately does unsafe things (disables TLS, echoes input); not analyzed unless asked.
      if (!ctx.includeTests && TEST_FILE.test(f.path)) return (testFiles++, false);
      return true;
    }
    const ext = f.path.slice(f.path.lastIndexOf('.') + 1).toLowerCase();
    const lang = UNSUPPORTED_SOURCE[ext];
    if (lang && f.path.includes('.')) unsupported.set(lang, (unsupported.get(lang) ?? 0) + 1);
    return false;
  });

  const results = await mapLimit(candidates, 16, async (f) => {
    ctx.signal?.throwIfAborted();
    if (f.large || f.size > MAX_SAST_FILE_BYTES) return (skipped.tooLarge++, null);
    if (f.binary) return (skipped.binary++, null);
    // Unchanged since the last analysis (same size and mtime): its content hash is known.
    const known = index[f.path];
    let hash = known && known.s === f.size && known.m === f.mtimeMs && known.h.length === 64 ? known.h : '';
    if (hash) {
      const hit = await cache.get(hash);
      if (hit) return { f, hash, result: hit };
    }
    let buf: Buffer;
    try {
      buf = await fs.readFile(path.join(ctx.root, f.path));
    } catch {
      return (skipped.unreadable++, null);
    }
    if (sniffBinary(buf)) return (skipped.binary++, null);
    hash = crypto.createHash('sha256').update(buf).digest('hex');
    const hit = await cache.get(hash);
    if (hit) return { f, hash, result: hit };
    const result = analyzeForCache(f.path, buf.toString('utf8'), opts.rules);
    await cache.set(hash, result);
    return { f, hash, result };
  });

  for (const r of results) {
    if (!r) continue;
    live.add(r.hash);
    const { result } = r;
    if (result.skipped === 'minified') skipped.minified++;
    else if (result.skipped === 'too-large') skipped.tooLarge++;
    else if (result.skipped === 'parse-error') (skipped.unsupported++, parseErrors.push(r.f.path));
    else if (result.skipped === 'unsupported') skipped.unsupported++;
    else {
      scanned++;
      if (result.language) languages.add(result.language);
      for (const id of result.errors ?? []) ruleErrors.add(id);
      findings.push(...sastFindings(r.f.path, result));
    }
  }
  // A partial scope (a change) must not evict the rest of the project's results.
  if (useCache) await cache.save(ctx.files ? undefined : live).catch(() => {});

  const notes: string[] = [];
  if (unsupported.size) notes.push(`no rules for ${[...unsupported].sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} (${n} file${n === 1 ? '' : 's'})`).join(', ')}`);
  if (parseErrors.length) notes.push(`${parseErrors.length} file(s) could not be parsed: ${parseErrors.slice(0, 5).join(', ')}${parseErrors.length > 5 ? ', …' : ''}`);
  if (ruleErrors.size) notes.push(`rules that failed on some files: ${[...ruleErrors].slice(0, 10).join(', ')}`);
  if (testFiles) notes.push(`${testFiles} test file(s) not analyzed (use --include-tests to analyze them)`);
  if (skipped.minified) notes.push(`${skipped.minified} minified/generated file(s) not analyzed`);
  notes.push('pattern and local data-flow checks within one function; no cross-file analysis');

  const coverage: CoverageInput = {
    engine: SAST_ENGINE,
    category: 'sast',
    status: 'ok',
    reason: notes.join('; '),
    languages: [...languages].sort(),
    filesScanned: scanned,
    filesSkipped: skipped,
    network: false,
    durationMs: Date.now() - started,
  };
  return { findings, coverage: [coverage] };
}

export const sastScanner: Scanner = {
  id: SAST_ENGINE,
  category: 'sast',
  title: 'Static analysis (built-in rules)',
  run: (ctx) => scanSast(ctx),
};

/** Rule counts per engine, for rating bases ("N rules across …"). */
export const sastRuleCount = (): number => SAST_RULES.length;
