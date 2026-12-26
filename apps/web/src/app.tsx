import { useEffect, useState } from 'react';
import { fetchHealth } from './shared/api/health.ts';

const messages = {
  checking: '確認しています',
  connected: 'API に接続しました',
  failed: 'API に接続できません',
};

export function App() {
  const [state, setState] = useState<keyof typeof messages>('checking');

  useEffect(() => {
    fetchHealth().then(
      () => {
        setState('connected');
      },
      () => {
        setState('failed');
      },
    );
  }, []);

  return (
    <main>
      <h1>groupware-lab</h1>
      <p role="status">{messages[state]}</p>
    </main>
  );
}
