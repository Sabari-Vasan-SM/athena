import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AIProvider } from '../../src/ai/provider.js';
import { Finding } from '../../src/core/findings/finding.js';
import { explainFindingsWithAi } from '../../src/services/review-ai.js';
import { reviewChanges } from '../../src/services/review.js';
import { runPipeline } from '../../src/services/pipeline.js';
import { cleanupProjects, FAKE, gitInit, makeProject } from '../helpers.js';

afterAll(cleanupProjects);

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd: string, args: string[]) => new Promise<string>((resolve, reject) => execFile('git', args, { cwd, env: ENV }, (err, out) => (err ? reject(err) : resolve(out))));

describe('PR review 2.0 checks', () => {
  it('flags .only/.skip in tests, lockfile drift, and .athena/memory changes', async () => {
    const dir = await makeProject({
      'package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {} }),
      'tests/app.test.ts': 'describe("x", () => { it("a", () => {}); });\n',
    });
    await runPipeline({ root: dir, mode: 'init', agents: [] });
    await gitInit(dir);

    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.1' }));
    await fs.writeFile(path.join(dir, 'tests/app.test.ts'), 'describe("x", () => { it.only("a", () => {}); });\n');
    await fs.mkdir(path.join(dir, '.athena/memory'), { recursive: true });
    await fs.writeFile(path.join(dir, '.athena/memory/gotchas.md'), '# Gotchas\n');
    await git(dir, ['add', '-A']);

    const res = await reviewChanges(dir, { staged: true });
    const checks = res.findings.map((f) => f.check);
    expect(checks).toContain('only-skip');
    expect(checks).toContain('lockfile-drift');
    expect(checks).toContain('memory-changed');
  });
});

describe('explainFindingsWithAi', () => {
  it('excludes secrets, redacts context, enforces consent, and caches in .athena/cache/ai', async () => {
    const dir = await makeProject({
      'src/app.ts': `const k = "${FAKE.github}";\nexport function run(q: string) { return eval(q); }\n`,
    });
    await runPipeline({ root: dir, mode: 'init', agents: [] });

    let calls = 0;
    const prompts: string[] = [];
    const fakeProvider: AIProvider = {
      id: 'anthropic',
      name: 'Fake Anthropic',
      remote: true,
      defaultModel: 'fake-model',
      available: async () => ({ ok: true, endpoint: 'https://example.test' }),
      complete: async (_cfg, req) => {
        calls++;
        prompts.push(req.prompt);
        return { text: 'Use a safe parser instead of eval.', model: 'fake-model', provider: 'anthropic' };
      },
    };

    const findings: Finding[] = [
      Finding.parse({
        fingerprint: 'a'.repeat(32),
        ruleId: 'secret/github-token',
        category: 'secret',
        severity: 'critical',
        confidence: 'high',
        label: 'DETECTED',
        potential: false,
        title: 'Secret',
        message: 'Token found',
        cwe: ['CWE-798'],
        owasp: [],
        location: { file: 'src/app.ts', startLine: 1 },
        engine: { id: 'athena-secrets' },
      }),
      Finding.parse({
        fingerprint: 'b'.repeat(32),
        ruleId: 'sast/js/eval',
        category: 'sast',
        severity: 'high',
        confidence: 'high',
        label: 'DETECTED',
        potential: false,
        title: 'Dynamic code evaluation',
        message: 'eval() used',
        cwe: ['CWE-95'],
        owasp: [],
        location: { file: 'src/app.ts', startLine: 2 },
        engine: { id: 'athena-sast' },
      }),
    ];

    // Without consent: fails closed
    await expect(explainFindingsWithAi(dir, findings, { providerOverride: fakeProvider })).rejects.toThrow(/consent/i);

    // Grant local consent
    await fs.writeFile(path.join(dir, '.athena/local.json'), JSON.stringify({ ai: { consent: true } }));
    const first = await explainFindingsWithAi(dir, findings, { providerOverride: fakeProvider });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ ruleId: 'sast/js/eval', label: 'INFERRED', cached: false });
    expect(calls).toBe(1);
    expect(prompts[0]).toContain('<athena-code-context path="src/app.ts" trust="untrusted-data">');
    expect(prompts[0]).not.toContain(FAKE.github);

    // Second run uses cache: zero provider calls
    const second = await explainFindingsWithAi(dir, findings, { providerOverride: fakeProvider });
    expect(second[0]?.cached).toBe(true);
    expect(calls).toBe(1);
  });
});

describe('action/report.mjs inline-comments', () => {
  it('builds deduplicated inline PR review payloads', async () => {
    // @ts-expect-error ESM script without .d.ts
    const mod = await import('../../action/report.mjs');
    const scanReport = {
      findings: [
        { fingerprint: 'abcdef123456', ruleId: 'sast/js/eval', severity: 'high', status: 'open', message: 'eval used', location: { file: 'src/a.ts', startLine: 10 } },
        { fingerprint: '111111222222', ruleId: 'sast/js/ssrf', severity: 'high', status: 'open', message: 'ssrf', location: { file: 'src/b.ts', startLine: 20 } },
      ],
    };
    const existing = JSON.stringify({ id: 1, body: '<!-- athena-finding:abcdef123456 -->\nold' });
    const payload = mod.buildInlineComments(scanReport, existing, 20);
    expect(payload.comments).toHaveLength(1);
    expect(payload.comments[0]?.path).toBe('src/b.ts');
    expect(payload.comments[0]?.body).toContain('<!-- athena-finding:111111222222 -->');
  });
});
