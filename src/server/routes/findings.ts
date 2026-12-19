import type { Category, Severity } from '../../core/findings/finding.js';
import { loadFindings } from '../../core/findings/store.js';
import { TRIAGE_STATUSES, type TriageStatus } from '../../core/findings/triage.js';
import { readLocalConfig, writeLocalConfig } from '../../core/local-config.js';
import { loadPolicy } from '../../core/policy/policy.js';
import { listRules } from '../../core/report/rules.js';
import { aiStatus } from '../../services/ai.js';
import { AthenaError } from '../../services/errors.js';
import { evaluateFindings, triageFinding } from '../../services/findings.js';
import { findByPrefix, RULES_BY_ENGINE, runScan } from '../../services/scan.js';
import type { ServerContext } from '../context.js';

export function registerFindingsRoutes(ctx: ServerContext): void {
  const { app, root, events, state } = ctx;

  app.get<{
    Querystring: { category?: string; severity?: string; status?: string; q?: string; limit?: string; offset?: string };
  }>('/api/findings', async (req) => {
    const last = await loadFindings(root);
    if (!last) {
      return { hasScan: false, findings: [], total: 0, ratings: [], gate: null, coverage: [] };
    }
    const evaluated = await evaluateFindings(root, last, { rulesByEngine: RULES_BY_ENGINE });
    const q = req.query.q?.trim().toLowerCase() ?? '';
    const category = req.query.category as Category | undefined;
    const severity = req.query.severity as Severity | undefined;
    const status = req.query.status;

    const filtered = evaluated.findings.filter((f) => {
      if (category && f.category !== category) return false;
      if (severity && f.severity !== severity) return false;
      const st = evaluated.statuses[f.fingerprint]?.status ?? 'open';
      if (status && st !== status) return false;
      if (q && !`${f.ruleId} ${f.title} ${f.message} ${f.location?.file ?? ''} ${f.package?.name ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const items = filtered.slice(offset, offset + limit).map((f) => ({
      ...f,
      status: evaluated.statuses[f.fingerprint]?.status ?? 'open',
      statusReason: evaluated.statuses[f.fingerprint]?.reason,
    }));

    return {
      hasScan: true,
      scannedAt: last.scannedAt,
      total: filtered.length,
      limit,
      offset,
      findings: items,
      ratings: evaluated.ratings,
      gate: evaluated.gate,
      coverage: last.coverage,
    };
  });

  app.post<{
    Params: { prefix: string };
    Body: { status: TriageStatus; reason: string };
  }>(
    '/api/findings/:prefix/triage',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['status', 'reason'],
          properties: {
            status: { type: 'string', enum: [...TRIAGE_STATUSES] },
            reason: { type: 'string', minLength: 1, maxLength: 500 },
          },
        },
      },
    },
    async (req) => {
      const last = await loadFindings(root);
      const fp = last ? findByPrefix(last.findings, req.params.prefix).fingerprint : req.params.prefix;
      const res = await triageFinding(root, fp, { status: req.body.status, reason: req.body.reason });
      events.emit({ source: 'web-ui', type: 'security.changed', level: 'info', message: `Finding ${fp.slice(0, 8)} triaged as ${req.body.status}` });
      return res;
    },
  );

  app.post('/api/scan', async (_req, reply) => {
    if (state.scanRunning) throw new AthenaError('A scan is already running.', undefined, 409, 'busy');
    state.scanRunning = true;
    void runScan(root, { mode: 'all', save: true })
      .then(() => events.emit({ source: 'athena', type: 'security.completed', level: 'success', message: 'Full scan completed' }))
      .catch(() => events.emit({ source: 'athena', type: 'security.failed', level: 'error', message: 'Full scan failed' }))
      .finally(() => {
        state.scanRunning = false;
      });
    return reply.code(202).send({ started: true });
  });

  app.get('/api/coverage', async () => {
    const last = await loadFindings(root);
    return {
      rules: listRules().length,
      lastScanAt: last?.scannedAt ?? null,
      coverage: last?.coverage ?? [],
    };
  });

  app.get('/api/policy', async () => {
    return loadPolicy(root);
  });

  app.post<{ Body: { consent: boolean } }>(
    '/api/ai/consent',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['consent'],
          properties: {
            consent: { type: 'boolean' },
          },
        },
      },
    },
    async (req) => {
      const current = await readLocalConfig(root);
      await writeLocalConfig(root, {
        ...current,
        ai: { ...(current.ai ?? {}), consent: req.body.consent },
      });
      return aiStatus(root);
    },
  );
}
