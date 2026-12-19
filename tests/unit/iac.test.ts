import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AthenaConfig } from '../../src/core/config.js';
import { Coverage, Finding } from '../../src/core/findings/finding.js';
import { parseDockerfile } from '../../src/core/iac/dockerfile.js';
import { analyzeIacFile, classifyIacPath } from '../../src/core/iac/engine.js';
import { parseHcl, tokenize } from '../../src/core/iac/hcl-lite.js';
import { IAC_KINDS, type IacKind } from '../../src/core/iac/types.js';
import { parseYamlDocs } from '../../src/core/iac/yaml-tree.js';
import { IAC_RULES, iacRuleCount, iacScanner, scanIac } from '../../src/core/scanners/iac.js';
import type { ScanContext } from '../../src/core/scanners/types.js';
import { cleanupProjects, makeProject, REPO_ROOT } from '../helpers.js';
import { check } from 'recheck';
import { DOWNLOADER, pipeToShellAt, SHELL_TARGET, SUBST_TO_SHELL } from '../../src/core/iac/docker.js';
import { PR_HEAD, UNTRUSTED } from '../../src/core/iac/github-actions.js';
import { NOT_A_SECRET_SUFFIX, SECRET_WORD } from '../../src/core/iac/types.js';

// Use recheck's pure-JS backend on every OS (its Java fallback fails on Windows CI).
process.env.RECHECK_BACKEND ??= 'pure';

afterAll(cleanupProjects);

/**
 * Every IaC rule has fixtures in tests/iac/<rule id with "/" → "__">/:
 *   bad.<ext>  — must produce at least one finding for the rule
 *   good.<ext> — must produce none for the rule
 * Extra files bad-*.<ext> / good-*.<ext> are checked the same way.
 *
 * Extensions: .Dockerfile (Dockerfile), .yaml (Kubernetes), .tf (Terraform), .yml (GitHub
 * Actions and Compose). Each fixture is analyzed under a virtual path that makes Athena
 * classify it as the rule's kind (see VIRTUAL_PATH): workflows as .github/workflows/<name>,
 * Compose files as compose.<name>.
 *
 * `ruleid` markers: a comment line containing `ruleid` (e.g. `# ruleid: iac/docker/root-user`)
 * marks the next non-comment line; any other line containing `ruleid` (a trailing comment)
 * marks itself. Every marked line must be reported, and in a bad file with markers every
 * finding of the rule must be on a marked line (precision).
 *
 * Literal secret values in fixtures contain "fixturesecret"; no finding may contain it.
 */
const FIXTURES = path.join(REPO_ROOT, 'tests', 'iac');
const dirOf = (id: string) => path.join(FIXTURES, id.replaceAll('/', '__'));

const VIRTUAL_PATH: Record<IacKind, (name: string) => string> = {
  dockerfile: (n) => `docker/${n}`,
  kubernetes: (n) => `deploy/${n}`,
  terraform: (n) => `infra/${n}`,
  'github-actions': (n) => `.github/workflows/${n}`,
  compose: (n) => `compose.${n}`,
};

function markedLines(text: string): number[] {
  const out: number[] = [];
  let pending = false;
  text.split('\n').forEach((l, i) => {
    const t = l.trim();
    const comment = t.startsWith('#') || t.startsWith('//');
    if (comment && /\bruleid\b/.test(t)) {
      pending = true;
      return;
    }
    if (!t || comment) return;
    if (pending || /\bruleid\b/.test(l)) out.push(i + 1);
    pending = false;
  });
  return out;
}

async function fixtures(id: string): Promise<{ bad: string[]; good: string[]; dir: string }> {
  const dir = dirOf(id);
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return { dir, bad: names.filter((n) => /^bad[-.]/.test(n)), good: names.filter((n) => /^good[-.]/.test(n)) };
}

describe('IaC rule catalog', () => {
  it('has unique, well-formed ids and complete metadata', () => {
    const ids = IAC_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(iacRuleCount()).toBe(IAC_RULES.length);
    for (const r of IAC_RULES) {
      expect(r.id, r.id).toMatch(/^iac\/(docker|k8s|terraform|gha|compose)\/[a-z0-9-]+$/);
      expect(IAC_KINDS, r.id).toContain(r.kind);
      expect(r.title.length, r.id).toBeGreaterThan(5);
      expect(r.description.length, r.id).toBeGreaterThan(20);
      expect(r.help.length, r.id).toBeGreaterThan(20);
      expect(r.cwe.length, r.id).toBeGreaterThan(0);
      for (const c of r.cwe) expect(c, r.id).toMatch(/^CWE-\d+$/);
      for (const o of r.owasp) expect(o, r.id).toMatch(/^A\d\d:2021$/);
      expect(['high', 'medium'], r.id).toContain(r.confidence);
    }
  });

  it.each(IAC_RULES.map((r) => [r.id, r] as const))('%s: bad fixtures match, good fixtures do not', async (id, rule) => {
    const { dir, bad, good } = await fixtures(id);
    expect(bad.length, `missing ${path.relative(REPO_ROOT, dir)}/bad.*`).toBeGreaterThan(0);
    expect(good.length, `missing ${path.relative(REPO_ROOT, dir)}/good.*`).toBeGreaterThan(0);
    for (const n of bad) {
      const text = await fs.readFile(path.join(dir, n), 'utf8');
      const r = analyzeIacFile(VIRTUAL_PATH[rule.kind](n), text);
      expect(r.kind, `${n} not classified as ${rule.kind}`).toBe(rule.kind);
      expect(r.skipped, n).toBeUndefined();
      const hits = r.matches.filter((m) => m.ruleId === id);
      expect(hits.length, `${id}: no finding in ${n}`).toBeGreaterThan(0);
      const marked = markedLines(text);
      for (const line of marked) expect(hits.some((h) => h.line === line), `${id}: line ${line} of ${n} not reported (got ${hits.map((h) => h.line)})`).toBe(true);
      if (marked.length) for (const h of hits) expect(marked, `${id}: unexpected finding at ${n}:${h.line}`).toContain(h.line);
    }
    for (const n of good) {
      const text = await fs.readFile(path.join(dir, n), 'utf8');
      const r = analyzeIacFile(VIRTUAL_PATH[rule.kind](n), text);
      expect(r.kind, `${n} not classified as ${rule.kind}`).toBe(rule.kind);
      expect(r.matches.filter((m) => m.ruleId === id), `${id}: false positive in ${n}`).toEqual([]);
    }
  });
});

const ctx = (root: string, over: Partial<ScanContext> = {}): ScanContext => ({ root, config: AthenaConfig.parse({}), mode: 'all', ...over });

describe('IaC scanner', () => {
  it('reports findings for every bad fixture without leaking literal secret values', async () => {
    // One project with every bad fixture; workflows must sit directly in .github/workflows.
    const project: Record<string, string> = {};
    for (const rule of IAC_RULES) {
      const { dir, bad } = await fixtures(rule.id);
      const slug = rule.id.replaceAll('/', '_');
      for (const n of bad) {
        const rel = rule.kind === 'github-actions' ? `.github/workflows/${slug}-${n}` : `${slug}/${VIRTUAL_PATH[rule.kind](n)}`;
        project[rel] = await fs.readFile(path.join(dir, n), 'utf8');
      }
    }
    const dir = await makeProject(project);
    const out = await scanIac(ctx(dir));
    const findings = out.findings.map((f) => Finding.parse(f));
    for (const rule of IAC_RULES) expect(findings.some((f) => f.ruleId === rule.id), rule.id).toBe(true);
    for (const f of findings) {
      expect(f).toMatchObject({ category: 'iac', label: 'DETECTED', engine: { id: 'athena-iac' } });
      expect(f.help?.text.length).toBeGreaterThan(10);
      expect(f.location?.startLine).toBeGreaterThan(0);
    }
    expect(new Set(findings.map((f) => f.fingerprint)).size).toBe(findings.length);
    expect(JSON.stringify(out).toLowerCase()).not.toContain('fixturesecret');
    const cov = Coverage.parse(out.coverage[0]);
    expect(cov).toMatchObject({ engine: 'athena-iac', category: 'iac', status: 'ok', network: false });
    expect(cov.languages).toEqual([...IAC_KINDS].sort());
    expect(cov.filesScanned).toBe(Object.keys(project).length);
  });

  it('masks literal values in fingerprints: rotating a secret keeps the fingerprint', async () => {
    const a = await makeProject({ Dockerfile: 'FROM node:22\nENV DB_PASSWORD=fixturesecret-one\nUSER node\n' });
    const b = await makeProject({ Dockerfile: 'FROM node:22\nENV DB_PASSWORD=fixturesecret-two-longer\nUSER node\n' });
    const fp = async (d: string) => (await scanIac(ctx(d))).findings.find((f) => f.ruleId === 'iac/docker/secret-in-env')!.fingerprint;
    expect(await fp(a)).toBe(await fp(b));
  });

  it('reports "no IaC files found" as ok coverage, respects ctx.files, and counts templates and UNKNOWN values', async () => {
    const empty = await makeProject({ 'src/a.ts': 'export {}\n', 'config.yml': 'a: 1\n' });
    const none = await scanIac(ctx(empty));
    expect(none.findings).toEqual([]);
    expect(none.coverage[0]).toMatchObject({ status: 'ok', filesScanned: 0, reason: 'no IaC files found' });

    const dir = await makeProject({
      'Dockerfile': 'FROM ubuntu\n',
      'chart/templates/deploy.yaml': 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n',
      'chart/templates/svc.yaml': 'apiVersion: v1\nkind: Service\nmetadata:\n  name: {{ include "x" . }}\n',
      'infra/main.tf': 'module "vpc" {\n  source = "./vpc"\n}\nresource "aws_db_instance" "db" {\n  storage_encrypted = var.enc\n}\nresource "aws_s3_bucket" "b" {\n  acl = local.acl\n}\n',
      'broken.yaml': 'apiVersion: v1\nkind: Pod\nspec: [\n',
    });
    const out = await scanIac(ctx(dir));
    const cov = out.coverage[0]!;
    expect(cov.filesScanned).toBe(2);
    expect(cov.filesSkipped?.unsupported).toBe(3);
    expect(cov.languages).toEqual(['dockerfile', 'terraform']);
    expect(cov.reason).toContain('2 Terraform values come from variables, expressions or modules and were not evaluated');
    expect(cov.reason).toContain('1 Terraform module call not evaluated');
    expect(cov.reason).toContain('2 Helm/Go templates not evaluated');
    expect(cov.reason).toContain('1 IaC file could not be parsed: broken.yaml');

    const scoped = await scanIac(ctx(dir, { files: ['infra/main.tf'] }));
    expect(scoped.coverage[0]?.filesScanned).toBe(1);
    expect(scoped.findings).toEqual([]);
    expect(iacScanner).toMatchObject({ id: 'athena-iac', category: 'iac' });
  });

  it('rates official unpinned actions low and third-party ones medium', () => {
    const r = analyzeIacFile('.github/workflows/ci.yml', 'on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n      - uses: actions/setup-node@v4\n      - uses: org/act@v1\n');
    expect(r.matches.map((m) => [m.line, m.severity ?? 'medium'])).toEqual([
      [6, 'low'],
      [7, 'medium'],
    ]);
  });
});

describe('IaC patterns', () => {
  it.each(Object.entries({ DOWNLOADER, SHELL_TARGET, SUBST_TO_SHELL, UNTRUSTED, PR_HEAD, SECRET_WORD, NOT_A_SECRET_SUFFIX }))('%s is linear (recheck)', async (name, re) => {
    const diag = await check(re.source, re.flags.replace('g', ''), { timeout: 10_000 });
    expect(diag.status, `${name}: ${JSON.stringify(diag)}`).not.toBe('vulnerable');
  });
});

describe('IaC parsers', () => {
  it('curl | sh detection: pipes, fallbacks and large input', () => {
    expect(pipeToShellAt('curl -s x | bash')).toBe(0);
    expect(pipeToShellAt('apt-get update; wget -qO- x | tee /tmp/i | sudo -E sh -')).toBe(16);
    expect(pipeToShellAt('curl x || sh fallback.sh')).toBe(-1);
    expect(pipeToShellAt('curl x && sh local.sh')).toBe(-1);
    expect(pipeToShellAt('curl x | shasum -c')).toBe(-1);
    const t = Date.now();
    expect(pipeToShellAt('curl '.repeat(100_000) + '| jq')).toBe(-1);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('classifies paths', () => {
    expect(classifyIacPath('Dockerfile')).toBe('dockerfile');
    expect(classifyIacPath('services/api/Dockerfile.prod')).toBe('dockerfile');
    expect(classifyIacPath('api.dockerfile')).toBe('dockerfile');
    expect(classifyIacPath('Dockerfile.md')).toBeNull();
    expect(classifyIacPath('main.tf')).toBe('terraform');
    expect(classifyIacPath('.github/workflows/ci.yml')).toBe('github-actions');
    expect(classifyIacPath('docker-compose.prod.yaml')).toBe('compose');
    expect(classifyIacPath('k8s/app.yaml')).toBe('yaml');
    expect(classifyIacPath('.gitlab/ci.yml')).toBeNull();
    expect(classifyIacPath('src/app.ts')).toBeNull();
  });

  it('YAML: keeps line numbers across documents', () => {
    const y = parseYamlDocs('a: 1\n---\n# c\nb:\n  c: true\n---\nd: [x]\n')!;
    expect(y.docs).toHaveLength(3);
    const c = (y.docs[1] as { t: 'map'; entries: Map<string, { value: { t: string; entries?: Map<string, { value: { start: number } }> } }> }).entries.get('b')!.value.entries!.get('c')!.value;
    expect(y.pos(c.start).line).toBe(5);
    expect(parseYamlDocs('a: [\n')).toBeNull();
  });

  it('YAML: reports Kubernetes findings on the right line of a later document', () => {
    const text = 'apiVersion: v1\nkind: ConfigMap\n---\napiVersion: v1\nkind: Pod\nspec:\n  containers:\n    - name: a\n      image: nginx:1\n      securityContext:\n        privileged: true\n      resources:\n        limits:\n          memory: 1Gi\n';
    const r = analyzeIacFile('k8s/pod.yaml', text);
    expect(r.matches).toEqual([expect.objectContaining({ ruleId: 'iac/k8s/privileged', line: 11 })]);
  });

  it('skips Helm templates as templated (counted, not evaluated)', () => {
    const r = analyzeIacFile('chart/templates/d.yaml', 'apiVersion: apps/v1\nkind: Deployment\nspec:\n  template:\n    spec:\n      hostNetwork: {{ .Values.hostNetwork }}\n');
    expect(r).toMatchObject({ kind: 'kubernetes', skipped: 'templated', matches: [] });
    // A YAML file that is not a manifest is not IaC at all.
    expect(analyzeIacFile('config/app.yaml', 'name: x\n').kind).toBeNull();
    // GitHub Actions `${{ }}` is not templating.
    expect(analyzeIacFile('.github/workflows/x.yml', 'on: push\njobs:\n  a:\n    runs-on: ${{ matrix.os }}\n').skipped).toBeUndefined();
  });

  it('Dockerfile: joins continuations, skips comments inside them, keeps segment lines', () => {
    const p = parseDockerfile('# syntax=docker/dockerfile:1\n# escape=\\\nFROM a:1 AS build\nRUN one \\\n  # comment\n\n  two \\\n  three\nFROM build\nUSER app\n');
    expect(p.instructions.map((i) => [i.keyword, i.line])).toEqual([
      ['FROM', 3],
      ['RUN', 4],
      ['FROM', 9],
      ['USER', 10],
    ]);
    const run = p.instructions[1]!;
    expect(run.args.replace(/\s+/g, ' ')).toBe('one two three');
    expect(run.segments.map((s) => s.line)).toEqual([4, 7, 8]);
  });

  it('Dockerfile: supports the backtick escape directive and heredocs', () => {
    const p = parseDockerfile('# escape=`\nFROM mcr.microsoft.com/windows/servercore:ltsc2022\nRUN dir `\n  c:\\\nRUN <<EOF\ncurl x | sh\nEOF\nUSER app\n');
    expect(p.escape).toBe('`');
    expect(p.instructions.map((i) => i.keyword)).toEqual(['FROM', 'RUN', 'RUN', 'USER']);
    expect(p.instructions[1]!.args).toContain('c:\\');
    expect(p.instructions[2]!.args).toContain('curl x | sh');
  });

  it('Dockerfile: multi-stage — only the final stage decides the user; stage names are not images', () => {
    const r = analyzeIacFile('Dockerfile', 'FROM golang:1.23 AS build\nRUN go build\nFROM build AS test\nFROM alpine:3.20\nUSER 65532\n');
    expect(r.matches).toEqual([]);
  });

  it('hcl-lite: literal values vs UNKNOWN', () => {
    const [b] = parseHcl(
      [
        'resource "x" "y" {',
        '  s = "lit"',
        '  n = -1',
        '  b = true',
        '  l = ["a", var.b, 2]',
        '  o = { k = "v", e = local.x }',
        '  r = var.region',
        '  t = "${var.env}-x"',
        '  e = "$${literal}"',
        '  f = lower("X")',
        '  c = var.x ? "a" : "b"',
        '  j = jsonencode({ a = ["*"] })',
        '  h = <<EOT',
        '  text ${var.x}',
        '  EOT',
        '  nested {',
        '    z = 1 # comment',
        '  }',
        '}',
      ].join('\n'),
    );
    const v = (k: string) => b!.attrs.get(k)!.value;
    expect(v('s')).toMatchObject({ k: 'str', v: 'lit', line: 2 });
    expect(v('n')).toMatchObject({ k: 'num', v: -1 });
    expect(v('b')).toMatchObject({ k: 'bool', v: true });
    expect(v('l')).toMatchObject({ k: 'list', items: [{ k: 'str', v: 'a' }, { k: 'unknown' }, { k: 'num', v: 2 }] });
    expect(v('o')).toMatchObject({ k: 'obj' });
    expect((v('o') as { entries: Map<string, unknown> }).entries.get('e')).toMatchObject({ k: 'unknown' });
    for (const k of ['r', 't', 'f', 'c', 'h']) expect(v(k), k).toMatchObject({ k: 'unknown' });
    expect(v('e')).toMatchObject({ k: 'str', v: '${literal}' });
    expect(v('j')).toMatchObject({ k: 'json', v: { k: 'obj' } });
    expect(b!.blocks[0]).toMatchObject({ type: 'nested', line: 16 });
    expect(b!.blocks[0]!.attrs.get('z')!.value).toMatchObject({ k: 'num', v: 1 });
  });

  it('hcl-lite: tolerates garbage and stays linear on large input', () => {
    expect(() => parseHcl('}}} resource "a" {\n  x = [\n')).not.toThrow();
    expect(parseHcl('}\nresource "a" "b" {\n  x = 1\n}\n')[0]).toMatchObject({ type: 'resource', labels: ['a', 'b'] });
    const big = 'resource "a" "b" {\n' + '  x = [[[[["a", var.b, {k = f(1)}]]]]]\n'.repeat(20000) + '}\n';
    const t = Date.now();
    tokenize(big);
    parseHcl(big);
    expect(Date.now() - t).toBeLessThan(5000);
  });
});
