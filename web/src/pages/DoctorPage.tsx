import { useApi } from '../lib/store';
import { Badge, Card, ErrorNote, Spinner } from '../components/ui';

interface DoctorPayload {
  root: string | null;
  checks: Array<{ name: string; status: 'ok' | 'warn' | 'fail'; message: string; hint?: string }>;
}

const TONE = { ok: 'green', warn: 'yellow', fail: 'red' } as const;

export function DoctorPage() {
  const { data, error, reload } = useApi<DoctorPayload>('/api/doctor', []);

  if (error) return <div className="page"><ErrorNote error={error} /></div>;
  if (!data) return <div className="page-loading"><Spinner /></div>;

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">Doctor</h1>
          <p className="muted">Project, environment, hook and integration health checks.</p>
        </div>
        <button className="btn" onClick={reload}>Re-run checks</button>
      </div>
      <Card title={`Checks (${data.checks.length})`}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {data.checks.map((c) => (
            <div key={c.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.5rem' }}>
              <div>
                <strong>{c.name}</strong>
                <div className="muted">{c.message}</div>
                {c.hint && <div className="muted" style={{ fontSize: '0.85em' }}>{c.hint}</div>}
              </div>
              <Badge tone={TONE[c.status]}>{c.status.toUpperCase()}</Badge>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
