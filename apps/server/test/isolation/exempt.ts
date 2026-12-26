// 分離テストの対象外にする API(access が public と system_admin のもの)。
// テナントを選べる公開 API を見落とさないよう、'METHOD /path' と対象外の理由を書く
export default {} as Record<string, string>;
