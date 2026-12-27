// 分離テストの対象外にする API(access が public と system_admin のもの)。
// テナントを選べる公開 API を見落とさないよう、'METHOD /path' と対象外の理由を書く
const exempt: Record<string, string> = {
  // 1 つの API につき 1 行を、path の順に足す
  'POST /api/auth/login':
    '認証の前に、テナントコードで接続先を選ぶ。別のテナントに入れないことは test/db/auth.test.ts で確かめる',
  'POST /api/auth/password/forgot':
    '認証の前に、テナントコードで接続先を選ぶ。応答はテナントとユーザーの有無によらず同じで、データを返さない',
  'POST /api/auth/password/set':
    '認証の前に、テナントコードで接続先を選ぶ。そのテナントにない token は使えないことを test/db/password-set.test.ts で確かめる',
  'POST /api/system/auth/login': '共通 DB だけを使う。テナントの DB に接続しない',
  'POST /api/system/auth/logout': '共通 DB だけを使う。テナントの DB に接続しない',
  'POST /api/system/auth/password/set': '共通 DB だけを使う。テナントの DB に接続しない',
  'GET /api/system/me': '共通 DB だけを使う。テナントの DB に接続しない',
  'GET /api/system/audit-logs': '共通 DB だけを使う。テナントの DB に接続しない',
  'GET /api/system/tenants': '共通 DB だけを使う。テナントの DB に接続しない',
  'POST /api/system/tenants': '共通 DB だけを使う。テナントの DB に接続しない',
  'POST /api/system/tenants/:tenantId/suspend':
    '共通 DB だけを使う。システム管理者は、どのテナントも停止できる',
  'POST /api/system/tenants/:tenantId/resume':
    '共通 DB だけを使う。システム管理者は、どのテナントも再開できる',
};

export default exempt;
