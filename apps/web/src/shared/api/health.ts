import { HealthOutput } from '@groupware-lab/contract/common/health';
import { toApiError } from './error.ts';

export async function fetchHealth(): Promise<HealthOutput> {
  const res = await fetch('/api/health');
  if (!res.ok) throw await toApiError(res);
  return HealthOutput.parse(await res.json());
}
