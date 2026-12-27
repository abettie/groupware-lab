import { describe, expect, it } from 'vitest';
import {
  AttachmentIds,
  FileName,
  filePurposes,
  isBlockedFileName,
  maxUploadParts,
  PartUrlsInput,
  StartUploadInput,
  uploadPartSize,
} from './file.ts';

describe('isBlockedFileName', () => {
  it.each([
    'evil.exe',
    'evil.exe.',
    'evil.EXE ',
    'evil.exe:',
    'evil.exe?*"<>|',
    'evil.exe . . ',
    'evil.txt.exe',
    '.exe',
    'a.Lnk',
    'a.ps1',
    // surrogate pair の書式の文字
    'a.exe\u{E0001}',
    'a.exe.\u{E0001}\u{E0020}',
    // 表示されない書式の文字(Cf)
    'a.exe\u180E',
    'a.exe\u200B',
    'a.exe\u00AD',
    'a.exe\u200B.',
    'a.exe.\u00AD ',
    'a.exe \u180E. \u200B',
  ])('%j を拒否する', (name) => {
    expect(isBlockedFileName(name)).toBe(true);
  });

  it.each(['exe', 'a.exe.txt', '会議.pdf', 'a.exefile', 'noext.', ''])('%j は許可する', (name) => {
    expect(isBlockedFileName(name)).toBe(false);
  });
});

describe('FileName', () => {
  it('前後の空白を除いて、NFC にする', () => {
    expect(FileName.parse(' \u30AB\u3099イド.pdf ')).toBe('ガイド.pdf');
  });

  it('200 文字まで', () => {
    expect(FileName.safeParse('a'.repeat(200)).success).toBe(true);
    expect(FileName.safeParse('a'.repeat(201)).success).toBe(false);
  });

  it.each([
    '',
    '   ',
    '.',
    '..',
    'a/b',
    'a\\b',
    'a\nb',
    'a\u0000b',
    'a\u2028b',
    'a\u202Efdp.txt',
    'a\uD800b',
    'evil.exe',
  ])('%j を拒否する', (name) => {
    expect(FileName.safeParse(name).success).toBe(false);
  });

  it('拒否する拡張子は、理由を日本語で返す', () => {
    const result = FileName.safeParse('a.exe');
    expect(result.error?.issues[0]?.message).toBe('この種類のファイルは送信できません');
  });
});

describe('長い名前', () => {
  const dots = '.'.repeat(1_000_000);

  it.each([
    ['点の後に文字', `${dots}a`, false],
    ['拡張子の後に点', `a.exe${dots}`, true],
    ['結合文字の並び', `a${'\u0301\u0316'.repeat(500_000)}`, false],
  ])('%s でも、すぐに終わる', (_, name, blocked) => {
    const started = Date.now();

    expect(isBlockedFileName(name)).toBe(blocked);
    expect(FileName.safeParse(name).success).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('入力の上限', () => {
  const ids = Array.from(
    { length: 11 },
    (_, i) => `0190a000-0000-7000-8000-${i.toString(16).padStart(12, 'a')}`,
  );

  it('添付は 10 個までで、重複を拒否する', () => {
    const [first = ''] = ids;
    expect(AttachmentIds.safeParse(ids.slice(0, 10)).success).toBe(true);
    expect(AttachmentIds.safeParse(ids).success).toBe(false);
    expect(AttachmentIds.safeParse([first, first.toUpperCase()]).success).toBe(false);
  });

  it('送信の開始と、part の番号', () => {
    const start = (size: number) => StartUploadInput.safeParse({ fileName: 'a', size }).success;
    expect([start(0), start(filePurposes.file.maxBytes)]).toEqual([true, true]);
    expect([start(-1), start(filePurposes.file.maxBytes + 1), start(1.5)]).toEqual([
      false,
      false,
      false,
    ]);
    expect(maxUploadParts).toBe(128);
    expect(uploadPartSize).toBe(16 * 1024 * 1024);
    const parts = (partNumbers: number[]) => PartUrlsInput.safeParse({ partNumbers }).success;
    expect([parts([1]), parts([128])]).toEqual([true, true]);
    expect([parts([]), parts([0]), parts([129]), parts(Array<number>(11).fill(1))]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});
