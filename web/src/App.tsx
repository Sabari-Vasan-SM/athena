import { lazy, Suspense, useEffect, useState } from 'react';
import { api, ApiError, captureToken, getToken } from './lib/api';
import { usePath } from './lib/router';
import { LiveProvider } from './lib/store';
import type { DocId } from './lib/types';
import { Sidebar, Toasts, TopBar } from './components/Shell';
import { Spinner } from './components/ui';
import { ErrorBoundary } from './components/ErrorBoundary';

const Overview = lazy(() => import('./pages/Overview').then((m) => ({ default: m.Overview })));
const DocPage = lazy(() => import('./pages/DocPage').then((m) => ({ default: m.DocPage })));
const RulesPage = lazy(() => import('./pages/RulesPage').then((m) => ({ default: m.RulesPage })));
const AgentsPage = lazy(() => import('./pages/AgentsPage').then((m) => ({ default: m.AgentsPage })));
const ActivityPage = lazy(() => import('./pages/ActivityPage').then((m) => ({ default: m.ActivityPage })));
const SyncPage = lazy(() => import('./pages/SyncPage').then((m) => ({ default: m.SyncPage })));
const SecurityPage = lazy(() => import('./pages/SecurityPage').then((m) => ({ default: m.SecurityPage })));
const ContextPage = lazy(() => import('./pages/ContextPage').then((m) => ({ default: m.ContextPage })));
const MemoryPage = lazy(() => import('./pages/MemoryPage').then((m) => ({ default: m.MemoryPage })));
const FindingsPage = lazy(() => import('./pages/FindingsPage').then((m) => ({ default: m.FindingsPage })));
const DoctorPage = lazy(() => import('./pages/DoctorPage').then((m) => ({ default: m.DoctorPage })));
const AiSettingsPage = lazy(() => import('./pages/AiSettingsPage').then((m) => ({ default: m.AiSettingsPage })));

const DOC_IDS = new Set<DocId>(['project', 'architecture', 'database', 'api', 'auth', 'security', 'testing', 'debugging', 'performance', 'code-review', 'deployment', 'rules']);

function Routes() {
  const path = usePath();
  useEffect(() => {
    document.getElementById('main')?.scrollTo?.(0, 0);
  }, [path]);
  return (
    <ErrorBoundary resetKey={path}>
      <Suspense fallback={<div className="page-loading"><Spinner /></div>}>
        <Page path={path} />
      </Suspense>
    </ErrorBoundary>
  );
}

function Page({ path }: { path: string }) {
  const docMatch = /^\/docs\/([a-z-]+)\/?$/.exec(path);
  if (path === '/') return <Overview />;
  if (docMatch && DOC_IDS.has(docMatch[1] as DocId)) return <DocPage key={docMatch[1]} id={docMatch[1] as DocId} />;
  if (path === '/rules') return <RulesPage />;
  if (path === '/sync') return <SyncPage />;
  if (path === '/security') return <SecurityPage />;
  if (path === '/findings') return <FindingsPage />;
  if (path === '/context') return <ContextPage />;
  if (path === '/memory') return <MemoryPage />;
  if (path === '/agents') return <AgentsPage />;
  if (path === '/activity') return <ActivityPage />;
  if (path === '/doctor') return <DoctorPage />;
  if (path === '/ai') return <AiSettingsPage />;
  return (
    <div className="page">
      <h1 className="page__title">Not found</h1>
      <p className="muted">There is no page at {path}.</p>
    </div>
  );
}

type Session = { state: 'loading' } | { state: 'unauthorized' } | { state: 'error'; message: string } | { state: 'ready'; project: string };

export function App() {
  const [session, setSession] = useState<Session>({ state: 'loading' });

  // Opening a new `athena open` link in an existing tab only changes the fragment.
  useEffect(() => {
    const onHash = () => {
      const before = getToken();
      if (/[#&]token=/.test(window.location.hash) && captureToken() !== before) window.location.reload();
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const token = captureToken();
    if (!token) {
      setSession({ state: 'unauthorized' });
      return;
    }
    api<{ root: string }>('/api/session')
      .then(() => api<{ project: { name: string } }>('/api/overview'))
      .then((o) => setSession({ state: 'ready', project: o.project.name }))
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) setSession({ state: 'unauthorized' });
        else setSession({ state: 'error', message: e instanceof Error ? e.message : 'Could not reach the Athena server' });
      });
  }, []);

  if (session.state === 'loading') {
    return (
      <div className="gate">
        <Spinner />
      </div>
    );
  }
  if (session.state !== 'ready') {
    return (
      <div className="gate">
        <div className="gate__card">
          <div className="gate__mark">ATHENA</div>
          <h1>{session.state === 'unauthorized' ? 'Open Athena from your terminal' : 'Athena is unavailable'}</h1>
          {session.state === 'unauthorized' ? (
            <p>
              This local server only accepts requests with the private access link printed by <code>athena open</code>. Run it in your project and use the link it shows.
            </p>
          ) : (
            <p>{session.message}</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <LiveProvider>
      <div className="app">
        <a className="skip-link" href="#main">Skip to main content</a>
        <TopBar projectName={session.project} />
        <div className="app__body">
          <Sidebar />
          <main className="app__main" id="main">
            <Routes />
          </main>
        </div>
        <Toasts />
      </div>
    </LiveProvider>
  );
}
