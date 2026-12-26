/** 現在時刻を返す関数。1 つの request や job の最初に 1 回だけ呼び、以後は ctx.now を使う */
export type Clock = () => Date;

export const systemClock: Clock = () => new Date();
