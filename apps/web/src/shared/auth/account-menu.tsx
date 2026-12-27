import { Button, Menu, Text } from '@mantine/core';
import { useRef, useState } from 'react';
import { notifyError, useIsMobile } from '../ui/index.ts';

export interface AccountMenuProps {
  name: string;
  /** name がログイン ID でないときに、並べて出す */
  loginId?: string;
  logout: () => Promise<void>;
  /** ログアウトできた後の移動 */
  onLoggedOut: () => Promise<void>;
  /** 濃い色のヘッダーに置く */
  onDark?: boolean;
}

export function AccountMenu({
  name,
  loginId,
  logout,
  onLoggedOut,
  onDark = false,
}: AccountMenuProps) {
  const isMobile = useIsMobile();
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
    await onLoggedOut();
  };

  return (
    <Menu position="bottom-end" width="16rem">
      <Menu.Target>
        <Button
          // hover でも文字が読めるように、薄い背景に濃い文字にする
          variant={onDark ? 'white' : 'light'}
          color="gray"
          c="gray.9"
          loading={pending}
          miw="2.75rem"
          maw="14rem"
          {...(isMobile && { px: 0, 'aria-label': `自分のメニュー（${name}）` })}
        >
          {/* 幅の狭い画面では、1 文字目だけを出す */}
          {isMobile ? (
            Array.from(name)[0]
          ) : (
            <Text span truncate>
              {name}
            </Text>
          )}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>
          <Text c="dark" style={{ overflowWrap: 'anywhere' }}>
            {name}
          </Text>
          {loginId !== undefined && (
            <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
              {loginId}
            </Text>
          )}
        </Menu.Label>
        <Menu.Item onClick={() => void submit()}>ログアウト</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
