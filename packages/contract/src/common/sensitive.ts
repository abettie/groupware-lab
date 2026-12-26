// 値を log と監査ログに残してはいけない項目の名前

/** 名前の一部に含まれれば該当する。ほかの単語と紛れないもの */
const anywhere =
  /password|passwd|secret|token|cookie|session|credential|authorization|api_?key|signature/i;
/** 語として現れれば該当する。hourly の url のような、単語の一部には合わせない */
const word = /^(pwd|jwt|otp|dsn|url|title|hash(es)?|body|bodies|content|answer|comment|subject)s?$/;

/** camelCase と snake_case の語に分ける */
const words = (name: string) =>
  name
    // URLs の s を、次の語の始まりにしない
    .replace(/([A-Z]{2,})s(?![a-z])/g, '$1S')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/);

export const sensitiveName = {
  test: (name: string): boolean => anywhere.test(name) || words(name).some((w) => word.test(w)),
};
