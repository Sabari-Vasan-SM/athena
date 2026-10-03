import type { FindingInput, Severity } from '../../findings/finding.js';
import { packageFingerprint } from '../../findings/fingerprint.js';
import { DEPENDENCY_RULE } from '../dependencies.js';
import type { Scanner } from '../types.js';
import {
  asArray,
  asRecord,
  coverage,
  cvssSeverity,
  DEFAULT_EXTERNAL_TIMEOUT_MS,
  extractCwes,
  GHSA,
  mapSeverityWord,
  networkDenied,
  notify,
  prepareTool,
  relPath,
  str,
  strings,
  uniq,
  type ExternalOptions,
  type ParseContext,
} from './common.js';
import { runFailure, runTool, versionAtLeast, type ToolRun } from './run-tool.js';

/**
 * OSV-Scanner (vulnerable dependencies from lockfiles). It queries osv.dev, so offline /
 * `network: deny` uses `--offline` (local databases) when the installed version has it,
 * and is skipped otherwise.
 */

/** v2: `scan source`; v1: the root command. `--offline` exists from v1.5. */
export function osvArgs(legacy: boolean, offline: boolean): string[] {
  return [...(legacy ? [] : ['scan', 'source']), '--format', 'json', ...(offline ? ['--offline'] : []), '-r', '.'];
}

/** OSV ecosystem names → the ones Athena's own audits use (dependencies.ts). */
const ECOSYSTEM: Record<string, string> = {
  npm: 'npm',
  pypi: 'python',
  go: 'go',
  'crates.io': 'cargo',
  packagist: 'composer',
  maven: 'maven',
  nuget: 'nuget',
  rubygems: 'rubygems',
  pub: 'pub',
  hex: 'hex',
  swifturl: 'swift',
};
export const osvEcosystem = (e: string): string => ECOSYSTEM[e.toLowerCase()] ?? e.toLowerCase().replace(/[^a-z0-9.-]+/g, '-');

function severityOf(vulns: Record<string, unknown>[], maxSeverity: unknown): Severity {
  let best: Severity = 'unrated';
  const rank: Record<Severity, number> = { critical: 5, high: 4, medium: 3, low: 2, info: 1, unrated: 0 };
  const consider = (s: Severity) => {
    if (rank[s] > rank[best]) best = s;
  };
  for (const v of vulns) consider(mapSeverityWord(asRecord(v.database_specific).severity));
  if (best !== 'unrated') return best;
  const score = typeof maxSeverity === 'string' || typeof maxSeverity === 'number' ? Number(maxSeverity) : NaN;
  if (Number.isFinite(score)) return cvssSeverity(score);
  for (const v of vulns) {
    for (const s of asArray(v.severity)) {
      const n = Number(asRecord(s).score);
      if (Number.isFinite(n)) consider(cvssSeverity(n));
    }
  }
  return best;
}

function fixedVersion(vulns: Record<string, unknown>[], name: string): string | undefined {
  for (const v of vulns) {
    for (const a of asArray(v.affected)) {
      const ar = asRecord(a);
      const affectedName = str(asRecord(ar.package).name);
      if (affectedName && affectedName.toLowerCase() !== name.toLowerCase()) continue;
      for (const r of asArray(ar.ranges)) for (const e of asArray(asRecord(r).events)) {
        const fixed = str(asRecord(e).fixed);
        if (fixed) return fixed;
      }
    }
  }
  return undefined;
}

/** Map `osv-scanner --format json` output (`{ results: [{ source, packages: [...] }] }`) to findings. */
export function parseOsv(json: unknown, ctx: ParseContext): FindingInput[] {
  const root = asRecord(json);
  if (!Array.isArray(root.results)) throw new Error('OSV-Scanner output has no "results" list');
  const engine = { id: 'osv-scanner', ...(ctx.engineVersion ? { version: ctx.engineVersion } : {}) };
  const byFp = new Map<string, FindingInput>();
  for (const rawR of root.results) {
    const r = asRecord(rawR);
    const manifest = relPath(ctx.root, str(asRecord(r.source).path) ?? '') ?? undefined;
    for (const rawP of asArray(r.packages)) {
      const p = asRecord(rawP);
      const pkg = asRecord(p.package);
      const name = str(pkg.name);
      if (!name) continue;
      const ecosystem = osvEcosystem(str(pkg.ecosystem) ?? 'unknown');
      const version = str(pkg.version);
      const vulns = asArray(p.vulnerabilities).map(asRecord);
      const byId = new Map(vulns.map((v) => [String(v.id ?? ''), v]));
      // `groups` collapses aliases (GHSA + CVE + PYSEC…) into one problem; without them, one per vulnerability.
      const groups = asArray(p.groups).length
        ? asArray(p.groups).map((g) => ({ ids: uniq([...strings(asRecord(g).ids), ...strings(asRecord(g).aliases)]), max: asRecord(g).max_severity }))
        : vulns.map((v) => ({ ids: uniq([str(v.id), ...strings(v.aliases)]), max: undefined as unknown }));
      for (const g of groups) {
        const members = g.ids.map((id) => byId.get(id)).filter((v): v is Record<string, unknown> => Boolean(v));
        const allIds = uniq([...g.ids, ...members.flatMap((v) => strings(v.aliases))]);
        if (!allIds.length) continue;
        const ghsa = allIds.find((id) => GHSA.test(id) && id.length === 'GHSA-xxxx-xxxx-xxxx'.length);
        const id = ghsa ?? allIds[0]!;
        const ids = uniq([id, ...allIds]);
        const fingerprint = packageFingerprint({ ruleId: DEPENDENCY_RULE, ecosystem, name, ...(manifest ? { manifest } : {}), advisoryId: id });
        if (byFp.has(fingerprint)) continue;
        const main = byId.get(id) ?? members[0] ?? {};
        const summary = str(main.summary) ?? members.map((v) => str(v.summary)).find(Boolean) ?? id;
        const fixedIn = fixedVersion(members, name);
        const url = ghsa ? `https://github.com/advisories/${ghsa}` : `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
        byFp.set(fingerprint, {
          fingerprint,
          ruleId: DEPENDENCY_RULE,
          category: 'dependency',
          severity: severityOf(members, g.max),
          confidence: 'high',
          label: 'FACT',
          potential: false,
          title: `${name}: ${summary}`.slice(0, 300),
          message: `${version ? `${name}@${version}` : name} is affected by ${id}${summary !== id ? ` (${summary})` : ''}, as reported by osv-scanner.`.slice(0, 600),
          cwe: extractCwes(members.flatMap((v) => strings(asRecord(v.database_specific).cwe_ids))),
          package: {
            ecosystem,
            name,
            ...(version ? { version } : {}),
            ...(manifest ? { manifest } : {}),
            advisoryIds: ids,
            ...(fixedIn ? { fixedIn, fixAvailable: true } : {}),
          },
          engine,
          help: { text: fixedIn ? `Upgrade ${name} to ${fixedIn} or later.` : `No fixed version was reported for ${name}. Check the advisory for mitigations.`, url },
        });
      }
    }
  }
  return [...byFp.values()];
}

export function osvScanner(opts: ExternalOptions): Scanner {
  return {
    id: 'osv-scanner',
    category: 'dependency',
    title: 'OSV-Scanner (dependencies)',
    async run(ctx) {
      const prep = await prepareTool('osv-scanner', ['dependency'], opts, ctx);
      if ('skip' in prep) return { findings: [], coverage: prep.skip };
      const timeoutMs = opts.timeoutMs ?? DEFAULT_EXTERNAL_TIMEOUT_MS;
      const offline = networkDenied(opts, ctx);
      const v2 = versionAtLeast(prep.engine.version, '2.0.0');
      if (offline && versionAtLeast(prep.engine.version, '1.5.0') !== true) {
        return { findings: [], coverage: [coverage('osv-scanner', 'dependency', 'skipped', { reason: `${ctx.offline ? 'offline' : 'network denied by policy'}: this osv-scanner version has no --offline mode` })] };
      }
      notify(opts, { tool: 'osv-scanner', phase: 'start' });
      const go = (legacy: boolean) => runTool({ cmd: prep.tool.path, args: osvArgs(legacy, offline), cwd: ctx.root, timeoutMs, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      let run: ToolRun = await go(v2 === false);
      if (v2 === undefined && run.code !== null && run.code > 1 && run.code !== 128 && /unknown|no such|invalid/i.test(run.stderr)) {
        await run.dispose();
        run = await go(true);
      }
      const cov = (status: 'ok' | 'failed' | 'timeout' | 'unavailable', reason?: string) =>
        coverage('osv-scanner', 'dependency', status, { ...(reason ? { reason } : {}), network: status === 'ok' && !offline, durationMs: run.durationMs });
      try {
        ctx.signal?.throwIfAborted();
        let out: { findings: FindingInput[]; coverage: ReturnType<typeof cov>[] };
        const failure = runFailure(run, timeoutMs, [0, 1]);
        // 128: no packages / lockfiles found.
        if (failure && run.code === 128) out = { findings: [], coverage: [cov('unavailable', 'no supported lockfiles found')] };
        else if (failure && offline && /offline|local (db|database)|database/i.test(run.stderr)) out = { findings: [], coverage: [cov('unavailable', 'offline and no local OSV database')] };
        else if (failure) out = { findings: [], coverage: [cov(failure.status, failure.reason)] };
        else {
          try {
            const findings = parseOsv(await run.readJson(), { root: ctx.root, ...(prep.engine.version ? { engineVersion: prep.engine.version } : {}) });
            out = { findings, coverage: [cov('ok', offline ? 'offline: local OSV databases only' : undefined)] };
          } catch (err) {
            out = { findings: [], coverage: [cov('failed', (err as Error).message)] };
          }
        }
        notify(opts, { tool: 'osv-scanner', phase: 'end', status: out.coverage[0]!.status, durationMs: run.durationMs });
        return out;
      } finally {
        await run.dispose();
      }
    },
  };
}
