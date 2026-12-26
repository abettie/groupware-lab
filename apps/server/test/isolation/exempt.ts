// 分離テストの対象外にする API(access が public と system_admin のもの)。
// テナントを選べる公開 API を見落とさないよう、'METHOD /path' と対象外の理由を書く
const exempt: Record<string, string> = {
  // 1 つの API につき 1 行を、path の順に足す
};

export default exempt;
