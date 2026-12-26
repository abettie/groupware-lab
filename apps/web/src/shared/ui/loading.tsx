import { Skeleton, Stack, VisuallyHidden } from '@mantine/core';

export function Loading({ variant }: { variant: 'list' | 'detail' }) {
  const heights = variant === 'list' ? [44, 44, 44] : [28, 16, 16, 120];
  return (
    <Stack role="status">
      <VisuallyHidden>読み込んでいます</VisuallyHidden>
      {heights.map((height, index) => (
        <Skeleton key={index} height={height} />
      ))}
    </Stack>
  );
}
