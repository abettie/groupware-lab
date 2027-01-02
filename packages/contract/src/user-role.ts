import { z } from 'zod';
import { assignableRoles } from './common/permission.ts';

const roles = z.array(z.enum(assignableRoles)).max(assignableRoles.length);

/** ロールをまとめて置き換える。version は、対象のユーザーのもの */
export const ReplaceRolesInput = z.strictObject({ roles, version: z.int32().positive() });
export type ReplaceRolesInput = z.infer<typeof ReplaceRolesInput>;

export const RolesOutput = z.object({ roles, version: z.int().positive() });
export type RolesOutput = z.infer<typeof RolesOutput>;
