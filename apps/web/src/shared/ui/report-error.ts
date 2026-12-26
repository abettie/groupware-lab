/** 呼び出し元に返せない例外を、未捕捉の例外と同じ扱いで知らせる */
export function report(error: unknown): void {
  // reportError がない古いブラウザーもある
  if ('reportError' in globalThis && typeof globalThis.reportError === 'function') {
    globalThis.reportError(error);
  } else {
    console.error(error);
  }
}
