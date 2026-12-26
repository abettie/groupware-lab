import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error.ts';
import { renderPage } from '../test/render.tsx';
import { ErrorNotice } from './error-notice.tsx';

describe('ErrorNotice', () => {
  it.each([[null], [undefined]])('%s なら何も描画しない', (error) => {
    renderPage(<ErrorNotice error={error} />);

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('例外から文と問い合わせ番号を出し、再試行できる', async () => {
    const onRetry = vi.fn();
    const error = new ApiError({ status: 409, code: 'already_punched', requestId: 'req-9' });
    const { user } = renderPage(
      <ErrorNotice
        error={error}
        errorMessages={{ already_punched: '打刻済みです' }}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain('打刻済みです');
    expect(screen.getByRole('alert').textContent).toContain('req-9');
    await user.click(screen.getByRole('button', { name: '再試行' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
