import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Confidence, FindingInput, Severity } from '../../findings/finding.js';
import { codeFingerprint, normalizeLine, occurrenceCounter } from '../../findings/fingerprint.js';
import type { Scanner } from '../types.js';
import {
  asArray,
  asRecord,
  coverage,
  DEFAULT_EXTERNAL_TIMEOUT_MS,
  extractCwes,
  fileReader,
  filterToScope,
  lineOf,
  notify,
  posInt,
  prepareTool,
  redactMessage,
  relPath,
  sanitizeRuleId,
  str,
  strings,
  uniq,
  type ExternalOptions,
  type ParseContext,
} from './common.js';
import { runFailure, runTool } from './run-tool.js';

/**
 * Semgrep (SAST), only with the project's own rules. Athena never asks Semgrep for
 * registry packs (`--config auto`, `p/…`): only local config paths are passed, with
 * metrics and the version check off, so a scan sends nothing anywhere.
 */

export const SEMGREP_CONFIG_CANDIDATES = ['.semgrep.yml', '.semgrep.yaml', 'semgrep.yml', 'semgrep.yaml', '.semgrep'] as const;

/** Local Semgrep configs present at the project root (files, or the `.semgrep/` directory). */
export async function findSemgrepConfigs(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of SEMGREP_CONFIG_CANDIDATES) {
    const st = await fs.stat(path.join(root, name)).catch(() => null);
    if (!st) continue;
    if (name === '.semgrep' ? st.isDirectory() : st.isFile()) out.push(name);
  }
  return out;
}

export function semgrepArgs(configs: string[]): string[] {
  return ['scan', '--json', '--quiet', '--metrics=off', '--disable-version-check', ...configs.flatMap((c) => ['--config', `./${c}`]), '.'];
}

const SEMGREP_SEVERITY: Record<string, Severity> = { ERROR: 'high', WARNING: 'medium', INFO: 'low', CRITICAL: 'critical', HIGH: 'high', MEDIUM: 'medium', LOW: 'low' };
const CONFIDENCE: Record<string, Confidence> = { HIGH: 'high', MEDIUM: 'medium', LOW: 'low' };

export interface SemgrepParse {
  findings: FindingInput[];
  /** Errors Semgrep reported alongside its results (count). */
  errors: number;
}

/** Map `semgrep --json` output (`{ results: [...], errors: [...] }`) to findings. Throws on an unexpected shape. */
export async function parseSemgrep(json: unknown, ctx: ParseContext): Promise<SemgrepParse> {
  const root = asRecord(json);
  if (!Array.isArray(root.results)) throw new Error('Semgrep output has no "results" list');
  const read = fileReader(ctx);
  const occurrence = occurrenceCounter();
  const findings: FindingInput[] = [];
  for (const raw of root.results) {
    const r = asRecord(raw);
    const extra = asRecord(r.extra);
    const meta = asRecord(extra.metadata);
    const file = relPath(ctx.root, String(r.path ?? ''));
    const checkId = str(r.check_id);
    if (!file || !checkId) continue;
    const start = asRecord(r.start);
    const end = asRecord(r.end);
    const startLine = posInt(start.line);
    const ruleId = sanitizeRuleId('semgrep/', checkId);
    // The source line, from disk. `extra.lines` is a fallback (it is "requires login" for some rules).
    let lineText = await lineOf(read, file, startLine);
    if (lineText === undefined) {
      const lines = str(extra.lines);
      lineText = lines && !/^requires login$/i.test(lines.trim()) ? lines.split(/\r?\n/)[0]! : '';
    }
    const norm = normalizeLine(lineText);
    const fingerprint = codeFingerprint({ ruleId, file, lineText, occurrence: occurrence(ruleId, file, norm) });
    const metavarValues = Object.values(asRecord(extra.metavars))
      .map((m) => str(asRecord(m).abstract_content))
      .filter((v): v is string => Boolean(v));
    const shortName = checkId.split('.').pop() ?? checkId;
    const message = redactMessage(str(extra.message) ?? `Semgrep rule ${checkId} matched.`, metavarValues);
    const confidence = CONFIDENCE[String(meta.confidence ?? '').toUpperCase()] ?? 'medium';
    const references = strings(meta.references);
    const url = str(meta.source) ?? references.find((u) => /^https?:\/\//.test(u));
    findings.push({
      fingerprint,
      ruleId,
      category: 'sast',
      severity: SEMGREP_SEVERITY[String(extra.severity ?? '').toUpperCase()] ?? 'unrated',
      confidence,
      label: 'DETECTED',
      potential: false,
      title: `${shortName} (Semgrep)`.slice(0, 300),
      message: `${message} (${file}${startLine ? `:${startLine}` : ''})`.slice(0, 600),
      cwe: extractCwes(meta.cwe),
      owasp: uniq(strings(meta.owasp).map((s) => s.trim())),
      location: {
        file,
        ...(startLine ? { startLine } : {}),
        ...(posInt(start.col) ? { startColumn: posInt(start.col) } : {}),
        ...(posInt(end.line) ? { endLine: posInt(end.line) } : {}),
        ...(posInt(end.col) ? { endColumn: posInt(end.col) } : {}),
      },
      engine: { id: 'semgrep', ...(ctx.engineVersion ? { version: ctx.engineVersion } : {}) },
      ...(url ? { help: { text: `See the Semgrep rule ${checkId}.`, url } } : {}),
    });
  }
  return { findings, errors: asArray(root.errors).length };
}

export function semgrepScanner(opts: ExternalOptions): Scanner {
  return {
    id: 'semgrep',
    category: 'sast',
    title: 'Semgrep (local rules)',
    async run(ctx) {
      const prep = await prepareTool('semgrep', ['sast'], opts, ctx);
      if ('skip' in prep) return { findings: [], coverage: prep.skip };
      const configs = await findSemgrepConfigs(ctx.root);
      if (!configs.length) return { findings: [], coverage: [coverage('semgrep', 'sast', 'skipped', { reason: 'no local Semgrep config' })] };
      const timeoutMs = opts.timeoutMs ?? DEFAULT_EXTERNAL_TIMEOUT_MS;
      notify(opts, { tool: 'semgrep', phase: 'start' });
      const run = await runTool({ cmd: prep.tool.path, args: semgrepArgs(configs), cwd: ctx.root, timeoutMs, ...(ctx.signal ? { signal: ctx.signal } : {}), env: { SEMGREP_SEND_METRICS: 'off', SEMGREP_ENABLE_VERSION_CHECK: '0' } });
      const cov = (status: 'ok' | 'failed' | 'timeout', reason?: string) => coverage('semgrep', 'sast', status, { ...(reason ? { reason } : {}), target: configs.join(', '), durationMs: run.durationMs });
      try {
        ctx.signal?.throwIfAborted();
        let out;
        const failure = runFailure(run, timeoutMs, [0, 1]);
        if (failure) out = { findings: [], coverage: [cov(failure.status, failure.reason)] };
        else {
          try {
            const parsed = await parseSemgrep(await run.readJson(), { root: ctx.root, ...(prep.engine.version ? { engineVersion: prep.engine.version } : {}) });
            out = { findings: await filterToScope(parsed.findings, ctx), coverage: [cov('ok', parsed.errors ? `Semgrep reported ${parsed.errors} error(s); some files or rules may not have been analysed` : undefined)] };
          } catch (err) {
            out = { findings: [], coverage: [cov('failed', (err as Error).message)] };
          }
        }
        notify(opts, { tool: 'semgrep', phase: 'end', status: out.coverage[0]!.status, durationMs: run.durationMs });
        return out;
      } finally {
        await run.dispose();
      }
    },
  };
}
