// Normalize the model's common grouped citations, preserving literal code,
// escaped brackets and Markdown links. Only convert standalone numeric groups.
const token =
  /\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|~~~[\s\S]*?(?:~~~|$)|\x60[^\x60\n]*\x60|\\\[|(?<![!\\])(?:\[([0-9０-９ ,，、\t]+)\]|【([0-9０-９ ,，、\t]+)】|［([0-9０-９ ,，、\t]+)］)(?!\()/g;

export function mapCitations(text: string, render: (id: number) => string) {
  return text.replace(token, (raw, a, b, c) => {
    const group = (a ?? b ?? c)?.normalize('NFKC').trim();
    if (!group || !/^\d+(?:\s*[,、]\s*\d+)*$/.test(group)) return raw;
    return group
      .split(/[,、]/)
      .map((s: string) => render(Number(s)))
      .join('');
  });
}

export function citationIds(text: string) {
  const ids: number[] = [];
  mapCitations(text, (id) => {
    ids.push(id);
    return '';
  });
  return ids;
}
