export function filterWords(value: string): string[] {
  return value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
}

export function searchText(...values: unknown[]): string {
  return values
    .filter((value) => value !== null && value !== undefined)
    .map((value) => String(value))
    .join(' ')
    .toLocaleLowerCase()
}

/** Return true when every non-empty whitespace-delimited query word is present. */
export function matchesAllFilterWords(text: string, query: string): boolean {
  const normalizedText = text.toLocaleLowerCase()
  return filterWords(query).every((word) => normalizedText.includes(word))
}
