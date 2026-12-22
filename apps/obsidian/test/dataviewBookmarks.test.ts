import { evaluate, parseDql } from '@opal/core/dataview'
import { parseDataviewPage } from '@opal/core/metadata'
import { expect, it } from 'bun:test'
import type { App } from 'obsidian'
import { DataviewBookmarks } from '../src/dataviewBookmarks'

it('tracks nested file bookmarks, including replacements and plugin shutdown', () => {
  const file = { type: 'file', path: 'One.md' }
  const bookmarks = {
    instance: {
      items: [
        { type: 'folder', path: 'Inbox' },
        { type: 'group', items: [{ type: 'group', items: [file, file] }] },
      ],
    },
  }
  const plugins: { bookmarks?: typeof bookmarks } = { bookmarks }
  const stars = new DataviewBookmarks({ internalPlugins: { plugins } } as unknown as App)
  const pages = [parseDataviewPage('One.md', ''), parseDataviewPage('Inbox/Two.md', '')]
  const query = parseDql('LIST WITHOUT ID file.name WHERE file.starred')
  const before = stars.apply(pages)
  expect(evaluate(query, before)).toEqual({ kind: 'list', items: ['One'] })
  expect(stars.update()).toBe(false)
  file.path = 'Inbox/Two.md'
  expect(stars.update()).toBe(true)
  expect(evaluate(query, stars.apply(pages))).toEqual({ kind: 'list', items: ['Two'] })
  delete plugins.bookmarks
  expect(stars.update()).toBe(true)
  expect(evaluate(query, stars.apply(pages))).toEqual({ kind: 'list', items: [] })
  expect(evaluate(query, before)).toEqual({ kind: 'list', items: ['One'] })
})
