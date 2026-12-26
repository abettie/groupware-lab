import { screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderPage } from '../test/render.tsx';
import type { Viewport } from '../test/viewport.ts';
import { DateField } from './date-field.tsx';
import { DateTimeField } from './date-time-field.tsx';
import { MonthField } from './month-field.tsx';

function Host({
  kind,
  initial = null,
  onChange,
}: {
  kind: 'date' | 'datetime' | 'month';
  initial?: string | null;
  onChange: (value: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const props = {
    label: '開始',
    value,
    onChange: (next: string | null) => {
      setValue(next);
      onChange(next);
    },
  };
  if (kind === 'date') return <DateField {...props} />;
  if (kind === 'month') return <MonthField {...props} />;
  return <DateTimeField {...props} />;
}

const button = () => screen.getByRole('button', { name: '開始' });
const spin = (name: string) => screen.getByRole<HTMLInputElement>('spinbutton', { name });

describe.each(['Asia/Tokyo', 'America/New_York'])('日時の入力欄(TZ=%s)', (zone) => {
  beforeEach(() => {
    vi.stubEnv('TZ', zone);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each<Viewport>(['desktop', 'mobile'])('日付を選ぶ(%s)', async (viewport) => {
    const onChange = vi.fn();
    const { user } = renderPage(<Host kind="date" initial="2026-12-26" onChange={onChange} />, {
      viewport,
    });
    expect(button().textContent).toBe('2026/12/26(土)');

    await user.click(button());
    expect(await screen.findByRole('button', { name: '前の月' })).toBeDefined();
    await user.click(screen.getByRole('button', { name: '2026/12/28(月)' }));

    expect(onChange).toHaveBeenLastCalledWith('2026-12-28');
    await waitFor(() => {
      expect(document.activeElement).toBe(button());
    });
  });

  it('カレンダーの見出しは、表示中の年月を名前にする', async () => {
    const { user } = renderPage(<Host kind="date" initial="2026-12-26" onChange={vi.fn()} />);

    await user.click(button());

    expect(await screen.findByRole('button', { name: '2026年12月' })).toBeDefined();
  });

  it('スマートフォンのカレンダーは、項目の名前の dialog にする', async () => {
    const { user } = renderPage(<Host kind="month" onChange={vi.fn()} />, { viewport: 'mobile' });

    await user.click(button());

    const dialog = await screen.findByRole('dialog', { name: '開始' });
    expect(within(dialog).getByRole('button', { name: '閉じる' })).toBeDefined();
  });

  it('日時は日本時間で表示し、UTC で返す', async () => {
    const onChange = vi.fn();
    const { user } = renderPage(
      <Host kind="datetime" initial="2026-12-26T16:30:00.000Z" onChange={onChange} />,
    );
    expect(button().textContent).toBe('2026/12/27(日)');
    expect([spin('開始の時').value, spin('開始の分').value]).toEqual(['01', '30']);

    await user.clear(spin('開始の時'));
    await user.type(spin('開始の時'), '09');
    await waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith('2026-12-27T00:30:00.000Z');
    });
  });

  it('分を消している間は値を変えず、離れると直前の表示に戻す', async () => {
    const onChange = vi.fn();
    const { user } = renderPage(
      <Host kind="datetime" initial="2026-12-26T01:15:00.000Z" onChange={onChange} />,
    );

    await user.click(spin('開始の分'));
    await user.keyboard('{Backspace}');
    expect([spin('開始の時').value, spin('開始の分').value]).toEqual(['10', '']);
    expect(onChange).not.toHaveBeenCalled();

    await user.click(document.body);
    expect([spin('開始の時').value, spin('開始の分').value]).toEqual(['10', '15']);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('消してから打ち直せる', async () => {
    const onChange = vi.fn();
    const { user } = renderPage(
      <Host kind="datetime" initial="2026-12-26T01:15:00.000Z" onChange={onChange} />,
    );

    await user.click(spin('開始の分'));
    await user.keyboard('{Backspace}45');

    expect(onChange).toHaveBeenLastCalledWith('2026-12-26T01:45:00.000Z');
    await user.click(spin('開始の時'));
    await user.keyboard('{Backspace}23');
    await user.click(document.body);
    expect(onChange).toHaveBeenLastCalledWith('2026-12-26T14:45:00.000Z');
    expect([spin('開始の時').value, spin('開始の分').value]).toEqual(['23', '45']);
  });

  it('日付を選ぶまで時刻は入力できず、選ぶと 0:00 になる', async () => {
    const onChange = vi.fn();
    const { user } = renderPage(<Host kind="datetime" onChange={onChange} />);
    expect(spin('開始の時').disabled).toBe(true);

    await user.click(button());
    // 開く月は今日なので、表示されている日から 1 つを選ぶ
    const day = (await screen.findAllByRole('button', { name: /\/15\(.\)$/ }))[0];
    if (!day) throw new Error('日がありません');
    await user.click(day);

    const ymd = day.getAttribute('aria-label')?.slice(0, 10).replaceAll('/', '-') ?? '';
    expect(onChange).toHaveBeenLastCalledWith(
      new Date(Date.parse(`${ymd}T00:00:00+09:00`)).toISOString(),
    );
    expect(spin('開始の時').value).toBe('00');
  });

  it('年月を選ぶ', async () => {
    const onChange = vi.fn();
    const { user } = renderPage(<Host kind="month" initial="2026-12" onChange={onChange} />);
    expect(button().textContent).toBe('2026年12月');

    await user.click(button());
    await user.click(await screen.findByRole('button', { name: '2026年3月' }));

    expect(onChange).toHaveBeenLastCalledWith('2026-03');
  });
});
