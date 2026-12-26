import { NavLink } from '@mantine/core';
import { Link, useMatch } from 'react-router';
import classes from './app-layout.module.css';
import { menuSections, type MenuItem } from './types.ts';

interface Props {
  items: readonly MenuItem[];
  onSelect?: (to: string) => void;
}

function MenuLink({ item, onSelect }: { item: MenuItem; onSelect?: (to: string) => void }) {
  // 子の path でも現在地とする。`/` はすべての path の親なので、完全一致にする
  const current = useMatch({ path: item.to, end: item.to === '/' }) !== null;
  return (
    <NavLink
      component={Link}
      to={item.to}
      label={item.label}
      active={current}
      {...(current && { 'aria-current': 'page' as const })}
      onClick={() => onSelect?.(item.to)}
    />
  );
}

export function Menu({ items, onSelect }: Props) {
  return (
    <nav aria-label="メニュー">
      {menuSections.map((section) => {
        const links = items.filter((item) => item.section === section.id);
        if (links.length === 0) return null;
        return (
          <div key={section.id}>
            <h2 id={`menu-${section.id}`} className={classes.section}>
              {section.label}
            </h2>
            <ul aria-labelledby={`menu-${section.id}`} className={classes.menuList}>
              {links.map((item) => (
                <li key={item.to}>
                  <MenuLink item={item} {...(onSelect && { onSelect })} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
