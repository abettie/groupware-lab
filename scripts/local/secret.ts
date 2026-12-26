/** JSON.parse の error は入力の一部を含むので、値を出さない固定の文にする */
export function secretStrings<K extends string>(
  text: string,
  keys: K[],
  property?: string,
): Record<K, string> {
  const fail = () => new Error('認証情報の応答を解析できません');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw fail();
  }
  if (property !== undefined) data = (data as Record<string, unknown> | null)?.[property];
  const record = data as Record<string, unknown> | null | undefined;
  if (keys.some((key) => typeof record?.[key] !== 'string')) throw fail();
  return record as Record<K, string>;
}
