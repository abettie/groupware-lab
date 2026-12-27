import { Box, Text } from '@mantine/core';

/** ログインの前の画面で、テナントの画面と一目で見分けられるようにする */
export function SystemBanner() {
  return (
    <Box bg="grape.9" c="white" p="md" mb="md" style={{ borderRadius: 'var(--mantine-radius-sm)' }}>
      <Text fw={700}>groupware-lab システム管理</Text>
      <Text size="sm">運用者向けの画面です</Text>
    </Box>
  );
}
