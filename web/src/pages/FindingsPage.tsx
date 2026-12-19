import { useState } from 'react';
import { api } from '../lib/api';
import { useApi, useLive } from '../lib/store';
import { Badge, Card, Empty, ErrorNote, Spinner } from '../components/ui';

interface FindingItem {
  fingerprint: string;
  ruleId: string;
  category: string;
  severity: string;
  confidence: string;
  label: string;
  title: string;
  message: string;
  status: string;
  location?: { file: string; startLine: number };
  package?: { name: string; version?: string };
}

interface FindingsPayload {
  hasScan: boolean;
  scannedAt?: string;
  total: number;
  findings: FindingItem[];
  ratings: Array<{ category: string; rating: string | null; basis: string }>;
  gate: { passed: boolean; reasons: string[]; warnings: string[] } | null;
}

const SEV_TONE: Record<string, 'red' | 'yellow' | 'blue' | 'neutral'> = {
  critical: 'red',
  high: 'red',
  medium: 'yellow',
  low: 'blue',
  info: 'neutral',
  unrated: 'neutral',
};

export function FindingsPage() {
  const { revision, toast } = useLive();
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('open');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);

  const params = new URLSearchParams();
  if (category) params.set('category', category);
  if (status) params.set('status', status);
  if (q.trim()) params.set('q', q.trim());

  const { data, error, reload } = useApi<FindingsPayload>(`/api/findings?${params.toString()}`, [revision, category, status, q]);

  async function triggerScan() {
    setBusy(true);
    try {
      await api('/api/scan', { method: 'POST' });
      toast('Full scan started');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Scan could not start');
    } finally {
      setBusy(false);
    }
  }

  async function triage(fp: string, decision: string) {
    try {
      await api(`/api/findings/${fp.slice(0, 12)}/triage`, {
        method: 'POST',
        body: JSON.stringify({ status: decision, reason: `Triaged as ${decision} from web UI` }),
      });
      toast(`Marked as ${decision}`);
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Triage failed');
    }
  }

  if (error) return <div className="page"><ErrorNote error={error} /></div>;
  if (!data) return <div className="page-loading"><Spinner /></div>;

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Findings &amp; Gate</h1>
          <p className="muted">Unified security, SAST, IaC, license and maintainability findings.</p>
        </div>
        <button className="btn btn--primary" onClick={triggerScan} disabled={busy}>
          {busy ? 'Starting…' : 'Run full scan'}
        </button>
      </div>

      {!data.hasScan ? (
        <Empty title="No scan results yet">Run <code>athena scan</code> or click Run full scan above.</Empty>
      ) : (
        <>
          {data.gate && (
            <Card title="Quality gate">
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
                <Badge tone={data.gate.passed ? 'green' : 'red'}>{data.gate.passed ? 'PASSED' : 'FAILED'}</Badge>
                {data.ratings.map((r) => (
                  <Badge key={r.category} tone={r.rating === 'A' ? 'green' : r.rating === 'E' || r.rating === 'D' ? 'red' : 'neutral'} title={r.basis}>
                    {r.category}: {r.rating ?? '—'}
                  </Badge>
                ))}
              </div>
            </Card>
          )}

          <div style={{ display: 'flex', gap: '0.5rem', margin: '1rem 0', flexWrap: 'wrap' }}>
            <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
              <option value="">All categories</option>
              <option value="secret">Secrets</option>
              <option value="dependency">Dependencies</option>
              <option value="sast">SAST</option>
              <option value="iac">IaC</option>
              <option value="license">Licenses</option>
              <option value="quality">Maintainability</option>
              <option value="review">Review</option>
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
              <option value="">All statuses</option>
              <option value="open">Open</option>
              <option value="baselined">Baselined</option>
              <option value="suppressed">Suppressed</option>
            </select>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search rule, file, package…" aria-label="Search findings" />
          </div>

          <Card title={`Findings (${data.total})`}>
            {!data.findings.length ? (
              <p className="muted">No findings match the current filters.</p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Severity</th>
                      <th>Rule</th>
                      <th>Location</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.findings.map((f) => (
                      <tr key={f.fingerprint}>
                        <td><Badge tone={SEV_TONE[f.severity] ?? 'neutral'}>{f.severity}</Badge></td>
                        <td>
                          <div><code>{f.ruleId}</code></div>
                          <div className="muted" style={{ fontSize: '0.85em' }}>{f.title}</div>
                        </td>
                        <td><code>{f.location ? `${f.location.file}:${f.location.startLine}` : f.package?.name ?? '—'}</code></td>
                        <td><Badge tone={f.status === 'open' ? 'yellow' : 'neutral'}>{f.status}</Badge></td>
                        <td>
                          {f.status === 'open' && (
                            <div style={{ display: 'flex', gap: '0.25rem' }}>
                              <button className="btn" onClick={() => triage(f.fingerprint, 'false-positive')}>False positive</button>
                              <button className="btn" onClick={() => triage(f.fingerprint, 'accepted-risk')}>Accept risk</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
