/** 値を log と監査ログに残してはいけない項目の名前 */
export const sensitiveName =
  /password|passwd|secret|token|hash|cookie|session|credential|authorization|api_?key|body|content|answer|comment|subject|signature|url/i;
