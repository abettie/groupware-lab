import { z } from 'zod';

/** ASCII の 1 件のメールアドレス(platform/mail が受け付ける形)。長さの上限を先に確かめる */
export const Email = z.string().trim().max(254, { abort: true }).check(z.email());
