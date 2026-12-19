import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { saveFindings } from '../../src/core/findings/store.js';
import { ScanResult } from '../../src/core/findings/finding.js';
import { createServer } from '../../src/server/app.js';
import { runPipeline } from '../../src/services/pipeline.js';
import { cleanupProjects, makeProject, REPO_ROOT } from '../helpers.js';

afterAll(cleanupProjects);

describe('Phase 7 server routes', () => {
  it('serves findings, triage, coverage, policy, ai consent, and doctor', async () => {
    const dir = await makeProject({
      'package.json': JSON.stringify({ name: 'web-test', version: '1.0.0' }),
      'src/app.ts': 'export const ok = true;\n',
    });
    await runPipeline({ root: dir, mode: 'init', agents: [] });

    const fp = 'a1b2c3d4e5f600001111222233334444';
    await saveFindings(
      dir,
      ScanResult.parse({
        schemaVersion: 1,
        scannedAt: '2026-10-03T00:00:00.000Z',
        durationMs: 12,
        scope: { mode: 'all', files: 1 },
        findings: [
          {
            fingerprint: fp,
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
            location: { file: 'src/app.ts', startLine: 1 },
            engine: { id: 'athena-sast' },
          },
        ],
        coverage: [],
      }),
    );

    const token = 'test-token-123';
    const srv = await createServer({ root: dir, webDir: path.join(REPO_ROOT, 'dist', 'web'), host: '127.0.0.1', port: 7432, token });
    const auth = { authorization: `Bearer ${token}`, host: '127.0.0.1:7432', origin: 'http://127.0.0.1:7432' };
    try {
      const f1 = await srv.app.inject({ method: 'GET', url: '/api/findings?category=sast', headers: auth });
      expect(f1.statusCode).toBe(200);
      expect(f1.json().total).toBe(1);

      const badTriage = await srv.app.inject({
        method: 'POST',
        url: `/api/findings/${fp.slice(0, 8)}/triage`,
        headers: auth,
        payload: { status: 'false-positive', reason: 'ok', extra: 1 },
      });
      expect(badTriage.statusCode).toBe(400);

      const triage = await srv.app.inject({
        method: 'POST',
        url: `/api/findings/${fp.slice(0, 8)}/triage`,
        headers: auth,
        payload: { status: 'false-positive', reason: 'verified safe' },
      });
      expect(triage.statusCode).toBe(200);

      expect((await srv.app.inject({ method: 'GET', url: '/api/coverage', headers: auth })).statusCode).toBe(200);
      expect((await srv.app.inject({ method: 'GET', url: '/api/policy', headers: auth })).statusCode).toBe(200);
      expect((await srv.app.inject({ method: 'GET', url: '/api/doctor', headers: auth })).statusCode).toBe(200);

      const aiRes = await srv.app.inject({ method: 'POST', url: '/api/ai/consent', headers: auth, payload: { consent: true } });
      expect(aiRes.statusCode).toBe(200);
      expect(aiRes.json().consent).toBe(true);
    } finally {
      await srv.close();
    }
  });
});
