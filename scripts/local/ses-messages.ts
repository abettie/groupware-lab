// Floci が受け付けたメールの一覧(GET /_aws/ses)
export interface SentMail {
  Source: string;
  Destination: { ToAddresses?: string[] };
  Subject: string;
  Body: { text_part: string | null };
  Timestamp: string;
}

export async function fetchSentMails(endpoint: string): Promise<SentMail[]> {
  const response = await fetch(`${endpoint}/_aws/ses`, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`メールの一覧を取得できません: ${String(response.status)}`);
  return ((await response.json()) as { messages: SentMail[] }).messages;
}
