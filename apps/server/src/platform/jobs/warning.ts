// pg-boss の警告から、log に出してよい項目だけを取り出す(data には SQL と値が入ることがある)
const typePattern = /^[a-z_]{1,40}$/;
const idPattern = /^[0-9a-f-]{36}$/;

/** type を持たない警告は、項目の名前で見分ける */
const typeByKey = [
  ['sql', 'slow_query'],
  ['pausedOn', 'queue_paused'],
  ['warningQueueSize', 'queue_backlog'],
  ['direction', 'clock_skew'],
  ['cron', 'invalid_schedule'],
] as const;

export interface WarningFields {
  warningType: string;
  /** 定義のある queue の名前だけ */
  job: string | null;
  jobId: string | null;
}

export function warningFields(warning: unknown, queues: ReadonlySet<string>): WarningFields {
  const data = ((warning as { data?: unknown } | null)?.data ?? {}) as Record<string, unknown>;
  const { type, queue = data['name'], jobs } = data;
  const id: unknown = Array.isArray(jobs) ? jobs[0] : undefined;
  return {
    warningType:
      typeof type === 'string' && typePattern.test(type)
        ? type
        : (typeByKey.find(([key]) => key in data)?.[1] ?? 'unknown'),
    job: typeof queue === 'string' && queues.has(queue) ? queue : null,
    jobId: typeof id === 'string' && idPattern.test(id) ? id : null,
  };
}
