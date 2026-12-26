import { HealthOutput } from '@groupware-lab/contract/common/health';

export async function fetchHealth(): Promise<HealthOutput> {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error(`GET /api/health: ${String(res.status)}`);
  return HealthOutput.parse(await res.json());
}
