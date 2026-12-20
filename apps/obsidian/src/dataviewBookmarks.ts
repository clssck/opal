import type { DvPage } from '@opal/core/dataview'
import type { App } from 'obsidian'

// The optional core Bookmarks plugin has no public query API. Only file
// entries are stars; bookmarking a folder does not star its descendants.
type Bookmark = { type: string; path?: string; items?: Bookmark[] }
type BookmarkHost = App & {
  internalPlugins?: {
    plugins?: { bookmarks?: { instance?: { items?: Bookmark[] } } }
  }
}

export class DataviewBookmarks {
  private paths = new Set<string>()

  constructor(private readonly app: BookmarkHost) {
    this.update()
  }

  update(): boolean {
    const items = this.app.internalPlugins?.plugins?.bookmarks?.instance?.items
    if (!items?.length && !this.paths.size) return false
    const paths = new Set<string>()
    function collect(entries: Bookmark[]): void {
      for (const entry of entries) {
        if (entry.type === 'group' && entry.items) collect(entry.items)
        else if (entry.type === 'file' && entry.path) paths.add(entry.path)
      }
    }
    if (items) collect(items)
    const previous = this.paths
    this.paths = paths
    if (paths.size !== previous.size) return true
    for (const path of paths) {
      if (!previous.has(path)) return true
    }
    return false
  }

  apply(pages: readonly DvPage[]): readonly DvPage[] {
    if (!this.paths.size) return pages
    return pages.map((page) => (this.paths.has(page.path) ? { ...page, starred: true } : page))
  }
}
