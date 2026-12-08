import { describe, expect, it } from 'vitest'
import { matchesAllFilterWords } from '../filtering'

describe('Narrative table filtering', () => {
  it('matches every whitespace-delimited word case-insensitively', () => {
    expect(matchesAllFilterWords('SEC EDGAR filing for NVDA', 'edgar nvda')).toBe(true)
    expect(matchesAllFilterWords('SEC EDGAR filing for AMD', 'edgar nvda')).toBe(false)
    expect(matchesAllFilterWords('NVDA filing from another source', 'edgar nvda')).toBe(false)
  })

  it('ignores empty and whitespace-only queries', () => {
    expect(matchesAllFilterWords('any row', '')).toBe(true)
    expect(matchesAllFilterWords('any row', '   ')).toBe(true)
    expect(matchesAllFilterWords('EDGAR NVDA', '  edgar   nvda  ')).toBe(true)
  })
})
