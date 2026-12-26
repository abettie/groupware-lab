/** 未保存の確認を出さずに移る(session が切れた、ログアウトした)ときの、location の state */
export const forceLeaveState = { skipUnsavedGuard: true } as const;

export function skipsUnsavedGuard(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    'skipUnsavedGuard' in state &&
    state.skipUnsavedGuard === true
  );
}
