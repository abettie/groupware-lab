export type TenantUnavailableReason =
  | 'not_found'
  | 'provisioning'
  | 'suspended'
  | 'schema_outdated'
  | 'identity_mismatch'
  | 'connection_failed';

/** テナントを使えない。message に接続先の情報を入れない */
export class TenantUnavailableError extends Error {
  override name = 'TenantUnavailableError';
  readonly reason: TenantUnavailableReason;

  constructor(reason: TenantUnavailableReason, options?: ErrorOptions) {
    super(`テナントを利用できません: ${reason}`, options);
    this.reason = reason;
  }
}
