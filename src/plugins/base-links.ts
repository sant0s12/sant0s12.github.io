import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';

/** Puts the base path in front of links from the root, wherever they come from: components, settings or posts. */
export function withBase(html: string, base: string): string {
  const root = base.replace(/\/+$/, '');
  if (!root) return html;
  const fix = (path: string) => (/^\/(?!\/)/.test(path) && path !== root && !path.startsWith(`${root}/`) ? root + path : path);
  return html
    .replace(/(<[a-z][^>]*?\s)(href|src|action|poster)="(\/[^"]*)"/gi, (_, before, name, path) => `${before}${name}="${fix(path)}"`)
    .replace(/(\ssrcset=")([^"]*)"/gi, (_, before, set: string) => `${before}${set.replace(/(^|,\s*)(\/[^\s,]*)/g, (_all, gap, path) => gap + fix(path))}"`);
}

export function baseLinks(base: string): AstroIntegration {
  return {
    name: 'base-links',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        if (!base.replace(/\/+$/, '')) return;
        const folder = fileURLToPath(dir);
        for (const name of await readdir(folder, { recursive: true })) {
          if (!name.endsWith('.html')) continue;
          const file = join(folder, name);
          let html = await readFile(file, 'utf8');
          // Tags can have several such attributes, and every round fixes one of them.
          for (let before = ''; before !== html; ) html = withBase((before = html), base);
          await writeFile(file, html);
        }
      },
    },
  };
}
