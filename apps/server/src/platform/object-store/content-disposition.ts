/** 必ずダウンロードとして渡す。filename は ASCII の代替名、filename* が本来の名前(RFC 6266) */
export function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^A-Za-z0-9._-]/gu, '_');
  // RFC 5987 の attr-char にない文字を、encodeURIComponent が残すので足す
  const encoded = encodeURIComponent(fileName.toWellFormed()).replace(
    /['()*!]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
