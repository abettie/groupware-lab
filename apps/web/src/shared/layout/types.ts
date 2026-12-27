import type { Permission } from '@groupware-lab/contract/common/permission';
import type { RouteObject } from 'react-router';
import type { AppPath } from '../ui/index.ts';

/** この順にメニューに表示する */
export const menuSections = [
  { id: 'schedule', label: '予定・設備' },
  { id: 'communication', label: 'コミュニケーション' },
  { id: 'sharing', label: '情報共有' },
  { id: 'attendance', label: '勤怠' },
  { id: 'me', label: '自分' },
  { id: 'admin', label: '管理' },
  { id: 'system', label: 'システム管理' },
] as const;

export type MenuSection = (typeof menuSections)[number]['id'];

export interface MenuItem {
  section: MenuSection;
  label: string;
  to: AppPath;
  /** この権限がある人にだけ出す。null は、ログインしていれば使える */
  permission: Permission | null;
}

export interface FeatureDefinition {
  /** 画面を置く枠。省略すると tenant。public には menu を出さない */
  layout?: 'tenant' | 'system' | 'public';
  routes: RouteObject[];
  menu: MenuItem[];
}
