export interface SyntheticMetadataOptions {
  noteCount: number
}

export interface SyntheticMetadataNote {
  path: string
  content: string
}

export interface SyntheticMetadataFixture {
  notes: SyntheticMetadataNote[]
  counts: {
    notes: number
    headings: number
    links: number
    tags: number
    tasks: number
  }
}

/** Builds deterministic markdown notes with exact metadata cardinalities. */
export function syntheticMetadataFixture({
  noteCount,
}: SyntheticMetadataOptions): SyntheticMetadataFixture {
  if (!Number.isInteger(noteCount) || noteCount < 0) {
    throw new RangeError('noteCount must be a non-negative integer')
  }

  const width = Math.max(1, String(Math.max(0, noteCount - 1)).length)
  const noteId = (index: number): string => String(index).padStart(width, '0')
  const notes = Array.from({ length: noteCount }, (_, index) => {
    const id = noteId(index)
    const next = noteId((index + 1) % noteCount)
    const related = noteId((index + 7) % noteCount)
    const far = noteId((index + 13) % noteCount)
    const bucket = String(index % 32).padStart(2, '0')
    return {
      path: `notes/n-${id}.md`,
      content: `---\ntitle: Note ${id}\ntags:\n  - synthetic\n  - bucket/${bucket}\nrank: ${index}\n---\n# Note ${id}\n\nLinks: [[n-${next}]] [[n-${related}|Related]] [far](n-${far}.md)\nscore:: ${index % 100}\n\n- [ ] Review note ${id} 📅 2026-01-01\n- [x] Archive note ${id} ✅ 2026-01-02\n`,
    }
  })

  return {
    notes,
    counts: {
      notes: noteCount,
      headings: noteCount,
      links: noteCount * 3,
      tags: noteCount * 2,
      tasks: noteCount * 2,
    },
  }
}
