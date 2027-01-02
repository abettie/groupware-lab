// 管理者の操作で送るメールの回数の制限(docs/design/detail/user-admin.md 6 章)

export const sendLimits = {
  windowMs: 60 * 60 * 1000,
  /** 登録、メールアドレスの変更、送信の合計 */
  perUser: 5,
  perTenant: 100,
} as const;
