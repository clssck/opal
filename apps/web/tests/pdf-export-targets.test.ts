import { describe, expect, it } from 'vitest'
import {
  buildExportHeadingIndex,
  exportHrefForSameNoteTarget,
  PDF_EXPORT_TOP_ID,
  splitExportTarget,
} from '../src/pdfExportTargets'

describe('PDF export target helpers', () => {
  it('maps headings by raw text and assigns unique stable ids', () => {
    const headings = buildExportHeadingIndex(['Intro?', 'Intro?', '100% Ready'])

    expect(headings.ids).toEqual(['intro', 'intro-2', '100-ready'])
    expect(headings.byText.get('intro?')).toBe('intro')
    expect(headings.byText.get('100% ready')).toBe('100-ready')
    expect(headings.bySlug.get('intro')).toBe('intro')
  })

  it('splits same-note heading targets and tolerates malformed escapes', () => {
    expect(splitExportTarget('Note#Hello%20World')).toEqual({
      path: 'Note',
      heading: 'Hello World',
    })
    expect(splitExportTarget('#100%')).toEqual({ path: '', heading: '100%' })
  })

  it('rewrites only links that target the current note', () => {
    const headings = buildExportHeadingIndex(['Details'])
    const resolvePath = (targetPath: string): string | null => {
      if (targetPath === 'Note') return 'Folder/Note.md'
      if (targetPath === 'Other') return 'Other.md'
      return null
    }

    expect(exportHrefForSameNoteTarget('#Details', headings, 'Folder/Note.md', resolvePath)).toBe(
      '#details',
    )
    expect(
      exportHrefForSameNoteTarget('Note#Details', headings, 'Folder/Note.md', resolvePath),
    ).toBe('#details')
    expect(exportHrefForSameNoteTarget('Note', headings, 'Folder/Note.md', resolvePath)).toBe(
      `#${PDF_EXPORT_TOP_ID}`,
    )
    expect(
      exportHrefForSameNoteTarget('Other#Details', headings, 'Folder/Note.md', resolvePath),
    ).toBe(null)
  })
})
