// Draft checks and the final write must agree on short names, aliases and anchors.
export const linksOf = (s: string): string[] =>
  [...s.matchAll(/\[\[([^\]\n]+)\]\]/g)]
    .map((m) => m[1].split('|')[0].split('#')[0].trim())
    .filter(Boolean);

export function wikiTargets(paths: string[]) {
  const index = new Map<string, string[]>();
  for (const path of paths) {
    const full = path.replace(/\.md$/, '');
    for (const key of new Set([full, full.slice(5), full.split('/').at(-1)!])) {
      const list = index.get(key) ?? [];
      list.push(path);
      index.set(key, list);
    }
  }
  return (target: string) => index.get(target.replace(/\.md$/, '')) ?? [];
}
