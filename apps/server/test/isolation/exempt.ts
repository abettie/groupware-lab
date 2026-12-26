// 分離テストの対象外にする API(access が public と system_admin のもの)。
// テナントを選べる公開 API を見落とさないよう、'METHOD /path' と対象外の理由を書く
const exempt: Record<string, string> = {
  // 1 つの API につき 1 行を、path の順に足す
  'POST /api/auth/login':
    '認証の前に、テナントコードで接続先を選ぶ。別のテナントに入れないことは test/db/auth.test.ts で確かめる',
};

export default exempt;
