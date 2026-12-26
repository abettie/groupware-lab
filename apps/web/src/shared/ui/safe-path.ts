/** アプリの中の path。`/` で始める */
export type AppPath = `/${string}`;

/** `//host` と `/\host` は、ブラウザーが別の site の URL として読む */
export function safePath(path: AppPath): AppPath {
  // URL の中の tab と改行は、ブラウザーが取り除いてから読む
  return /^\/[\t\n\r]*[/\\]/.test(path) ? '/' : path;
}
