import { useMediaQuery } from '@mantine/hooks';

export function useIsMobile(): boolean {
  // 最初の描画で幅を読み、PC の表示が一瞬出ないようにする
  return useMediaQuery('(max-width: 47.99em)', false, { getInitialValueInEffect: false });
}
