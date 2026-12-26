// ops の接続で pg-boss を使う前の検査。pg-boss は queue の table_name を SQL に埋め込む
import type { ExecuteSql } from './boss.ts';

/** アプリ用の user は queue の行を足せるので、値を確かめる。error に値を入れない */
export async function assertQueueDefinitions(executeSql: ExecuteSql): Promise<void> {
  const { rows } = await executeSql(
    `SELECT 1 FROM pgboss.queue WHERE table_name <> 'job_common' OR partition LIMIT 1`,
  );
  if (rows.length > 0) throw new Error('queue の定義が正しくありません');
}
