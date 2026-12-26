import { z } from 'zod';

export const InstantString = z.iso.datetime({ precision: 3 });
export const DateString = z.iso.date();
export const MonthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

// 日本には夏時間がないため、固定の差で変換できる
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function assertValid(valid: boolean, kind: string, value: string): void {
  if (!valid) throw new RangeError(`${kind} の形式が正しくありません: ${value}`);
}

function parseDate(ymd: string): number {
  assertValid(DateString.safeParse(ymd).success, '日付', ymd);
  return Date.parse(`${ymd}T00:00:00.000Z`);
}

/** UTC の欄が日本時間を表す ISO 文字列 */
function toShifted(iso: string): string {
  assertValid(InstantString.safeParse(iso).success, '日時', iso);
  return new Date(Date.parse(iso) + JST_OFFSET_MS).toISOString();
}

export function toJstDate(iso: string): string {
  return toShifted(iso).slice(0, 10);
}

export function toJstTime(iso: string): string {
  return toShifted(iso).slice(11, 16);
}

export function toJstMonth(iso: string): string {
  return toShifted(iso).slice(0, 7);
}

export function fromJst(ymd: string, hhmm: string): string {
  parseDate(ymd);
  assertValid(TIME.test(hhmm), '時刻', hhmm);
  return new Date(Date.parse(`${ymd}T${hhmm}:00.000Z`) - JST_OFFSET_MS).toISOString();
}

export function formatDate(ymd: string): string {
  const weekday = WEEKDAYS[new Date(parseDate(ymd)).getUTCDay()] ?? '';
  return `${ymd.replaceAll('-', '/')}(${weekday})`;
}

export function formatMonth(ym: string): string {
  assertValid(MonthString.safeParse(ym).success, '年月', ym);
  return `${ym.slice(0, 4)}年${String(Number(ym.slice(5)))}月`;
}

export function formatTime(iso: string): string {
  return toJstTime(iso);
}

export function formatDateTime(iso: string): string {
  return `${formatDate(toJstDate(iso))} ${toJstTime(iso)}`;
}

export function formatPeriod(startIso: string, endIso: string): string {
  const startDate = toJstDate(startIso);
  const endDate = toJstDate(endIso);
  const endTime = toJstTime(endIso);
  if (startDate === endDate) return `${formatDateTime(startIso)}〜${endTime}`;
  // 翌日の 0:00 までの予定は、同じ日の 24:00 までと表示する
  if (endTime === '00:00' && parseDate(endDate) - parseDate(startDate) === DAY_MS) {
    return `${formatDateTime(startIso)}〜24:00`;
  }
  return `${formatDateTime(startIso)}〜${formatDateTime(endIso)}`;
}
