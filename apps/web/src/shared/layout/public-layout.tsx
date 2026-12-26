import { Container } from '@mantine/core';
import { Outlet } from 'react-router';

/** ログインの前の画面 */
export function PublicLayout() {
  return (
    <Container component="main" size="xs" py="xl">
      <Outlet />
    </Container>
  );
}
