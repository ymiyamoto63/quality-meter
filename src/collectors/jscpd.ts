interface Place { name?: string; start?: number; end?: number }

/** ほかの場所と重複している行。キーはレポートに書かれたパス。 */
export function parseJscpd(json: string): Map<string, Set<number>> {
  const { duplicates } = JSON.parse(json) as { duplicates?: { firstFile?: Place; secondFile?: Place }[] };
  if (!Array.isArray(duplicates)) throw new Error('jscpd の JSON の形ではありません');
  const lines = new Map<string, Set<number>>();
  for (const { name, start, end } of duplicates.flatMap((d) => [d.firstFile ?? {}, d.secondFile ?? {}])) {
    if (name === undefined || start === undefined || end === undefined) throw new Error('重複の場所が書かれていません');
    const found = lines.get(name) ?? new Set();
    for (let line = start; line <= end; line++) found.add(line);
    lines.set(name, found);
  }
  return lines;
}
