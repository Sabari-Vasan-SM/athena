import { existsSync, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { AthenaConfig } from '../../src/core/config.js';
import { Coverage, Finding, type FindingInput } from '../../src/core/findings/finding.js';
import { packageFingerprint } from '../../src/core/findings/fingerprint.js';
import { DEFAULT_POLICY, Policy, type PolicyInput } from '../../src/core/policy/policy.js';
import { DEPENDENCY_RULE } from '../../src/core/scanners/dependencies.js';
import { mergeAcrossEngines } from '../../src/core/scanners/external/dedupe.js';
import { externalScanners, parseGitleaks, parseOsv, parseSemgrep, parseTrivy, runTool } from '../../src/core/scanners/external/index.js';
import { clearToolVersionCache } from '../../src/core/scanners/external/run-tool.js';
import { secretMask, trivyScanner } from '../../src/core/scanners/external/trivy.js';
import { runScanners, type ScanContext } from '../../src/core/scanners/types.js';
import { cleanupProjects, makeProject, REPO_ROOT } from '../helpers.js';

afterAll(cleanupProjects);

const FIX = path.join(REPO_ROOT, 'tests', 'fixtures', 'external');
const fixture = (rel: string): unknown => JSON.parse(readFileSync(path.join(FIX, rel), 'utf8'));
const ctx = (root: string, over: Partial<ScanContext> = {}): ScanContext => ({ root, config: AthenaConfig.parse({}), mode: 'all', ...over });
const policy = (external: PolicyInput['external'] = {}) => Policy.parse({ external });

const SECRET = 'fixtureSecretValue_9fK2LmQ8xR4w';
const HOOK = 'fixtureHookSecret_Q2w8Er5Ty1Ui';
const PW = 'fixturePw_Lq7Zt3Vb8Nc1';

const PROJECT = {
  'src/config.ts': `// config\nexport const apiKey = "${SECRET}";\n`,
  'src/db.ts': `import { db } from './x';\nexport function find(id: string) {\n  return db.query("SELECT * FROM users WHERE id = " + id);\n}\n`,
  'node_modules/pkg/index.js': `hook = ${HOOK}\n`,
  'Dockerfile': 'FROM node:latest\nCMD ["node", "x.js"]\n',
  'deploy/settings.yaml': `db:\n  password: "${PW}"\n`,
  'package.json': '{"name":"x"}',
  'package-lock.json': '{}',
};

const valid = (fs: FindingInput[]) => fs.map((f) => Finding.parse(f));

describe('semgrep parser', () => {
  it('maps rule id, severity, confidence, CWE, OWASP and location; reads the line from disk', async () => {
    const dir = await makeProject(PROJECT);
    const { findings, errors } = await parseSemgrep(fixture('semgrep/results.json'), { root: dir, engineVersion: '1.95.0' });
    const out = valid(findings);
    expect(errors).toBe(0);
    expect(out).toHaveLength(3);
    const sql = out.find((f) => f.location?.file === 'src/db.ts')!;
    expect(sql).toMatchObject({
      ruleId: 'semgrep/rules.javascript.express.sql_injection',
      category: 'sast',
      severity: 'high',
      confidence: 'high',
      label: 'DETECTED',
      cwe: ['CWE-89'],
      owasp: ['A03:2021 - Injection', 'A01:2017 - Injection'],
      location: { file: 'src/db.ts', startLine: 3, startColumn: 15, endLine: 3, endColumn: 58 },
      engine: { id: 'semgrep', version: '1.95.0' },
    });
    expect(out.find((f) => f.ruleId === 'semgrep/rules.hardcoded-token')).toMatchObject({ severity: 'medium', confidence: 'medium', cwe: ['CWE-798'] });
    expect(out.find((f) => f.ruleId === 'semgrep/rules.debug-log')).toMatchObject({ severity: 'low', cwe: [] });
    // Metavariable values and secret-like tokens never reach a message.
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });

  it('fingerprints do not depend on "requires login" placeholders', async () => {
    const dir = await makeProject(PROJECT);
    const a = (await parseSemgrep(fixture('semgrep/results.json'), { root: dir })).findings;
    const b = (await parseSemgrep(fixture('semgrep/results.json'), { root: dir })).findings;
    expect(a.map((f) => f.fingerprint)).toEqual(b.map((f) => f.fingerprint));
  });

  it('rejects output without results', async () => {
    await expect(parseSemgrep({ errors: [] }, { root: '/x' })).rejects.toThrow(/results/);
  });
});

describe('gitleaks parser', () => {
  it('maps leaks and never copies Secret, Match or Line', async () => {
    const dir = await makeProject(PROJECT);
    const out = valid(await parseGitleaks(fixture('gitleaks/report.json'), { root: dir, engineVersion: '8.21.2' }));
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      ruleId: 'secret/gitleaks-generic-api-key',
      category: 'secret',
      severity: 'high',
      confidence: 'medium',
      label: 'DETECTED',
      cwe: ['CWE-798'],
      location: { file: 'src/config.ts', startLine: 2, startColumn: 14, endColumn: 55 },
      engine: { id: 'gitleaks', version: '8.21.2' },
    });
    expect(out[1]!.ruleId).toBe('secret/gitleaks-slack_webhook-url');
    const json = JSON.stringify(out);
    for (const v of [SECRET, HOOK, 'apiKey = ']) expect(json).not.toContain(v);
  });

  it('keeps the fingerprint when only the secret value changes (masked span)', async () => {
    const a = await makeProject(PROJECT);
    const b = await makeProject({ ...PROJECT, 'src/config.ts': `// config\nexport const apiKey = "${'r'.repeat(SECRET.length)}";\n` });
    const fa = await parseGitleaks(fixture('gitleaks/report.json'), { root: a });
    const fb = await parseGitleaks(fixture('gitleaks/report.json'), { root: b });
    expect(fa[0]!.fingerprint).toBe(fb[0]!.fingerprint);
  });

  it('rejects a non-array report', async () => {
    await expect(parseGitleaks({}, { root: '/x' })).rejects.toThrow(/array/);
  });
});

describe('trivy parser', () => {
  it('maps vulnerabilities, misconfigurations and secrets', async () => {
    const dir = await makeProject(PROJECT);
    const { findings } = await parseTrivy(fixture('trivy/fs.json'), { root: dir, engineVersion: '0.56.2' });
    const out = valid(findings);
    const minimist = out.find((f) => f.package?.name === 'minimist')!;
    expect(minimist).toMatchObject({
      ruleId: DEPENDENCY_RULE,
      category: 'dependency',
      severity: 'critical',
      label: 'FACT',
      cwe: ['CWE-1321'],
      package: { ecosystem: 'npm', name: 'minimist', version: '1.2.5', manifest: 'package-lock.json', advisoryIds: ['GHSA-xvch-5gv4-984h', 'CVE-2021-44906'], fixedIn: '1.2.6, 0.2.4' },
    });
    // GHSA preferred → same fingerprint npm audit gives the same problem.
    expect(minimist.fingerprint).toBe(packageFingerprint({ ruleId: DEPENDENCY_RULE, ecosystem: 'npm', name: 'minimist', manifest: 'package-lock.json', advisoryId: 'GHSA-xvch-5gv4-984h' }));
    expect(out.find((f) => f.package?.name === 'left-pad')).toMatchObject({ severity: 'unrated', package: { advisoryIds: ['CVE-2024-99999'] } });
    expect(out.find((f) => f.package?.name === 'requests')).toMatchObject({ severity: 'medium', package: { ecosystem: 'python', manifest: 'requirements.txt' } });

    const iac = out.filter((f) => f.category === 'iac');
    expect(iac.map((f) => f.ruleId).sort()).toEqual(['iac/trivy-ds001', 'iac/trivy-ds002']); // PASS ignored
    expect(iac.find((f) => f.ruleId === 'iac/trivy-ds001')).toMatchObject({ severity: 'medium', label: 'DETECTED', location: { file: 'Dockerfile', startLine: 1, endLine: 1 } });
    expect(iac.find((f) => f.ruleId === 'iac/trivy-ds002')).toMatchObject({ severity: 'high', location: { file: 'Dockerfile' } });

    const secret = out.find((f) => f.category === 'secret')!;
    expect(secret).toMatchObject({ ruleId: 'secret/trivy-generic-password', severity: 'critical', cwe: ['CWE-798'], location: { file: 'deploy/settings.yaml', startLine: 2 } });
    const json = JSON.stringify(out);
    for (const v of [PW, 'password: "']) expect(json).not.toContain(v);
  });

  it('masks the redacted span of a Trivy secret match', () => {
    const line = `  password: "${PW}"`;
    expect(secretMask(line, `  password: "${'*'.repeat(PW.length)}"`)).toEqual([13, 13 + PW.length]);
    expect(secretMask(line, 'password: "***"')).toBeUndefined(); // does not line up
    expect(secretMask(line, undefined)).toBeUndefined();
  });

  it('accepts an empty report and rejects junk', async () => {
    expect((await parseTrivy({ SchemaVersion: 2, ArtifactName: '.' }, { root: '/x' })).findings).toEqual([]);
    await expect(parseTrivy({ hello: 1 }, { root: '/x' })).rejects.toThrow();
  });
});

describe('osv-scanner parser', () => {
  it('maps groups, prefers GHSA ids and rates severity', () => {
    const out = valid(parseOsv(fixture('osv/results.json'), { root: '/proj', engineVersion: '2.0.1' }));
    expect(out).toHaveLength(3);
    const minimist = out.find((f) => f.package?.name === 'minimist')!;
    expect(minimist).toMatchObject({ severity: 'critical', label: 'FACT', cwe: ['CWE-1321'], package: { ecosystem: 'npm', manifest: 'package-lock.json', fixedIn: '1.2.6' }, engine: { id: 'osv-scanner', version: '2.0.1' } });
    expect(minimist.package!.advisoryIds[0]).toBe('GHSA-xvch-5gv4-984h');
    expect(minimist.fingerprint).toBe(packageFingerprint({ ruleId: DEPENDENCY_RULE, ecosystem: 'npm', name: 'minimist', manifest: 'package-lock.json', advisoryId: 'GHSA-xvch-5gv4-984h' }));
    const jinja = out.find((f) => f.package?.name === 'Jinja2')!;
    expect(jinja).toMatchObject({ severity: 'medium', cwe: ['CWE-79'], package: { ecosystem: 'python', fixedIn: '3.1.3' } });
    expect(jinja.package!.advisoryIds).toEqual(expect.arrayContaining(['GHSA-h5c8-rqwp-cp95', 'PYSEC-2024-0001', 'CVE-2024-22195']));
    expect(jinja.package!.advisoryIds[0]).toBe('GHSA-h5c8-rqwp-cp95');
    expect(out.find((f) => f.package?.name === 'oldlib')).toMatchObject({ severity: 'unrated', package: { advisoryIds: ['PYSEC-2020-0042'] } });
  });

  it('falls back to the group max_severity score', () => {
    const json = { results: [{ source: { path: 'go.mod' }, packages: [{ package: { name: 'x', ecosystem: 'Go' }, vulnerabilities: [{ id: 'GO-2024-1' }], groups: [{ ids: ['GO-2024-1'], max_severity: '7.5' }] }] }] };
    expect(parseOsv(json, { root: '/p' })[0]).toMatchObject({ severity: 'high', package: { ecosystem: 'go', manifest: 'go.mod' } });
  });
});

describe('runTool', () => {
  const saved = process.env.GITHUB_TOKEN;
  afterEach(() => {
    if (saved === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = saved;
  });

  it('does not forward tokens, streams stdout to a temp file and removes it', async () => {
    process.env.GITHUB_TOKEN = 'ghp_should_not_leak';
    process.env.NPM_TOKEN = 'npm_should_not_leak';
    process.env.AWS_SECRET_ACCESS_KEY = 'aws_should_not_leak';
    try {
      const run = await runTool({ cmd: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'], cwd: os.tmpdir(), timeoutMs: 20_000 });
      const env = (await run.readJson()) as Record<string, string>;
      expect(run.code).toBe(0);
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.NPM_TOKEN).toBeUndefined();
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.PATH ?? env.Path).toBeTruthy();
      expect(existsSync(run.outputFile)).toBe(true);
      await run.dispose();
      expect(existsSync(run.outputFile)).toBe(false);
    } finally {
      delete process.env.NPM_TOKEN;
      delete process.env.AWS_SECRET_ACCESS_KEY;
    }
  });

  it('times out, caps output and reports unparsable JSON', async () => {
    const slow = await runTool({ cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 20000)'], cwd: os.tmpdir(), timeoutMs: 300 });
    expect(slow.timedOut).toBe(true);
    expect(slow.durationMs).toBeLessThan(10_000);
    await slow.dispose();

    const big = await runTool({ cmd: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(200000))'], cwd: os.tmpdir(), timeoutMs: 20_000, maxOutputBytes: 1000 });
    expect(big.outputTooLarge).toBe(true);
    await big.dispose();

    const junk = await runTool({ cmd: process.execPath, args: ['-e', 'process.stdout.write("not json"); process.stderr.write("x".repeat(100000))'], cwd: os.tmpdir(), timeoutMs: 20_000 });
    await expect(junk.readJson()).rejects.toThrow(/JSON/);
    expect(junk.stderr.length).toBeLessThanOrEqual(64 * 1024);
    await junk.dispose();
  });

  it('stops on abort', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const run = await runTool({ cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 20000)'], cwd: os.tmpdir(), timeoutMs: 20_000, signal: ac.signal });
    expect(run.aborted).toBe(true);
    await run.dispose();
  });
});

// Fake tools: POSIX shell scripts on a PATH that contains only them and the system dirs.
describe.skipIf(process.platform === 'win32')('adapters with fake tools', () => {
  const originalPath = process.env.PATH;
  const originalCache = process.env.TRIVY_CACHE_DIR;
  afterEach(() => {
    process.env.PATH = originalPath;
    if (originalCache === undefined) delete process.env.TRIVY_CACHE_DIR;
    else process.env.TRIVY_CACHE_DIR = originalCache;
    clearToolVersionCache();
  });

  const binDir = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-fakebin-'));
    process.env.PATH = `${dir}${path.delimiter}/bin${path.delimiter}/usr/bin`;
    return dir;
  };
  /** A fake tool: prints `version` for --version/version, records its args, copies `fixture` to the output path (or stdout), exits `code`. */
  const fake = async (bin: string, name: string, o: { version?: string; fixture?: string; code?: number; body?: string }) => {
    const argsFile = path.join(bin, `${name}.args`);
    const script = `#!/bin/sh
if [ "$1" = "--version" ] || [ "$1" = "version" ]; then echo "${name} version ${o.version ?? '1.0.0'}"; exit 0; fi
printf '%s\\n' "$@" > '${argsFile}'
out=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--report-path" ] || [ "$prev" = "--output" ]; then out="$a"; fi
  prev="$a"
done
${o.body ?? ''}
${o.fixture ? `if [ -n "$out" ]; then cat '${o.fixture}' > "$out"; else cat '${o.fixture}'; fi` : ''}
exit ${o.code ?? 0}
`;
    await fs.rm(argsFile, { force: true });
    await fs.writeFile(path.join(bin, name), script, { mode: 0o755 });
    return { args: async () => (await fs.readFile(argsFile, 'utf8')).trim().split('\n') };
  };
  const scan = async (dir: string, opts: { policy?: Policy; timeoutMs?: number; over?: Partial<ScanContext> } = {}) =>
    runScanners(externalScanners({ policy: opts.policy ?? DEFAULT_POLICY, timeoutMs: opts.timeoutMs ?? 20_000 }), ctx(dir, opts.over));
  const cov = (r: { coverage: Coverage[] }, engine: string, category?: string) => r.coverage.filter((c) => c.engine === engine && (!category || c.category === category));

  it('reports every engine as unavailable when nothing is installed', async () => {
    await binDir();
    const dir = await makeProject(PROJECT);
    const r = await scan(dir);
    expect(r.findings).toEqual([]);
    expect(r.coverage.map((c) => `${c.engine}:${c.category}:${c.status}`).sort()).toEqual([
      'gitleaks:secret:unavailable',
      'osv-scanner:dependency:unavailable',
      'semgrep:sast:unavailable',
      'trivy:dependency:unavailable',
      'trivy:iac:unavailable',
      'trivy:secret:unavailable',
    ]);
    expect(r.coverage.every((c) => c.reason === 'not installed')).toBe(true);
  });

  it('skips engines that are off in policy, and semgrep without a local config', async () => {
    const bin = await binDir();
    await fake(bin, 'semgrep', { fixture: path.join(FIX, 'semgrep/results.json') });
    await fake(bin, 'gitleaks', { fixture: path.join(FIX, 'gitleaks/report.json'), code: 1 });
    const dir = await makeProject(PROJECT);
    const r = await scan(dir, { policy: policy({ gitleaks: 'off', trivy: 'off', 'osv-scanner': 'off' }) });
    expect(cov(r, 'semgrep')[0]).toMatchObject({ status: 'skipped', reason: 'no local Semgrep config' });
    expect(cov(r, 'gitleaks')[0]).toMatchObject({ status: 'skipped', reason: 'off in policy' });
    expect(cov(r, 'trivy').map((c) => c.status)).toEqual(['skipped', 'skipped', 'skipped']);
    expect(r.findings).toEqual([]);
  });

  it('runs semgrep with local configs only, and gitleaks with --redact; filters out-of-scope files', async () => {
    const bin = await binDir();
    const semgrep = await fake(bin, 'semgrep', { version: '1.95.0', fixture: path.join(FIX, 'semgrep/results.json') });
    const gitleaks = await fake(bin, 'gitleaks', { version: '8.21.2', fixture: path.join(FIX, 'gitleaks/report.json'), code: 1 });
    const dir = await makeProject({ ...PROJECT, '.semgrep.yml': 'rules: []\n' });
    const r = await scan(dir, { policy: policy({ trivy: 'off', 'osv-scanner': 'off' }) });
    const sargs = await semgrep.args();
    expect(sargs).toEqual(['scan', '--json', '--quiet', '--metrics=off', '--disable-version-check', '--config', './.semgrep.yml', '.']);
    expect(sargs.join(' ')).not.toMatch(/auto|p\//);
    expect(cov(r, 'semgrep')[0]).toMatchObject({ status: 'ok', network: false });
    const gargs = await gitleaks.args();
    expect(gargs[0]).toBe('dir');
    expect(gargs).toContain('--redact');
    expect(cov(r, 'gitleaks')[0]).toMatchObject({ status: 'ok' });
    const gl = r.findings.filter((f) => f.engine.id === 'gitleaks');
    expect(gl.map((f) => f.location?.file)).toEqual(['src/config.ts']); // node_modules leak dropped
    expect(r.findings.filter((f) => f.engine.id === 'semgrep').map((f) => f.location?.file).sort()).toEqual(['src/config.ts', 'src/db.ts']); // src/missing.ts is not a project file
    const json = JSON.stringify(r);
    for (const v of [SECRET, HOOK]) expect(json).not.toContain(v);
  });

  it('uses the legacy gitleaks command before 8.19', async () => {
    const bin = await binDir();
    const gitleaks = await fake(bin, 'gitleaks', { version: '8.18.4', fixture: path.join(FIX, 'gitleaks/report.json'), code: 1 });
    const dir = await makeProject(PROJECT);
    await scan(dir, { policy: policy({ semgrep: 'off', trivy: 'off', 'osv-scanner': 'off' }) });
    expect((await gitleaks.args()).slice(0, 4)).toEqual(['detect', '--no-git', '--source', '.']);
  });

  it('reports failed for unexpected exit codes or unparsable output, never ok', async () => {
    const bin = await binDir();
    await fake(bin, 'semgrep', { body: 'echo "not json"', code: 0 });
    await fake(bin, 'gitleaks', { body: 'echo "fatal: boom" >&2', code: 1 }); // exit 1 but no report
    await fake(bin, 'osv-scanner', { version: '2.0.0', body: 'echo "boom" >&2', code: 127 });
    const dir = await makeProject({ ...PROJECT, '.semgrep.yaml': 'rules: []\n' });
    const r = await scan(dir, { policy: policy({ trivy: 'off' }) });
    expect(cov(r, 'semgrep')[0]).toMatchObject({ status: 'failed', reason: 'output is not valid JSON' });
    expect(cov(r, 'gitleaks')[0]!.status).toBe('failed');
    expect(cov(r, 'osv-scanner')[0]).toMatchObject({ status: 'failed' });
    expect(cov(r, 'osv-scanner')[0]!.reason).toMatch(/exited with code 127: boom/);
    expect(r.findings).toEqual([]);
  });

  it('reports timeout', async () => {
    const bin = await binDir();
    await fake(bin, 'osv-scanner', { version: '2.0.0', body: 'sleep 20' });
    const dir = await makeProject(PROJECT);
    const t = Date.now();
    const r = await scan(dir, { policy: policy({ semgrep: 'off', gitleaks: 'off', trivy: 'off' }), timeoutMs: 500 });
    expect(cov(r, 'osv-scanner')[0]).toMatchObject({ status: 'timeout' });
    expect(Date.now() - t).toBeLessThan(10_000);
  });

  it('trivy: one coverage record per category; offline flags with a cached DB', async () => {
    const bin = await binDir();
    const trivy = await fake(bin, 'trivy', { version: '0.56.2', fixture: path.join(FIX, 'trivy/fs.json') });
    const dir = await makeProject(PROJECT);
    const online = await scan(dir, { policy: policy({ semgrep: 'off', gitleaks: 'off', 'osv-scanner': 'off' }) });
    expect(cov(online, 'trivy').map((c) => [c.category, c.status, c.network])).toEqual([
      ['dependency', 'ok', true],
      ['iac', 'ok', true],
      ['secret', 'ok', true],
    ]);
    const onlineArgs = await trivy.args();
    expect(onlineArgs.slice(0, 3)).toEqual(['fs', '--scanners', 'vuln,misconfig,secret']);
    expect(onlineArgs).not.toContain('--offline-scan');
    expect(online.findings.some((f) => f.ruleId === 'iac/trivy-ds001')).toBe(true);
    expect(JSON.stringify(online)).not.toContain(PW);

    const cache = await fs.mkdtemp(path.join(os.tmpdir(), 'athena-trivy-cache-'));
    await fs.mkdir(path.join(cache, 'db'));
    await fs.writeFile(path.join(cache, 'db', 'trivy.db'), 'x');
    process.env.TRIVY_CACHE_DIR = cache;
    const offline = await scan(dir, { policy: policy({ semgrep: 'off', gitleaks: 'off', 'osv-scanner': 'off' }), over: { offline: true } });
    const offArgs = await trivy.args();
    for (const flag of ['--offline-scan', '--skip-db-update', '--skip-java-db-update']) expect(offArgs).toContain(flag);
    expect(cov(offline, 'trivy').map((c) => [c.category, c.status, c.network])).toEqual([
      ['dependency', 'ok', false],
      ['iac', 'ok', false],
      ['secret', 'ok', false],
    ]);
  });

  it('trivy: network deny without a cached DB → dependency unavailable, other scanners still run', async () => {
    const bin = await binDir();
    const trivy = await fake(bin, 'trivy', { version: '0.56.2', fixture: path.join(FIX, 'trivy/fs.json') });
    const dir = await makeProject(PROJECT);
    const out = await runScanners([trivyScanner({ policy: policy({ network: 'deny' }), hasCachedDb: async () => false })], ctx(dir));
    expect(cov(out, 'trivy').map((c) => [c.category, c.status])).toEqual([
      ['dependency', 'unavailable'],
      ['iac', 'ok'],
      ['secret', 'ok'],
    ]);
    const args = await trivy.args();
    expect(args.slice(0, 3)).toEqual(['fs', '--scanners', 'misconfig,secret']);
    expect(args).toContain('--offline-scan');
  });

  it('osv-scanner: v2 command, --offline when offline, skipped when the version has no offline mode', async () => {
    const bin = await binDir();
    const osv = await fake(bin, 'osv-scanner', { version: '2.0.1', fixture: path.join(FIX, 'osv/results.json'), code: 1 });
    const dir = await makeProject(PROJECT);
    const only = policy({ semgrep: 'off', gitleaks: 'off', trivy: 'off' });
    const r = await scan(dir, { policy: only });
    expect(await osv.args()).toEqual(['scan', 'source', '--format', 'json', '-r', '.']);
    expect(cov(r, 'osv-scanner')[0]).toMatchObject({ status: 'ok', network: true });
    expect(r.findings.filter((f) => f.engine.id === 'osv-scanner')).toHaveLength(3);

    const off = await scan(dir, { policy: only, over: { offline: true } });
    expect(await osv.args()).toContain('--offline');
    expect(cov(off, 'osv-scanner')[0]).toMatchObject({ status: 'ok', network: false });

    clearToolVersionCache();
    const old = await fake(bin, 'osv-scanner', { version: '1.4.0', fixture: path.join(FIX, 'osv/results.json') });
    const skipped = await scan(dir, { policy: policy({ semgrep: 'off', gitleaks: 'off', trivy: 'off', network: 'deny' }) });
    expect(cov(skipped, 'osv-scanner')[0]).toMatchObject({ status: 'skipped' });
    await expect(old.args()).rejects.toThrow(); // never ran a scan

    const online = await scan(dir, { policy: only });
    expect(await old.args()).toEqual(['--format', 'json', '-r', '.']); // v1 command line
    expect(cov(online, 'osv-scanner')[0]!.status).toBe('ok');
  });
});

describe('mergeAcrossEngines', () => {
  const base = (over: Partial<FindingInput> & Pick<FindingInput, 'fingerprint' | 'engine'>): Finding =>
    Finding.parse({ ruleId: 'x/y', category: 'sast', severity: 'medium', confidence: 'medium', label: 'DETECTED', title: 't', message: 'm', ...over });
  const fp = (n: number) => n.toString(16).padStart(32, '0');

  it('merges code findings from different engines within ±2 lines sharing a CWE; built-in stays primary', () => {
    const athena = base({ fingerprint: fp(1), engine: { id: 'athena-secrets' }, category: 'secret', ruleId: 'secret/stripe-key', severity: 'high', confidence: 'high', cwe: ['CWE-798'], location: { file: 'a.ts', startLine: 10 } });
    const gitleaks = base({ fingerprint: fp(2), engine: { id: 'gitleaks' }, category: 'secret', ruleId: 'secret/gitleaks-stripe', severity: 'critical', confidence: 'medium', cwe: ['CWE-798'], location: { file: 'a.ts', startLine: 11 } });
    const trivy = base({ fingerprint: fp(3), engine: { id: 'trivy' }, category: 'secret', ruleId: 'secret/trivy-stripe', cwe: ['CWE-798'], location: { file: 'a.ts', startLine: 12 } });
    const far = base({ fingerprint: fp(4), engine: { id: 'gitleaks' }, category: 'secret', ruleId: 'secret/gitleaks-x', cwe: ['CWE-798'], location: { file: 'a.ts', startLine: 13 } }); // 3 lines away
    const otherCwe = base({ fingerprint: fp(5), engine: { id: 'semgrep' }, ruleId: 'semgrep/x', cwe: ['CWE-89'], location: { file: 'a.ts', startLine: 10 } });
    const otherFile = base({ fingerprint: fp(6), engine: { id: 'semgrep' }, ruleId: 'semgrep/y', cwe: ['CWE-798'], location: { file: 'b.ts', startLine: 10 } });
    const out = mergeAcrossEngines([trivy, far, gitleaks, otherCwe, otherFile, athena]);
    const primary = out.find((f) => f.fingerprint === fp(1))!;
    expect(primary).toMatchObject({ engine: { id: 'athena-secrets' }, severity: 'critical', confidence: 'high', alsoReportedBy: ['gitleaks', 'trivy'] });
    expect(out.map((f) => f.fingerprint).sort()).toEqual([fp(1), fp(4), fp(5), fp(6)]);
    // Deterministic regardless of input order.
    expect(mergeAcrossEngines([athena, otherFile, otherCwe, gitleaks, far, trivy])).toEqual(out);
  });

  it('does not merge two findings from the same engine', () => {
    const a = base({ fingerprint: fp(1), engine: { id: 'semgrep' }, cwe: ['CWE-89'], location: { file: 'a.ts', startLine: 1 } });
    const b = base({ fingerprint: fp(2), engine: { id: 'semgrep' }, ruleId: 'x/z', cwe: ['CWE-89'], location: { file: 'a.ts', startLine: 2 } });
    expect(mergeAcrossEngines([a, b])).toHaveLength(2);
  });

  it('merges package findings by ecosystem + name + shared advisory id or alias', () => {
    const pkg = (n: number, engine: string, ids: string[], over: Partial<FindingInput> = {}) =>
      base({ fingerprint: fp(n), engine: { id: engine }, category: 'dependency', ruleId: DEPENDENCY_RULE, label: 'FACT', package: { ecosystem: 'npm', name: 'minimist', manifest: 'package-lock.json', advisoryIds: ids }, ...over });
    const npm = pkg(1, 'npm-audit', ['GHSA-xvch-5gv4-984h', '1179'], { severity: 'high' });
    const trivy = pkg(2, 'trivy', ['CVE-2021-44906', 'GHSA-XVCH-5GV4-984H'], { severity: 'critical' });
    const osv = pkg(3, 'osv-scanner', ['CVE-2021-44906']);
    const otherAdvisory = pkg(4, 'osv-scanner', ['GHSA-aaaa-bbbb-cccc']);
    const otherManifest = pkg(5, 'trivy', ['GHSA-xvch-5gv4-984h'], { package: { ecosystem: 'npm', name: 'minimist', manifest: 'web/package-lock.json', advisoryIds: ['GHSA-xvch-5gv4-984h'] } });
    const out = mergeAcrossEngines([osv, trivy, npm, otherAdvisory, otherManifest]);
    const primary = out.find((f) => f.fingerprint === fp(1))!;
    expect(primary.engine.id).toBe('npm-audit');
    expect(primary.severity).toBe('critical');
    // osv shares only the CVE alias, which the primary learned from trivy.
    expect(primary.alsoReportedBy).toEqual(['osv-scanner', 'trivy']);
    expect(primary.package!.advisoryIds).toEqual(expect.arrayContaining(['GHSA-xvch-5gv4-984h', 'CVE-2021-44906']));
    expect(out.map((f) => f.fingerprint).sort()).toEqual([fp(1), fp(4), fp(5)]);
    expect(mergeAcrossEngines([otherManifest, npm, otherAdvisory, trivy, osv])).toEqual(out);
  });

  it('keeps exact-fingerprint merging', () => {
    const a = base({ fingerprint: fp(9), engine: { id: 'npm-audit' }, category: 'dependency' });
    const b = base({ fingerprint: fp(9), engine: { id: 'trivy' }, category: 'dependency', severity: 'high' });
    expect(mergeAcrossEngines([a, b])).toEqual([expect.objectContaining({ fingerprint: fp(9), alsoReportedBy: ['trivy'], severity: 'high' })]);
  });
});
