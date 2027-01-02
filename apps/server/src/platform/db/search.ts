// 一覧の検索の条件(docs/design/api-conventions.md 3 章)
import { ilike, type Column, type SQL } from 'drizzle-orm';

/** 大文字と小文字を区別しない部分一致。%、_、\ は文字として扱う */
export function containsText(column: Column, term: string): SQL {
  return ilike(column, `%${term.replace(/[\\%_]/g, '\\$&')}%`);
}
