/** アプリの中の path。`/` で始める */
export type AppPath = `/${string}`;

/** `/` で始まらない値と、ブラウザーが別の site の URL として読む `//host`、`/\host` を拒む */
export function safePath(path: AppPath): AppPath {
  // URL の中の tab と改行は、ブラウザーが取り除いてから読む
  if (!path.startsWith('/')) return '/';
  return /^\/[\t\n\r]*[/\\]/.test(path) ? '/' : path;
}
