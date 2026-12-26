import { z } from 'zod';

export const HealthOutput = z.strictObject({ status: z.literal('ok') });
export type HealthOutput = z.infer<typeof HealthOutput>;
