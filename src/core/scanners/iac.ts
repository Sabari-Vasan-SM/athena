import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CoverageInput, FindingInput } from '../findings/finding.js';
import { codeFingerprint, normalizeLine, occurrenceCounter } from '../findings/fingerprint.js';
import { mapLimit, sniffBinary, walkProject, type FileEntry } from '../fs/walker.js';
import { analyzeIacFile, classifyIacPath, MAX_IAC_FILE_BYTES } from '../iac/engine.js';
import { IAC_RULES, IAC_RULES_BY_ID } from '../iac/rules.js';
import type { IacFileResult, IacKind } from '../iac/types.js';
import type { Scanner, ScanContext, ScannerOutput } from './types.js';

export { IAC_RULES } from '../iac/rules.js';

/**
 * Built-in infrastructure-as-code checks: Dockerfiles, Kubernetes manifests, Terraform,
 * GitHub Actions workflows and Docker Compose files (src/core/iac/).
 *
 * Only literal configuration is evaluated. Values that come from variables, modules,
 * expressions, build arguments or templates are UNKNOWN: never flagged, and counted in
 * coverage ("N Terraform values … were not evaluated") so the gap is visible.
 */

export const IAC_ENGINE = 'athena-iac';

const KIND_LABEL: Record<IacKind, string> = {
  dockerfile: 'Dockerfile',
  kubernetes: 'Kubernetes',
  terraform: 'Terraform',
  'github-actions': 'GitHub Actions',
  compose: 'Compose',
};

const UNKNOWN_SOURCE: Record<IacKind, string> = {
  dockerfile: 'come from build arguments or variables',
  kubernetes: 'use variable substitution',
  terraform: 'come from variables, expressions or modules',
  'github-actions': 'use expressions',
  compose: 'use variable interpolation',
};

export interface IacScanOptions {
  /** A project walk to reuse (otherwise the project is walked). */
  walk?: FileEntry[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Findings for one analyzed file. `text` supplies the line for each fingerprint (masked where a value is involved). */
export function iacFindings(file: string, text: string, result: IacFileResult): FindingInput[] {
  const lines = text.split('\n');
  const next = occurrenceCounter();
  const out: FindingInput[] = [];
  for (const m of result.matches) {
    const rule = IAC_RULES_BY_ID.get(m.ruleId);
    if (!rule) continue;
    let lineText = lines[m.line - 1] ?? '';
    if (lineText.endsWith('\r')) lineText = lineText.slice(0, -1);
    const mask = m.mask ? ([Math.max(0, Math.min(m.mask[0], lineText.length)), Math.max(0, Math.min(m.mask[1], lineText.length))] as [number, number]) : undefined;
    const norm = normalizeLine(lineText, mask);
    const confidence = m.confidence ?? rule.confidence;
    out.push({
      fingerprint: codeFingerprint({ ruleId: rule.id, file, lineText, ...(mask ? { mask } : {}), occurrence: next(rule.id, file, norm) }),
      ruleId: rule.id,
      category: 'iac',
      severity: m.severity ?? rule.severity,
      confidence,
      label: 'DETECTED',
      potential: confidence === 'low',
      title: rule.title,
      message: `${m.message ?? rule.description.split('. ')[0]} (${file}:${m.line})`,
      cwe: rule.cwe,
      owasp: rule.owasp,
      location: { file, startLine: m.line, ...(m.column ? { startColumn: m.column } : {}) },
      engine: { id: IAC_ENGINE },
      help: { text: rule.help, ...(rule.helpUrl ? { url: rule.helpUrl } : {}) },
    });
  }
  return out;
}

export async function scanIac(ctx: ScanContext, opts: IacScanOptions = {}): Promise<ScannerOutput> {
  const started = Date.now();
  let files = opts.walk ?? (await walkProject(ctx.root, { config: ctx.config, signal: ctx.signal })).files;
  if (ctx.files) {
    const scope = new Set(ctx.files);
    files = files.filter((f) => scope.has(f.path));
  }
  const skipped = { tooLarge: 0, binary: 0, minified: 0, unreadable: 0, unsupported: 0 };
  const candidates = files.flatMap((f) => {
    const cls = classifyIacPath(f.path);
    return cls ? [{ f, cls }] : [];
  });

  const results = await mapLimit(candidates, 16, async ({ f, cls }) => {
    ctx.signal?.throwIfAborted();
    // A big YAML file is only IaC if it is a manifest — unknown without reading it, so not counted.
    if (f.large || f.size > MAX_IAC_FILE_BYTES) return (cls !== 'yaml' && skipped.tooLarge++, null);
    if (f.binary) return (cls !== 'yaml' && skipped.binary++, null);
    let buf: Buffer;
    try {
      buf = await fs.readFile(path.join(ctx.root, f.path));
    } catch {
      return (cls !== 'yaml' && skipped.unreadable++, null);
    }
    if (sniffBinary(buf)) return (cls !== 'yaml' && skipped.binary++, null);
    const text = buf.toString('utf8');
    return { file: f.path, text, result: analyzeIacFile(f.path, text) };
  });

  const findings: FindingInput[] = [];
  const kinds = new Set<IacKind>();
  const unknownBy = new Map<IacKind, number>();
  const templated: string[] = [];
  const parseErrors: string[] = [];
  let modules = 0;
  let scanned = 0;
  for (const r of results) {
    if (!r || !r.result.kind) continue;
    const { result } = r;
    const kind = result.kind!;
    if (result.skipped === 'too-large') skipped.tooLarge++;
    else if (result.skipped === 'templated') (skipped.unsupported++, templated.push(r.file));
    else if (result.skipped === 'parse-error') (skipped.unsupported++, parseErrors.push(r.file));
    else {
      scanned++;
      kinds.add(kind);
      if (result.unknown) unknownBy.set(kind, (unknownBy.get(kind) ?? 0) + result.unknown);
      modules += result.modules ?? 0;
      findings.push(...iacFindings(r.file, r.text, result));
    }
  }

  const notes: string[] = [];
  if (!scanned && !templated.length && !parseErrors.length && !skipped.tooLarge && !skipped.binary && !skipped.unreadable) notes.push('no IaC files found');
  for (const [kind, n] of [...unknownBy].sort((a, b) => b[1] - a[1])) {
    notes.push(`${plural(n, `${KIND_LABEL[kind]} value`)} ${UNKNOWN_SOURCE[kind]} and ${n === 1 ? 'was' : 'were'} not evaluated`);
  }
  if (modules) notes.push(`${plural(modules, 'Terraform module call')} not evaluated (resources defined in modules are not checked)`);
  if (templated.length) notes.push(`${plural(templated.length, 'Helm/Go template')} not evaluated${templated.length <= 5 ? `: ${templated.join(', ')}` : ''}`);
  if (parseErrors.length) notes.push(`${plural(parseErrors.length, 'IaC file')} could not be parsed: ${parseErrors.slice(0, 5).join(', ')}${parseErrors.length > 5 ? ', …' : ''}`);
  if (scanned) notes.push('literal configuration only; variables, modules and templates are not evaluated');

  const coverage: CoverageInput = {
    engine: IAC_ENGINE,
    category: 'iac',
    status: 'ok',
    reason: notes.join('; '),
    languages: [...kinds].sort(),
    filesScanned: scanned,
    filesSkipped: skipped,
    network: false,
    durationMs: Date.now() - started,
  };
  return { findings, coverage: [coverage] };
}

export const iacScanner: Scanner = {
  id: IAC_ENGINE,
  category: 'iac',
  title: 'Infrastructure as code (built-in rules)',
  run: (ctx) => scanIac(ctx),
};

/** Rule count, for rating bases ("N rules across …"). */
export const iacRuleCount = (): number => IAC_RULES.length;
