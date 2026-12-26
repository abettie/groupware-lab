// job の定義。payload に入れられる値を許可制にする(本文や個人情報を job に残さない)
import { DateString, InstantString } from '@groupware-lab/contract/common/datetime';
import { z } from 'zod';

declare const fieldBrand: unique symbol;

/** jobField で作った schema だけがこの型になる */
export type JobField = z.ZodType & { readonly [fieldBrand]: true };

const fields = new WeakSet<z.ZodType>();
const loginIds = new WeakSet<z.ZodType>();

function field<S extends z.ZodType>(schema: S) {
  fields.add(schema);
  return schema as S & JobField;
}

export const jobField = {
  id: () => field(z.uuid()),
  ids: () => field(z.array(z.uuid()).max(1000)),
  flag: () => field(z.boolean()),
  count: () => field(z.int().min(0)),
  instant: () => field(InstantString),
  date: () => field(DateString),
  oneOf: <const V extends readonly [string, ...string[]]>(values: V) => field(z.enum(values)),
  /** パスワードの再設定の申請だけに使う */
  loginId: () => {
    const schema = field(z.string().regex(/^[a-z0-9._-]{3,64}$/));
    loginIds.add(schema);
    return schema;
  },
};

export type JobFields = Readonly<Record<string, JobField>>;
export type JobScope = 'tenant' | 'control';
export type JobData<F extends JobFields> = z.output<z.ZodObject<F, z.core.$strict>>;
export type JobInput<F extends JobFields> = z.input<z.ZodObject<F, z.core.$strict>>;

export interface JobDefinition<S extends JobScope = JobScope, F extends JobFields = JobFields> {
  readonly scope: S;
  /** queue の名前 */
  readonly name: string;
  readonly data: z.ZodObject<F, z.core.$strict>;
  /** 日本時間の cron */
  readonly schedule: string | undefined;
  readonly timeoutSeconds: number;
}

interface Options<F extends JobFields> {
  name: string;
  data: F;
  /** 定期実行。data が空の job だけに指定できる */
  schedule?: keyof F extends never ? string : never;
  timeoutSeconds?: number;
}

const namePattern = /^[a-z][a-z_]*\.[a-z][a-z_]*$/;
/** 順番を待つ時間も期限に含まれる */
const MAX_TIMEOUT_SECONDS = 300;

function define<S extends JobScope, F extends JobFields>(
  scope: S,
  { name, data, schedule, timeoutSeconds = 120 }: Options<F>,
): JobDefinition<S, F> {
  if (!namePattern.test(name)) throw new Error(`job の名前の形式が違います: ${name}`);
  if (Object.values(data).some((schema) => !fields.has(schema))) {
    throw new Error(`job の data には jobField の部品だけを使えます: ${name}`);
  }
  if (schedule !== undefined && Object.keys(data).length > 0) {
    throw new Error(`定期実行の job の data は空にしてください: ${name}`);
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1) {
    throw new Error(`job の timeoutSeconds は 1 以上の整数にしてください: ${name}`);
  }
  if (timeoutSeconds > MAX_TIMEOUT_SECONDS) {
    throw new Error(`job の timeoutSeconds は ${String(MAX_TIMEOUT_SECONDS)} 以下です: ${name}`);
  }
  return Object.freeze({ scope, name, data: z.strictObject(data), schedule, timeoutSeconds });
}

/** テナントの DB に置く job */
export const defineJob = <const F extends JobFields>(options: Options<F>) =>
  define<'tenant', F>('tenant', options);

/** 共通 DB に置く job */
export const defineControlJob = <const F extends JobFields>(options: Options<F>) =>
  define<'control', F>('control', options);

export const holdsLoginId = (job: JobDefinition): boolean =>
  Object.values(job.data.shape).some((schema) => loginIds.has(schema));

export function assertUniqueJobs(jobs: readonly JobDefinition[]): void {
  const names = new Set<string>();
  for (const { name } of jobs) {
    if (names.has(name)) throw new Error(`job の名前が重複しています: ${name}`);
    names.add(name);
  }
}

/** 値の誤りは、message に値を入れずに知らせる */
export function parseJobData(job: JobDefinition, data: unknown): Record<string, unknown> {
  const result = job.data.safeParse(data);
  if (!result.success) throw new Error(`job の data が正しくありません: ${job.name}`);
  return result.data;
}
