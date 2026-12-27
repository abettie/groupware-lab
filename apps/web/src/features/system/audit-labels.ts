// 監査ログの値の表示。知らない操作、項目、値は、そのまま出す
import { controlAuditActions } from '@groupware-lab/contract/audit';
import type { SystemAuditLog } from '@groupware-lab/contract/system-audit';

const actorTypes: Record<SystemAuditLog['actorType'], string> = {
  system_admin: 'システム管理者',
  system: 'システム',
  ops: '運用者',
  anonymous: '未ログイン',
};

const targetTypes: Readonly<Record<string, string>> = {
  tenant: 'テナント',
  system_admin: 'システム管理者',
};

const detailKeys: Readonly<Record<string, string>> = {
  code: 'テナントコード',
  count: '件数',
  email: 'メールアドレス',
  failed: '失敗の有無',
  loginId: 'ログイン ID',
  migrated: '適用した件数',
  name: '名前',
  pending: '残りの件数',
  purpose: '用途',
  reason: '理由',
  seconds: '制限の秒数',
};

const detailValues: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  purpose: { initial: '初回の設定', reset: '再設定' },
  reason: { invalid_credentials: '認証の失敗', user_disabled: '無効な利用者' },
};

// constructor などで、object の継承した値を返さない
const lookup = <T>(table: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

export function actorLabel({ actorType, actorLoginId }: SystemAuditLog): string {
  const type = actorTypes[actorType];
  return actorLoginId === null ? type : `${type} ${actorLoginId}`;
}

export function actionLabel(action: string): string {
  return lookup<{ label: string }>(controlAuditActions, action)?.label ?? action;
}

export function targetLabel({ targetType, targetLabel, targetId }: SystemAuditLog): string {
  if (targetType === null) return '-';
  const type = lookup(targetTypes, targetType) ?? targetType;
  const name = targetLabel ?? targetId;
  return name === null ? type : `${type} ${name}`;
}

type DetailValue = SystemAuditLog['detail'][string];

function formatValue(key: string, value: DetailValue): string {
  if (value === null) return 'なし';
  if (typeof value === 'boolean') return value ? 'あり' : 'なし';
  if (Array.isArray(value)) return value.join('、');
  if (typeof value === 'object') {
    return `${formatValue(key, value.before)} → ${formatValue(key, value.after)}`;
  }
  const text = String(value);
  const table = lookup(detailValues, key);
  return (table && lookup(table, text)) ?? text;
}

export function detailLines(detail: SystemAuditLog['detail']): { key: string; text: string }[] {
  return Object.entries(detail).map(([key, value]) => ({
    key,
    text: `${lookup(detailKeys, key) ?? key}: ${formatValue(key, value)}`,
  }));
}
