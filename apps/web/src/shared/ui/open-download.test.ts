import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDownload } from './open-download.ts';

const activate = (isActive: boolean) => {
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { isActive } });
};

function spyClick() {
  const clicked: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this);
  });
  return clicked;
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'userActivation');
});

describe('openDownload', () => {
  it('opener と referrer を渡さずに、新しい tab で開く。link は残さない', () => {
    const clicked = spyClick();
    activate(true);

    expect(openDownload('https://s3.example/o?sig=1')).toBe(true);
    expect(clicked.map(({ href, target, rel }) => [href, target, rel])).toEqual([
      ['https://s3.example/o?sig=1', '_blank', 'noopener noreferrer'],
    ]);
    expect(document.querySelector('a')).toBeNull();
  });

  it('押してから時間が経っていれば、開かずに false', () => {
    const clicked = spyClick();
    activate(false);

    expect(openDownload('https://s3.example/o')).toBe(false);
    expect(clicked).toHaveLength(0);
  });
});
