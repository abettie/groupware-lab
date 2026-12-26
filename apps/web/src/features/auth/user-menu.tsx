import type { MeOutput } from '@groupware-lab/contract/auth';
import { Button, Menu, Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { notifyError, useIsMobile } from '../../shared/ui/index.ts';
import { logout } from './api.ts';
import { leaveToLogin } from './leave-to-login.ts';

export function UserMenu({ user }: { user: MeOutput['user'] }) {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  // state の反映を待たずに、2 回目を止める
  const sending = useRef(false);

  const submit = async () => {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    try {
      await logout();
    } catch (error) {
      sending.current = false;
      setPending(false);
      notifyError(error);
      return;
    }
    await leaveToLogin(navigate, client);
  };

  return (
    <Menu position="bottom-end" width="16rem">
      <Menu.Target>
        <Button
          // hover でも文字が読めるように、薄い背景に濃い文字にする
          variant="light"
          color="gray"
          c="gray.9"
          loading={pending}
          miw="2.75rem"
          maw="14rem"
          {...(isMobile && { px: 0, 'aria-label': `自分のメニュー（${user.displayName}）` })}
        >
          {/* 幅の狭い画面では、氏名の 1 文字目だけを出す */}
          {isMobile ? (
            Array.from(user.displayName)[0]
          ) : (
            <Text span truncate>
              {user.displayName}
            </Text>
          )}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>
          <Text c="dark" style={{ overflowWrap: 'anywhere' }}>
            {user.displayName}
          </Text>
          <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
            {user.loginId}
          </Text>
        </Menu.Label>
        <Menu.Item onClick={() => void submit()}>ログアウト</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
