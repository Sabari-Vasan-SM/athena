import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Category, CoverageInput, FindingInput } from '../../findings/finding.js';
import { codeFingerprint, fileFingerprint, normalizeLine, occurrenceCounter, packageFingerprint } from '../../findings/fingerprint.js';
import { DEPENDENCY_RULE } from '../dependencies.js';
import type { Scanner } from '../types.js';
import {
  asArray,
  asRecord,
  coverage,
  DEFAULT_EXTERNAL_TIMEOUT_MS,
  extractCwes,
  fileReader,
  filterToScope,
  GHSA,
  lineOf,
  mapSeverityWord,
  networkDenied,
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
 * Trivy filesystem scan: vulnerable dependencies (from lockfiles), IaC misconfigurations
 * and secrets. Offline (or `external.network: deny`) uses only a cached vulnerability
 * DB; without one, the dependency part is reported `unavailable`, never "ok".
 */

export const OFFLINE_FLAGS = ['--offline-scan', '--skip-db-update', '--skip-java-db-update'];

export function trivyArgs(outputPath: string, scanners: string[], offline: boolean): string[] {
  return ['fs', '--scanners', scanners.join(','), '--format', 'json', '--quiet', '--output', outputPath, ...(offline ? OFFLINE_FLAGS : []), '.'];
}

/** Trivy result `Type` → the ecosystem names Athena's own audits use (dependencies.ts). */
const ECOSYSTEM: Record<string, string> = {
  npm: 'npm',
  yarn: 'npm',
  pnpm: 'npm',
  bun: 'npm',
  'node-pkg': 'npm',
  pip: 'python',
  pipenv: 'python',
  poetry: 'python',
  uv: 'python',
  'python-pkg': 'python',
  gomod: 'go',
  gobinary: 'go',
  cargo: 'cargo',
  'rust-binary': 'cargo',
  composer: 'composer',
  'composer-vendor': 'composer',
  jar: 'maven',
  pom: 'maven',
  gradle: 'maven',
  sbt: 'maven',
  nuget: 'nuget',
  'dotnet-core': 'nuget',
  'packages-props': 'nuget',
  bundler: 'rubygems',
  gemspec: 'rubygems',
  pub: 'pub',
  swift: 'swift',
  cocoapods: 'cocoapods',
  hex: 'hex',
  conan: 'conan',
};
export const trivyEcosystem = (type: string): string => ECOSYSTEM[type.toLowerCase()] ?? type.toLowerCase();

/** Candidate Trivy cache directories, in Trivy's own order of preference. */
export function trivyCacheDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  if (env.TRIVY_CACHE_DIR) out.push(env.TRIVY_CACHE_DIR);
  if (env.XDG_CACHE_HOME) out.push(path.join(env.XDG_CACHE_HOME, 'trivy'));
  const home = os.homedir();
  out.push(path.join(home, '.cache', 'trivy'));
  if (process.platform === 'darwin') out.push(path.join(home, 'Library', 'Caches', 'trivy'));
  if (process.platform === 'win32' && env.LOCALAPPDATA) out.push(path.join(env.LOCALAPPDATA, 'trivy'));
  return uniq(out);
}

/** Whether a vulnerability DB is cached locally (needed for an offline scan). */
export async function hasCachedTrivyDb(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  for (const dir of trivyCacheDirs(env)) {
    if (await fs.stat(path.join(dir, 'db', 'trivy.db')).then((s) => s.isFile()).catch(() => false)) return true;
  }
  return false;
}

/** Prefer a GHSA id (what npm audit reports) so findings from both engines share a fingerprint. */
function primaryAdvisory(v: Record<string, unknown>): { id: string; ids: string[] } {
  const vid = str(v.VulnerabilityID) ?? 'unknown';
  const vendor = strings(v.VendorIDs);
  const fromUrls = [str(v.PrimaryURL), ...strings(v.References)].map((u) => (u ? GHSA.exec(u)?.[0] : undefined));
  const ghsa = [vid, ...vendor].find((x) => GHSA.test(x)) ?? fromUrls.find(Boolean);
  const id = ghsa ? ghsa.replace(/^ghsa/i, 'GHSA') : vid;
  return { id, ids: uniq([id, vid, ...vendor]) };
}

export interface TrivyParse {
  findings: FindingInput[];
  /** Categories with at least one result target (informational). */
  targets: Record<'dependency' | 'iac' | 'secret', number>;
}

/** Map `trivy fs --format json` output (`{ Results: [...] }`) to findings. Throws on an unexpected shape. */
export async function parseTrivy(json: unknown, ctx: ParseContext): Promise<TrivyParse> {
  const root = asRecord(json);
  // Trivy omits `Results` when nothing was found; any other shape is unexpected.
  if (root.Results !== undefined && !Array.isArray(root.Results)) throw new Error('Trivy output has an invalid "Results" field');
  if (root.Results === undefined && root.SchemaVersion === undefined && root.ArtifactName === undefined) throw new Error('Trivy output is not a Trivy JSON report');
  const read = fileReader(ctx);
  const occurrence = occurrenceCounter();
  const engine = { id: 'trivy', ...(ctx.engineVersion ? { version: ctx.engineVersion } : {}) };
  const byFp = new Map<string, FindingInput>();
  const targets = { dependency: 0, iac: 0, secret: 0 };
  const add = (f: FindingInput) => {
    if (!byFp.has(f.fingerprint)) byFp.set(f.fingerprint, f);
  };

  for (const raw of asArray(root.Results)) {
    const r = asRecord(raw);
    const target = str(r.Target) ?? '';
    const file = relPath(ctx.root, target);
    const type = str(r.Type) ?? '';

    const vulns = asArray(r.Vulnerabilities);
    if (vulns.length) targets.dependency++;
    for (const rawV of vulns) {
      const v = asRecord(rawV);
      const name = str(v.PkgName);
      if (!name) continue;
      const ecosystem = trivyEcosystem(type || 'unknown');
      const { id, ids } = primaryAdvisory(v);
      const manifest = file ?? undefined;
      const fingerprint = packageFingerprint({ ruleId: DEPENDENCY_RULE, ecosystem, name, ...(manifest ? { manifest } : {}), advisoryId: id });
      const version = str(v.InstalledVersion);
      const fixedIn = str(v.FixedVersion);
      const title = str(v.Title) ?? id;
      const url = str(v.PrimaryURL);
      add({
        fingerprint,
        ruleId: DEPENDENCY_RULE,
        category: 'dependency',
        severity: mapSeverityWord(v.Severity),
        confidence: 'high',
        label: 'FACT',
        potential: false,
        title: `${name}: ${title}`.slice(0, 300),
        message: `${version ? `${name}@${version}` : name} is affected by ${id}${title !== id ? ` (${title})` : ''}, as reported by trivy.`.slice(0, 600),
        cwe: extractCwes(v.CweIDs),
        package: {
          ecosystem,
          name,
          ...(version ? { version } : {}),
          ...(manifest ? { manifest } : {}),
          advisoryIds: ids,
          ...(fixedIn ? { fixedIn, fixAvailable: true } : {}),
        },
        engine,
        help: { text: fixedIn ? `Upgrade ${name} to ${fixedIn} or later.` : `No fixed version was reported for ${name}. Check the advisory for mitigations.`, ...(url ? { url } : {}) },
      });
    }

    const misconfigs = asArray(r.Misconfigurations).filter((m) => String(asRecord(m).Status ?? 'FAIL').toUpperCase() === 'FAIL');
    if (misconfigs.length) targets.iac++;
    for (const rawM of misconfigs) {
      const m = asRecord(rawM);
      if (!file) continue;
      const checkId = str(m.ID) ?? str(m.AVDID) ?? 'unknown';
      const ruleId = sanitizeRuleId('iac/trivy-', checkId);
      const cause = asRecord(m.CauseMetadata);
      const startLine = posInt(cause.StartLine);
      const endLine = posInt(cause.EndLine);
      const lineText = await lineOf(read, file, startLine);
      const occ = occurrence(ruleId, file, normalizeLine(lineText ?? ''));
      const fingerprint = lineText !== undefined ? codeFingerprint({ ruleId, file, lineText, occurrence: occ }) : fileFingerprint({ ruleId, file, key: String(occ) });
      const url = str(m.PrimaryURL) ?? strings(m.References)[0];
      const title = str(m.Title) ?? checkId;
      add({
        fingerprint,
        ruleId,
        category: 'iac',
        severity: mapSeverityWord(m.Severity),
        confidence: 'medium',
        label: 'DETECTED',
        potential: false,
        title: `${title} (Trivy ${checkId})`.slice(0, 300),
        message: `${redactMessage(str(m.Message) ?? str(m.Description) ?? title)} (${file}${startLine ? `:${startLine}` : ''})`.slice(0, 600),
        cwe: [],
        location: { file, ...(startLine ? { startLine } : {}), ...(endLine ? { endLine } : {}) },
        engine,
        ...(str(m.Resolution) || url ? { help: { text: str(m.Resolution) ?? `See ${checkId}.`, ...(url ? { url } : {}) } } : {}),
      });
    }

    const secrets = asArray(r.Secrets);
    if (secrets.length) targets.secret++;
    for (const rawS of secrets) {
      const s = asRecord(rawS);
      if (!file) continue;
      const ruleIdRaw = str(s.RuleID) ?? 'unknown';
      const ruleId = sanitizeRuleId('secret/trivy-', ruleIdRaw);
      const startLine = posInt(s.StartLine);
      const endLine = posInt(s.EndLine);
      const line = (await lineOf(read, file, startLine)) ?? '';
      // Trivy gives no columns. Its `Match` is the line with the secret replaced by `*`
      // one-for-one; when it lines up with the line on disk, mask exactly that span.
      // Otherwise hash nothing of the line (rule + file + occurrence only).
      const mask = secretMask(line, str(s.Match));
      const lineText = mask ? line : '';
      const occ = occurrence(ruleId, file, normalizeLine(lineText, mask));
      const title = str(s.Title)?.slice(0, 120) ?? ruleIdRaw;
      add({
        fingerprint: codeFingerprint({ ruleId, file, lineText, ...(mask ? { mask } : {}), occurrence: occ }),
        ruleId,
        category: 'secret',
        severity: mapSeverityWord(s.Severity) === 'unrated' ? 'high' : mapSeverityWord(s.Severity),
        confidence: 'medium',
        label: 'DETECTED',
        potential: false,
        title: `Hardcoded secret (${title}, Trivy)`.slice(0, 300),
        message: `Trivy rule ${ruleIdRaw} matched in ${file}${startLine ? `:${startLine}` : ''}. Athena does not store the value.`.slice(0, 600),
        cwe: ['CWE-798'],
        location: { file, ...(startLine ? { startLine } : {}), ...(endLine ? { endLine } : {}) },
        engine,
        help: { text: 'Remove the secret from the code, rotate it, and load it from the environment or a secret manager.' },
      });
    }
  }
  return { findings: [...byFp.values()], targets };
}

/** [start, end) of the redacted run in `match`, mapped onto `line`; undefined when they do not line up. */
export function secretMask(line: string, match: string | undefined): [number, number] | undefined {
  if (!line || !match) return undefined;
  const first = match.indexOf('*');
  const last = match.lastIndexOf('*');
  if (first < 0) return undefined;
  const prefix = match.slice(0, first);
  const suffix = match.slice(last + 1);
  // Trivy may trim the line; find where the match starts on the disk line.
  for (let offset = line.indexOf(prefix); offset >= 0; offset = line.indexOf(prefix, offset + 1)) {
    const from = offset + first;
    const to = offset + last + 1;
    if (to <= line.length && line.slice(to, to + suffix.length) === suffix) return [from, to];
    if (!prefix) break;
  }
  return undefined;
}

const TRIVY_CATEGORIES: { scanner: string; category: Category }[] = [
  { scanner: 'vuln', category: 'dependency' },
  { scanner: 'misconfig', category: 'iac' },
  { scanner: 'secret', category: 'secret' },
];

export interface TrivyScannerOptions extends ExternalOptions {
  /** For tests: decide whether a vulnerability DB is cached. */
  hasCachedDb?: () => Promise<boolean>;
}

export function trivyScanner(opts: TrivyScannerOptions): Scanner {
  return {
    id: 'trivy',
    category: 'dependency',
    title: 'Trivy (dependencies, IaC, secrets)',
    async run(ctx) {
      const categories = TRIVY_CATEGORIES.map((c) => c.category);
      const prep = await prepareTool('trivy', categories, opts, ctx);
      if ('skip' in prep) return { findings: [], coverage: prep.skip };
      const timeoutMs = opts.timeoutMs ?? DEFAULT_EXTERNAL_TIMEOUT_MS;
      const offline = networkDenied(opts, ctx);
      const pre: CoverageInput[] = [];
      let active = TRIVY_CATEGORIES;
      if (offline && !(await (opts.hasCachedDb ?? hasCachedTrivyDb)())) {
        pre.push(coverage('trivy', 'dependency', 'unavailable', { reason: 'offline and no cached Trivy vulnerability DB (run `trivy fs --download-db-only` once while online)' }));
        active = TRIVY_CATEGORIES.filter((c) => c.category !== 'dependency');
      }
      notify(opts, { tool: 'trivy', phase: 'start' });
      const run = await runTool({ cmd: prep.tool.path, args: (out) => trivyArgs(out, active.map((c) => c.scanner), offline), cwd: ctx.root, timeoutMs, ...(ctx.signal ? { signal: ctx.signal } : {}) });
      const covs = (status: CoverageInput['status'], reason?: string) =>
        active.map((c) => coverage('trivy', c.category, status, { ...(reason ? { reason } : {}), network: status === 'ok' && !offline, durationMs: run.durationMs }));
      try {
        ctx.signal?.throwIfAborted();
        let out: { findings: FindingInput[]; coverage: CoverageInput[] };
        const failure = runFailure(run, timeoutMs, [0]);
        if (failure && offline && /skip-db-update|first run|db.*not found|no such file.*trivy\.db/i.test(run.stderr)) out = { findings: [], coverage: covs('unavailable', 'offline and no usable cached Trivy vulnerability DB') };
        else if (failure) out = { findings: [], coverage: covs(failure.status, failure.reason) };
        else {
          try {
            const parsed = await parseTrivy(await run.readJson(), { root: ctx.root, ...(prep.engine.version ? { engineVersion: prep.engine.version } : {}) });
            const offlineNote = offline ? 'offline: cached vulnerability DB, no updates' : undefined;
            out = {
              findings: await filterToScope(parsed.findings, ctx),
              coverage: active.map((c) => coverage('trivy', c.category, 'ok', { ...(c.category === 'dependency' && offlineNote ? { reason: offlineNote } : {}), network: !offline, durationMs: run.durationMs })),
            };
          } catch (err) {
            out = { findings: [], coverage: covs('failed', (err as Error).message) };
          }
        }
        out.coverage = [...pre, ...out.coverage];
        const status = out.coverage.find((c) => c.status !== 'ok')?.status ?? 'ok';
        notify(opts, { tool: 'trivy', phase: 'end', status, durationMs: run.durationMs });
        return out;
      } finally {
        await run.dispose();
      }
    },
  };
}
