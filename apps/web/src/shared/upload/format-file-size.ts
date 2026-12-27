const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/** 1,024 を単位にして、小数は 1 桁まで */
export function formatFileSize(bytes: number): string {
  let value = bytes;
  let unit = 0;
  // 丸めると 1024 になる値は、次の単位にする
  while (unit < units.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  return `${String(Math.round(value * 10) / 10)} ${units[unit] ?? 'B'}`;
}
