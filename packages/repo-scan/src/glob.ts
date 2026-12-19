/** Tiny glob matcher: `**` any depth, `*` within a segment, `?` one char, `{a,b}` alternation. No dependencies. */
const cache = new Map<string, RegExp>();
const esc = (s: string) => s.replace(/[.+^$()|[\]\\]/g, '\\$&');

export function globToRegExp(g: string): RegExp {
  const hit = cache.get(g);
  if (hit) return hit;
  let r = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { r += '(?:.*/)?'; i += 2; } else { r += '.*'; i += 1; }
    } else if (c === '*') r += '[^/]*';
    else if (c === '?') r += '[^/]';
    else if (c === '{') {
      const j = g.indexOf('}', i);
      if (j < 0) { r += '\\{'; continue; }
      r += `(?:${g.slice(i + 1, j).split(',').map(esc).join('|')})`;
      i = j;
    } else r += esc(c);
  }
  const re = new RegExp(`^${r}$`);
  cache.set(g, re);
  return re;
}

export function matchesAny(globs: readonly string[] | undefined, path: string): boolean {
  return !!globs && globs.some((g) => globToRegExp(g).test(path));
}
