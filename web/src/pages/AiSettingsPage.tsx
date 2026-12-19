import { useState } from 'react';
import { api } from '../lib/api';
import { useApi, useLive } from '../lib/store';
import { Badge, Card, ErrorNote, Spinner } from '../components/ui';

interface AiStatusPayload {
  consent: boolean;
  consentSource?: string;
  warnings: string[];
  providers: Array<{ id: string; name: string; remote: boolean; defaultModel: string; selected: boolean; availability: { ok: boolean; reason?: string; endpoint: string } }>;
}

export function AiSettingsPage() {
  const { toast } = useLive();
  const { data, error, reload } = useApi<AiStatusPayload>('/api/ai', []);
  const [busy, setBusy] = useState(false);

  async function toggleConsent(next: boolean) {
    setBusy(true);
    try {
      await api('/api/ai/consent', { method: 'POST', body: JSON.stringify({ consent: next }) });
      toast(next ? 'Local AI consent enabled' : 'Local AI consent disabled');
      reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not update consent');
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="page"><ErrorNote error={error} /></div>;
  if (!data) return <div className="page-loading"><Spinner /></div>;

  return (
    <div className="page">
      <div className="page__header">
        <div>
          <h1 className="page__title">AI Settings</h1>
          <p className="muted">Providers, local consent (.athena/local.json), and trust boundaries.</p>
        </div>
      </div>

      <Card title="Consent">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
          <div>
            <div>Remote AI consent: <Badge tone={data.consent ? 'green' : 'neutral'}>{data.consent ? 'GRANTED' : 'OFF'}</Badge></div>
            {data.consentSource && <div className="muted" style={{ fontSize: '0.85em' }}>Source: {data.consentSource}</div>}
          </div>
          <button className="btn btn--primary" onClick={() => toggleConsent(!data.consent)} disabled={busy}>
            {data.consent ? 'Revoke local consent' : 'Grant local consent'}
          </button>
        </div>
      </Card>

      <Card title="Providers">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          {data.providers.map((p) => (
            <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
              <div>
                <strong>{p.name}</strong> {p.selected && <Badge tone="blue">selected</Badge>}
                <div className="muted" style={{ fontSize: '0.85em' }}>
                  Default model: <code>{p.defaultModel}</code> · {p.remote ? 'Remote API' : 'Local'}
                </div>
                {!p.availability.ok && p.availability.reason && <div className="muted" style={{ fontSize: '0.85em' }}>{p.availability.reason}</div>}
              </div>
              <Badge tone={p.availability.ok ? 'green' : 'neutral'}>{p.availability.ok ? 'AVAILABLE' : 'UNAVAILABLE'}</Badge>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
