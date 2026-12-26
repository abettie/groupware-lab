export type Viewport = 'mobile' | 'desktop';

const widths: Record<Viewport, number> = { mobile: 375, desktop: 1280 };

let width = widths.desktop;
const lists = new Set<{ query: MediaQueryList; matched: boolean }>();

function evaluate(media: string): boolean {
  const conditions = [...media.matchAll(/\((min|max)-width:\s*([\d.]+)(em|px)\)/g)];
  // 動きを減らす設定にして、Mantine の transition を待たずに確認できるようにする
  if (media.includes('prefers-reduced-motion')) return true;
  if (conditions.length === 0) return false;
  return conditions.every(([, kind, value, unit]) => {
    const limit = Number(value) * (unit === 'em' ? 16 : 1);
    return kind === 'min' ? width >= limit : width <= limit;
  });
}

export function matchMedia(media: string): MediaQueryList {
  const target = new EventTarget();
  const query: MediaQueryList = Object.assign(target, {
    media,
    matches: evaluate(media),
    onchange: null,
    // 古い API は、使う library が現れたら足す
    addListener: () => undefined,
    removeListener: () => undefined,
  });
  lists.add({ query, matched: query.matches });
  return query;
}

export function setViewport(viewport: Viewport): void {
  width = widths[viewport];
  for (const list of lists) {
    const matches = evaluate(list.query.media);
    if (matches === list.matched) continue;
    list.matched = matches;
    Object.assign(list.query, { matches });
    list.query.dispatchEvent(Object.assign(new Event('change'), { matches }));
  }
}

export function resetViewport(): void {
  setViewport('desktop');
  lists.clear();
}
