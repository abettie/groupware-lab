import { Anchor } from '@mantine/core';
import type { ReactNode } from 'react';
import classes from './plain-text.module.css';

// URL に使える ASCII の文字に限るため、直後の日本語は含まれない。繰り返しは 1 つだけにして遅くならないようにする
const URL_PATTERN = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const TRAILING = new Set(['.', ',', ':', ';', '!', '?', "'"]);

const count = (text: string, char: string) => text.split(char).length - 1;

/** 末尾の句読点と、対応する開きのない括弧を除く */
function trimUrl(candidate: string): string {
  const unmatched: Record<string, number> = {
    ')': count(candidate, ')') - count(candidate, '('),
    ']': count(candidate, ']') - count(candidate, '['),
  };
  let end = candidate.length;
  while (end > 0) {
    const last = candidate.charAt(end - 1);
    const extra = unmatched[last] ?? 0;
    if (extra > 0) unmatched[last] = extra - 1;
    else if (!TRAILING.has(last)) break;
    end -= 1;
  }
  return candidate.slice(0, end);
}

// 1 つの本文で作る link の数。多すぎると描画が遅くなる
const MAX_LINKS = 300;

function isLinkable(url: string): boolean {
  // percent encoding した host は、表示と違う先に見せかけられる
  const authority = url.slice(url.indexOf('//') + 2).split(/[/?#]/, 1)[0];
  if (authority?.includes('%')) return false;
  if (!URL.canParse(url)) return false;
  const { protocol, username, password } = new URL(url);
  // userinfo は、別の host に見せかけるために使われる
  return (protocol === 'http:' || protocol === 'https:') && username === '' && password === '';
}

function linkify(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let done = 0;
  let links = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    if (links === MAX_LINKS) break;
    const url = trimUrl(match[0]);
    if (!isLinkable(url)) continue;
    links += 1;
    nodes.push(
      text.slice(done, match.index),
      <Anchor key={match.index} href={url} target="_blank" rel="noopener noreferrer" inherit>
        {url}
      </Anchor>,
    );
    done = match.index + url.length;
  }
  nodes.push(text.slice(done));
  return nodes;
}

export function PlainText({ children }: { children: string }) {
  return <div className={classes.text}>{linkify(children)}</div>;
}
