/**
 * 取得の URL を新しい tab で開く。attachment の応答なら tab はすぐに閉じ、ファイルが保存される。
 * 今の tab を移すと、入力中なら離れる確認が出て、S3 が失敗を返すと画面が失われる。
 * 開けないと分かるときは false。
 */
export function openDownload(url: string): boolean {
  // 押してから時間が経つと、popup として黙って止められる
  if ('userActivation' in navigator && !navigator.userActivation.isActive) return false;
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.click();
  return true;
}
