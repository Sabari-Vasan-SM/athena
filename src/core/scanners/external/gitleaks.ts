import type { FindingInput } from '../../findings/finding.js';
import { codeFingerprint, normalizeLine, occurrenceCounter } from '../../findings/fingerprint.js';
import type { Scanner } from '../types.js';
import { asRecord, coverage, DEFAULT_EXTERNAL_TIMEOUT_MS, fileReader, filterToScope, lineOf, notify, posInt, prepareTool, relPath, sanitizeRuleId, str, type ExternalOptions, type ParseContext } from './common.js';
import { runFailure, runTool, versionAtLeast, type ToolRun } from './run-tool.js';

/**
 * Gitleaks (secrets) over the working tree, never Git history. The report contains
 * `Secret`, `Match` and `Line` fields (redacted with --redact, but still): none of them is
 * ever copied into a finding, message or fingerprint. Fingerprints hash the line read
 * from disk with the reported column span masked, like Athena's own secret scanner.
 */

/** `gitleaks dir` exists from 8.19; older versions use `detect --no-git --source`. */
export function gitleaksArgs(reportPath: string, legacy: boolean): string[] {
  const common = ['--redact', '--report-format', 'json', '--report-path', reportPath, '--no-banner', '--exit-code', '1'];
  return legacy ? ['detect', '--no-git', '--source', '.', ...common] : ['dir', ...common, '.'];
}

/** Map a Gitleaks JSON report (an array of leaks) to findings. Throws on an unexpected shape. */
export async function parseGitleaks(json: unknown, ctx: ParseContext): Promise<FindingInput[]> {
  if (!Array.isArray(json)) throw new Error('Gitleaks report is not a JSON array');
  const read = fileReader(ctx);
  const occurrence = occurrenceCounter();
  const findings: FindingInput[] = [];
  for (const raw of json) {
    const r = asRecord(raw);
    const file = relPath(ctx.root, String(r.File ?? ''));
    const ruleIdRaw = str(r.RuleID);
    if (!file || !ruleIdRaw) continue;
    const ruleId = sanitizeRuleId('secret/gitleaks-', ruleIdRaw);
    const startLine = posInt(r.StartLine);
    const endLine = posInt(r.EndLine);
    const startColumn = posInt(r.StartColumn);
    const endColumn = posInt(r.EndColumn);
    const line = (await lineOf(read, file, startLine)) ?? '';
    // Columns are 1-based; mask [StartColumn, EndColumn] (end treated as inclusive, which
    // over-masks by at most one character). A multi-line match is masked to end of line.
    let mask: [number, number] | undefined;
    if (line && startColumn) {
      const from = Math.min(startColumn - 1, line.length);
      const to = endLine && startLine && endLine > startLine ? line.length : Math.min(Math.max(endColumn ?? line.length, from), line.length);
      mask = [from, to];
    }
    const lineText = line && mask ? line : '';
    const norm = normalizeLine(lineText, mask);
    const description = str(r.Description)?.slice(0, 120);
    findings.push({
      fingerprint: codeFingerprint({ ruleId, file, lineText, ...(mask && lineText ? { mask } : {}), occurrence: occurrence(ruleId, file, norm) }),
      ruleId,
      category: 'secret',
      severity: 'high',
      confidence: 'medium',
      label: 'DETECTED',
      potential: false,
      title: `Hardcoded secret (${description ?? ruleIdRaw}, Gitleaks)`.slice(0, 300),
      message: `Gitleaks rule ${ruleIdRaw} matched in ${file}${startLine ? `:${startLine}` : ''}. Athena does not store the value.`.slice(0, 600),
      cwe: ['CWE-798'],
      location: {
        file,
        ...(startLine ? { startLine } : {}),
        ...(startColumn ? { startColumn } : {}),
        ...(endLine ? { endLine } : {}),
        ...(endColumn ? { endColumn } : {}),
      },
      engine: { id: 'gitleaks', ...(ctx.engineVersion ? { version: ctx.engineVersion } : {}) },
      help: { text: 'Remove the secret from the code, rotate it, and load it from the environment or a secret manager.' },
    });
  }
  return findings;
}

export function gitleaksScanner(opts: ExternalOptions): Scanner {
  return {
    id: 'gitleaks',
    category: 'secret',
    title: 'Gitleaks (secrets)',
    async run(ctx) {
      const prep = await prepareTool('gitleaks', ['secret'], opts, ctx, ['version']);
      if ('skip' in prep) return { findings: [], coverage: prep.skip };
      const timeoutMs = opts.timeoutMs ?? DEFAULT_EXTERNAL_TIMEOUT_MS;
      notify(opts, { tool: 'gitleaks', phase: 'start' });
      const go = (legacy: boolean) => runTool({ cmd: prep.tool.path, args: (out) => gitleaksArgs(out, legacy), cwd: ctx.root, timeoutMs, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      let run: ToolRun = await go(versionAtLeast(prep.engine.version, '8.19.0') === false);
      if (run.code !== null && run.code !== 0 && /unknown command|unknown flag/i.test(run.stderr) && versionAtLeast(prep.engine.version, '8.19.0') !== false) {
        await run.dispose();
        run = await go(true);
      }
      const cov = (status: 'ok' | 'failed' | 'timeout', reason?: string) => coverage('gitleaks', 'secret', status, { ...(reason ? { reason } : {}), durationMs: run.durationMs });
      try {
        ctx.signal?.throwIfAborted();
        let out;
        // Exit code 1 means "leaks found" — but Gitleaks also exits 1 on fatal errors, so a
        // missing or unparsable report is a failure, never "no leaks".
        const failure = runFailure(run, timeoutMs, [0, 1]);
        if (failure) out = { findings: [], coverage: [cov(failure.status, failure.reason)] };
        else {
          try {
            const findings = await parseGitleaks(await run.readJson(), { root: ctx.root, ...(prep.engine.version ? { engineVersion: prep.engine.version } : {}) });
            out = { findings: await filterToScope(findings, ctx), coverage: [cov('ok')] };
          } catch (err) {
            out = { findings: [], coverage: [cov('failed', `${(err as Error).message}${run.code === 1 ? ' (exit code 1)' : ''}`)] };
          }
        }
        notify(opts, { tool: 'gitleaks', phase: 'end', status: out.coverage[0]!.status, durationMs: run.durationMs });
        return out;
      } finally {
        await run.dispose();
      }
    },
  };
}
