import { Anchor, Group, Stack, Title } from '@mantine/core';
import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import classes from './page.module.css';
import { safePath, type AppPath } from './safe-path.ts';

export interface PageProps {
  title: string;
  backTo?: { to: AppPath; label: string };
  actions?: ReactNode;
  children: ReactNode;
}

export function Page({ title, backTo, actions, children }: PageProps) {
  useEffect(() => {
    document.title = `${title} | groupware-lab`;
  }, [title]);

  return (
    <Stack>
      {backTo && (
        <Anchor component={Link} to={safePath(backTo.to)} className={classes.back}>
          ← {backTo.label}
        </Anchor>
      )}
      <Group justify="space-between" align="center">
        <Title order={1} size="h2" className={classes.title}>
          {title}
        </Title>
        {actions && <Group>{actions}</Group>}
      </Group>
      {children}
    </Stack>
  );
}
