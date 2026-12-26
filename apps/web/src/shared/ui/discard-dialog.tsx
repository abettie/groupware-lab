import { Button, Group, Modal, Text } from '@mantine/core';

interface Props {
  opened: boolean;
  onKeep: () => void;
  onDiscard: () => void;
}

export function DiscardDialog({ opened, onKeep, onDiscard }: Props) {
  return (
    <Modal
      opened={opened}
      onClose={onKeep}
      title="入力中の内容を破棄しますか"
      centered
      // 入力の dialog より手前に出す
      zIndex={300}
    >
      <Text mb="md">保存していない変更は失われます。</Text>
      <Group justify="flex-end">
        <Button variant="default" data-autofocus onClick={onKeep}>
          入力を続ける
        </Button>
        <Button color="red" onClick={onDiscard}>
          破棄する
        </Button>
      </Group>
    </Modal>
  );
}
