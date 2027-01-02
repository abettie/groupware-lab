import { z } from 'zod';

/** 電話番号(内線を含む)。数字と + - ( ) 空白の 30 文字まで。長さの上限を先に確かめる */
export const PhoneNumber = z
  .string()
  .max(120, { abort: true })
  .trim()
  .min(1)
  .max(30)
  .regex(/^[0-9+() -]+$/);
