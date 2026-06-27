const TOKEN_RE = /[\p{L}\p{N}_]+/gu

export function ftsQueryTerms(query: string): string[] {
  const terms: string[] = []
  TOKEN_RE.lastIndex = 0
  for (let m = TOKEN_RE.exec(query); m; m = TOKEN_RE.exec(query)) {
    terms.push(m[0].toLowerCase())
  }
  return terms
}

export function ftsMatchQuery(query: string): string {
  return ftsQueryTerms(query)
    .map((term) => `"${term.replace(/"/g, '""')}"*`)
    .join(' ')
}
