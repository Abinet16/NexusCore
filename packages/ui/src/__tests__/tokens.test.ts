import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { antdTheme } from '../theme';
import { tokens } from '../tokens';

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

describe('design tokens', () => {
  it('theme.css mirrors every color and radius token', () => {
    const css = readFileSync(join(__dirname, '..', 'theme.css'), 'utf8');
    for (const [name, value] of Object.entries(tokens.color)) {
      expect(css).toContain(`--color-${kebab(name)}: ${value};`);
    }
    for (const [name, value] of Object.entries(tokens.radius)) {
      expect(css).toContain(`--radius-${name}: ${value}px;`);
    }
  });

  it('feeds the Ant Design theme', () => {
    expect(antdTheme.token?.colorPrimary).toBe(tokens.color.brand);
    expect(antdTheme.token?.borderRadius).toBe(tokens.radius.md);
  });
});
