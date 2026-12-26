import { TenantCode } from '@groupware-lab/contract/auth';

const key = 'groupware-lab:tenant-code';

// 保存を禁止したブラウザーでは例外になる。使えなくてもログインは続ける
export function loadTenantCode(): string {
  try {
    const parsed = TenantCode.safeParse(window.localStorage.getItem(key));
    return parsed.success ? parsed.data : '';
  } catch {
    return '';
  }
}

export function saveTenantCode(code: string): void {
  try {
    window.localStorage.setItem(key, code);
  } catch {
    // 次の入力が省けないだけ
  }
}
