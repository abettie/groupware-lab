// EventBridge への event の送信(docs/design/detail/tenant-admin.md 9 章)
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';

export interface EventSender {
  /** 作成待ちのテナントがあることを知らせる。event には何も入れない */
  requestProvisioning(signal: AbortSignal): Promise<void>;
}

export function createEventBridgeSender(options: {
  region: string;
  endpoint?: string | undefined;
}): EventSender {
  const { region, endpoint } = options;
  const client = new EventBridgeClient({
    region,
    ...(endpoint === undefined ? {} : { endpoint }),
    // 2 回送っても ops が待つだけなので、SDK でも 1 回だけ再試行する
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 5_000,
      requestTimeout: 10_000,
      // 指定しないと、超えても警告を出すだけで待ち続ける
      throwOnRequestTimeout: true,
    },
  });
  return {
    async requestProvisioning(signal) {
      // source と detail-type は、rule の pattern と worker の権限の条件に合わせる
      const result = await client.send(
        new PutEventsCommand({
          Entries: [
            { Source: 'groupware-lab', DetailType: 'tenant.provisioning_requested', Detail: '{}' },
          ],
        }),
        { abortSignal: signal },
      );
      if (result.FailedEntryCount !== 0) {
        throw Object.assign(new Error('event を送れませんでした'), {
          code: result.Entries?.[0]?.ErrorCode,
        });
      }
    },
  };
}
