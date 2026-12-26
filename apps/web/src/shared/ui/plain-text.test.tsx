import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderPage } from '../test/render.tsx';
import { PlainText } from './plain-text.tsx';

const hrefs = () => screen.queryAllByRole('link').map((link) => link.getAttribute('href'));

describe('PlainText', () => {
  it('HTML は文字のまま表示し、改行を保つ', () => {
    const text = '<img src=x onerror=alert(1)>\n2 行目';
    const { container } = renderPage(<PlainText>{text}</PlainText>);

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(text);
  });

  it.each([
    ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
    ['詳しくは https://example.com/a.', 'https://example.com/a'],
    ['(https://example.com/a)', 'https://example.com/a'],
    ['https://example.com/a_(b)', 'https://example.com/a_(b)'],
    ['https://example.com/a）', 'https://example.com/a'],
    ['「https://example.com/a」、。', 'https://example.com/a'],
    ['https://example.com/をご覧ください', 'https://example.com/'],
    ['"HTTP://example.com/a"', 'HTTP://example.com/a'],
  ])('%s の link', (text, href) => {
    renderPage(<PlainText>{text}</PlainText>);

    expect(hrefs()).toEqual([href]);
    const link = screen.getByRole('link');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'https://user@example.com/',
    'https://user:pass@example.com/',
    'https://',
    'https://.',
  ])('%s は link にしない', (text) => {
    const { container } = renderPage(<PlainText>{text}</PlainText>);

    expect(hrefs()).toEqual([]);
    expect(container.textContent).toContain(text);
  });

  it.each(['https://a'.repeat(1_100), `https://example.com/${')'.repeat(10_000)}`])(
    '長い入力でも遅くならない',
    (text) => {
      const start = performance.now();
      renderPage(<PlainText>{text}</PlainText>);

      expect(performance.now() - start).toBeLessThan(1_000);
    },
  );
});

describe('PlainText の link の制限', () => {
  it.each([
    'https://example.com%2F@example.org/',
    'https://%65xample.com/',
    'https://example%2Ecom',
  ])('host の部分に percent がある %s は link にしない', (text) => {
    renderPage(<PlainText>{text}</PlainText>);

    expect(hrefs()).toEqual([]);
  });

  it('path の percent は link にする', () => {
    renderPage(<PlainText>https://example.com/%E3%81%82?q=%20</PlainText>);

    expect(hrefs()).toEqual(['https://example.com/%E3%81%82?q=%20']);
  });

  it('link は 300 件までにする', () => {
    const text = 'https://example.com/a '.repeat(310);
    const { container } = renderPage(<PlainText>{text}</PlainText>);

    expect(container.querySelectorAll('a')).toHaveLength(300);
    expect(container.textContent).toContain(text);
  });
});
