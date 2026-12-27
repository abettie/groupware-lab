import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

/** メールのリンクの `#` より後ろを読み、すぐに URL から消す */
export function useLinkHash(): string {
  const { hash, pathname } = useLocation();
  const navigate = useNavigate();
  // リンクの値は memory だけに持つ。同じ tab で別のリンクを開くと、入れ替わる
  const [received, setReceived] = useState(hash);
  if (hash !== '' && hash !== received) setReceived(hash);
  useEffect(() => {
    // URL と履歴に残さない
    if (hash !== '') void navigate(pathname, { replace: true });
  }, [hash, pathname, navigate]);
  return received;
}
