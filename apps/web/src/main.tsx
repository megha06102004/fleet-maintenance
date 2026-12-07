import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

type Health = 'loading' | 'ok' | 'error';

function App() {
  const [health, setHealth] = useState<Health>('loading');

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);

    async function checkHealth() {
      try {
        const response = await fetch('/api/v1/health', { signal, cache: 'no-store' });
        if (!response.ok) throw new Error(`Health returned HTTP ${response.status}`);
        const data: unknown = await response.json();
        if (!data || typeof data !== 'object' || !('status' in data) || data.status !== 'ok') {
          throw new Error('Unexpected health response');
        }
        if (!controller.signal.aborted) setHealth(data.status);
      } catch {
        if (!controller.signal.aborted) setHealth('error');
      }
    }

    void checkHealth();
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>Fleet Maintenance</h1>
      <p role="status">
        {health === 'loading' && 'Checking API health…'}
        {health === 'ok' && 'API status: ok'}
        {health === 'error' && 'Could not verify API health. Try reloading the page.'}
      </p>
      <p>This checks the HTTP API only; it does not check database readiness.</p>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing React root element');
createRoot(root).render(<App />);