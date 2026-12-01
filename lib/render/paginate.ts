export type MeasuredBlock = { height: number; keepWithNext: boolean };

/**
 * Packs blocks into pages greedily and returns the block indices on each page. A `keepWithNext` block
 * (a section header) moves with the block after it; a block taller than a page gets a page of its own.
 */
export function paginate(blocks: MeasuredBlock[], capacity: { first: number; rest: number }): number[][] {
  const pages: number[][] = [];
  let current: number[] = [];
  let used = 0;
  const room = () => (pages.length === 0 ? capacity.first : capacity.rest);

  for (let i = 0; i < blocks.length; ) {
    let end = i;
    while (blocks[end]!.keepWithNext && end + 1 < blocks.length) end++;
    const group = Array.from({ length: end - i + 1 }, (_, k) => i + k);
    const height = group.reduce((sum, k) => sum + blocks[k]!.height, 0);
    if (current.length > 0 && used + height > room()) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(...group);
    used += height;
    i = end + 1;
  }
  if (current.length > 0) pages.push(current);
  return pages;
}
