/** Finds non-overlapping literal matches using the dashboard find rules. */
export function findOccurrences(
  text: string,
  query: string,
  caseSensitive: boolean
): number[] {
  if (!query) {
    return [];
  }

  const haystack = caseSensitive ? text : text.toLocaleLowerCase();
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  const indices: number[] = [];
  let searchStart = 0;

  while (searchStart <= haystack.length - needle.length) {
    const index = haystack.indexOf(needle, searchStart);
    if (index === -1) {
      break;
    }
    indices.push(index);
    searchStart = index + Math.max(1, needle.length);
  }

  return indices;
}
