import { createVirtualizer } from '@tanstack/solid-virtual'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import ChevronRight from 'lucide-solid/icons/chevron-right'
import FilePlus from 'lucide-solid/icons/file-plus'
import FileText from 'lucide-solid/icons/file-text'
import FolderPlus from 'lucide-solid/icons/folder-plus'
import Pencil from 'lucide-solid/icons/pencil'
import Trash2 from 'lucide-solid/icons/trash'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
} from 'solid-js'
import { buttonVariants } from '~/components/ui/buttonVariants'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { FileIcon } from '../icons/FileIcon'
import { getIconTheme, loadIconTheme, resolveIconThemeId } from '../icons/registry'
import type { PdfExportMode } from '../pdfExport'
import {
  activePath,
  createFolderNote,
  deleteEntry,
  moveEntry,
  notify,
  openCreator,
  openFile,
  parentPath,
  readNoteForExport,
  renameEntry,
  state,
  toggleFolder,
  vaultTree,
} from '../store'
import { flattenTree, folderNotePath } from '../tree'
import type { TAbstractFile, TFolder } from '../types'
import { nameOf } from '../vault/walk'
import { ContextMenu, type MenuItem } from './ContextMenu'
import './Explorer.css'

const ROW_HEIGHT = 28

// Folder note per folder object. Tree snapshots share untouched folder objects, so
// a discovery batch only recomputes the folders it actually replaced.
const folderNoteCache = new WeakMap<TFolder, string | null>()

function folderNoteOf(entry: TAbstractFile): string | null {
  if (entry.kind !== 'folder') return null
  const cached = folderNoteCache.get(entry)
  if (cached !== undefined) return cached
  const folderPath = entry.path
  const primary = folderPath ? `${folderPath}/${nameOf(folderPath)}.md` : 'index.md'
  const index = folderPath ? `${folderPath}/index.md` : null
  let notePath: string | null = null
  for (const child of entry.children) {
    if (child.kind !== 'file') continue
    if (child.path === primary) notePath = primary
    else if (index && child.path === index && notePath === null) notePath = index
  }
  folderNoteCache.set(entry, notePath)
  return notePath
}

export const Explorer: Component = () => {
  let scrollEl: HTMLDivElement | undefined
  const rows = createMemo(() => {
    return flattenTree(vaultTree(), state.expanded)
  })

  const [iconTheme, setIconTheme] = createSignal(getIconTheme(state.settings.iconTheme))
  createEffect(() => {
    const themeId = resolveIconThemeId(state.settings.iconTheme)
    const loaded = loadIconTheme(themeId)
    if (loaded instanceof Promise) {
      setIconTheme(getIconTheme(themeId))
      void loaded
        .then((theme) => {
          if (resolveIconThemeId(state.settings.iconTheme) === theme.id) setIconTheme(theme)
        })
        .catch(() => {
          if (resolveIconThemeId(state.settings.iconTheme) === themeId) {
            setIconTheme(getIconTheme(themeId))
          }
        })
    } else {
      setIconTheme(loaded)
    }
  })

  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    get count() {
      return rows().length
    },
    getScrollElement: () => scrollEl ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })

  // --- reveal + auto-scroll the active file -------------------------------
  createEffect(
    on(
      () => activePath(),
      (active) => {
        if (!active) return
        // Expand any collapsed ancestor folders so the row is actually visible.
        const parts = active.split('/')
        let prefix = ''
        for (let i = 0; i < parts.length - 1; i++) {
          prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
          if (!state.expanded[prefix]) toggleFolder(prefix)
        }
        const parent = parentPath(active)
        const target = folderNotePath(vaultTree(), parent) === active ? parent : active
        const idx = rows().findIndex((r) => r.entry.path === target)
        if (idx >= 0) requestAnimationFrame(() => virtualizer.scrollToIndex(idx, { align: 'auto' }))
      },
    ),
  )

  // --- context menu -------------------------------------------------------
  const [menu, setMenu] = createSignal<{ x: number; y: number; items: MenuItem[] } | null>(null)

  // --- inline rename ------------------------------------------------------
  const [renaming, setRenaming] = createSignal<string | null>(null)
  const [renameValue, setRenameValue] = createSignal('')

  const startRename = (entry: TAbstractFile): void => {
    setMenu(null)
    setRenameValue(entry.kind === 'file' && entry.ext === 'md' ? entry.basename : entry.name)
    setRenaming(entry.path)
  }
  const commitRename = (entry: TAbstractFile): void => {
    if (renaming() !== entry.path) return
    const raw = renameValue().trim()
    setRenaming(null)
    if (!raw) return
    let nextName = raw
    if (entry.kind === 'file' && entry.ext === 'md' && !/\.md$/i.test(raw)) nextName = `${raw}.md`
    const parent = parentPath(entry.path)
    const to = parent ? `${parent}/${nextName}` : nextName
    if (to !== entry.path) void renameEntry(entry.path, to)
  }
  const onRenameKey = (e: KeyboardEvent, entry: TAbstractFile): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitRename(entry)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setRenaming(null)
    }
    e.stopPropagation()
  }

  // --- delete -------------------------------------------------------------
  const confirmDelete = (entry: TAbstractFile): void => {
    setMenu(null)
    const what =
      entry.kind === 'folder'
        ? `the folder "${entry.name}" and everything in it`
        : `"${entry.name}"`
    if (window.confirm(`Delete ${what}? This can't be undone.`)) void deleteEntry(entry.path)
  }

  const exportPdf = async (path: string, mode: PdfExportMode): Promise<void> => {
    setMenu(null)
    try {
      const { content } = await readNoteForExport(path)
      // Dynamic: the PDF stack (renderNote, KaTeX, highlight.js) loads only on export.
      const { printNotePdf } = await import('../pdfExport')
      await printNotePdf({ path, content, tree: vaultTree(), mode })
    } catch (err) {
      notify(`Couldn't export ${path}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const pdfItems = (path: string): MenuItem[] => [
    {
      label: 'Export PDF (paginated)',
      icon: FileText,
      onSelect: () => void exportPdf(path, 'paginated'),
    },
    {
      label: 'Export PDF (infinite scroll)',
      icon: FileText,
      onSelect: () => void exportPdf(path, 'scroll'),
    },
  ]

  // --- context-menu builder ----------------------------------------------
  const openMenu = (e: MouseEvent, entry: TAbstractFile): void => {
    e.preventDefault()
    e.stopPropagation()
    const folderNote = folderNoteOf(entry)
    const items: MenuItem[] =
      entry.kind === 'folder'
        ? [
            { label: 'New note', icon: FilePlus, onSelect: () => openCreator('note', entry.path) },
            {
              label: 'New folder',
              icon: FolderPlus,
              onSelect: () => openCreator('folder', entry.path),
            },
            ...(folderNote
              ? pdfItems(folderNote)
              : [
                  {
                    label: 'Create folder note',
                    icon: FileText,
                    onSelect: () => void createFolderNote(entry.path),
                  } as MenuItem,
                ]),
            { separator: true },
            { label: 'Rename', icon: Pencil, onSelect: () => startRename(entry) },
            { label: 'Delete', icon: Trash2, danger: true, onSelect: () => confirmDelete(entry) },
          ]
        : [
            { label: 'Open', icon: FileText, onSelect: () => void openFile(entry.path) },
            ...(entry.ext === 'md' ? pdfItems(entry.path) : []),
            { separator: true },
            { label: 'Rename', icon: Pencil, onSelect: () => startRename(entry) },
            { label: 'Delete', icon: Trash2, danger: true, onSelect: () => confirmDelete(entry) },
          ]
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const onRowClick = (entry: TAbstractFile): void => {
    if (renaming() === entry.path) return
    if (entry.kind === 'folder') {
      const note = folderNoteOf(entry)
      if (note) void openFile(note)
      else toggleFolder(entry.path)
    } else {
      void openFile(entry.path)
    }
  }

  // --- drag & drop --------------------------------------------------------
  const [dragPath, setDragPath] = createSignal<string | null>(null)
  const [dropPath, setDropPath] = createSignal<string | null>(null)
  const [rootDrop, setRootDrop] = createSignal(false)
  let dropPathFrame: number | undefined
  let pendingDropPath: string | null = null
  let springTimer: number | undefined
  let springFolder: string | null = null

  const clearScheduledDropPath = (): void => {
    if (dropPathFrame !== undefined) {
      window.cancelAnimationFrame(dropPathFrame)
      dropPathFrame = undefined
    }
    pendingDropPath = null
  }
  const clearDropTarget = (): void => {
    clearScheduledDropPath()
    setDropPath(null)
  }
  const scheduleDropPath = (path: string): void => {
    pendingDropPath = path
    if (dropPathFrame !== undefined) return
    dropPathFrame = window.requestAnimationFrame(() => {
      const next = pendingDropPath
      dropPathFrame = undefined
      pendingDropPath = null
      setDropPath(next)
    })
  }

  const clearSpring = (): void => {
    if (springTimer !== undefined) {
      window.clearTimeout(springTimer)
      springTimer = undefined
    }
    springFolder = null
  }
  // Spring-loaded folders: hovering a collapsed folder mid-drag expands it.
  const scheduleSpring = (folderPath: string): void => {
    if (springFolder === folderPath) return
    clearSpring()
    springFolder = folderPath
    if (state.expanded[folderPath]) return
    springTimer = window.setTimeout(() => {
      if (springFolder === folderPath && !state.expanded[folderPath]) toggleFolder(folderPath)
      springTimer = undefined
    }, 650)
  }

  const canDrop = (from: string | null, folderPath: string): from is string =>
    from !== null &&
    folderPath !== from &&
    !folderPath.startsWith(`${from}/`) &&
    parentPath(from) !== folderPath

  const onDragStart = (e: DragEvent, path: string): void => {
    setDragPath(path)
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', path)
    }
  }
  const onDragEnd = (): void => {
    setDragPath(null)
    clearDropTarget()
    setRootDrop(false)
    clearSpring()
  }
  const onRowDragOver = (e: DragEvent, entry: TAbstractFile): void => {
    if (entry.kind !== 'folder') return // files aren't drop targets; let it bubble to root
    const from = dragPath()
    if (!canDrop(from, entry.path)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    scheduleDropPath(entry.path)
    setRootDrop(false)
    scheduleSpring(entry.path)
  }
  const onRowDragLeave = (entry: TAbstractFile): void => {
    const target = pendingDropPath ?? dropPath()
    if (target === entry.path) {
      clearDropTarget()
      clearSpring()
    }
  }
  const onRowDrop = (e: DragEvent, entry: TAbstractFile): void => {
    if (entry.kind !== 'folder') return
    e.preventDefault()
    e.stopPropagation()
    const from = dragPath()
    onDragEnd()
    if (canDrop(from, entry.path)) void moveEntry(from, entry.path)
  }

  const onRootDragOver = (e: DragEvent): void => {
    const from = dragPath()
    if (from === null || parentPath(from) === '') return
    if (e.target instanceof Element && e.target.closest('.ex-row')) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    setRootDrop(true)
  }
  const onRootDragLeave = (e: DragEvent): void => {
    if (e.target === e.currentTarget) setRootDrop(false)
  }
  const onRootDrop = (e: DragEvent): void => {
    const from = dragPath()
    onDragEnd()
    if (from === null || parentPath(from) === '') return
    if (e.target instanceof Element && e.target.closest('.ex-row')) return
    e.preventDefault()
    void moveEntry(from, '')
  }

  onCleanup(() => {
    clearSpring()
    clearScheduledDropPath()
  })

  return (
    <div class="explorer">
      <div class="explorer-head">
        <span class="explorer-title">Files</span>
        <span class="explorer-actions">
          <Tooltip>
            <TooltipTrigger
              class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
              aria-label="New note"
              onClick={() => openCreator('note', '')}
            >
              <FilePlus size={16} />
            </TooltipTrigger>
            <TooltipContent>New note</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
              aria-label="New folder"
              onClick={() => openCreator('folder', '')}
            >
              <FolderPlus size={16} />
            </TooltipTrigger>
            <TooltipContent>New folder</TooltipContent>
          </Tooltip>
        </span>
      </div>

      <div
        ref={scrollEl}
        class="explorer-list"
        role="tree"
        aria-label="Files"
        data-icon-theme={state.settings.iconTheme}
        classList={{ 'root-drop': rootDrop() }}
        onDragOver={onRootDragOver}
        onDragLeave={onRootDragLeave}
        onDrop={onRootDrop}
      >
        <Show
          when={rows().length > 0}
          fallback={
            <div class="ex-empty">{vaultTree() ? 'This folder is empty' : 'No vault open'}</div>
          }
        >
          <div class="ex-viewport" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            <For each={virtualizer.getVirtualItems()}>
              {(vrow) => {
                const node = () => rows()[vrow.index]
                return (
                  <Show when={node()}>
                    {(n) => {
                      const entry = () => n().entry
                      const path = () => entry().path
                      const isFolder = () => entry().kind === 'folder'
                      const expanded = () => state.expanded[path()]
                      const isRenaming = () => renaming() === path()
                      const label = () => {
                        const en = entry()
                        return en.kind === 'file' && en.ext === 'md' ? en.basename : en.name
                      }
                      const indentGuides = createMemo(() => Array.from({ length: n().depth }))
                      return (
                        <div
                          class="ex-row"
                          role="treeitem"
                          tabIndex={0}
                          aria-expanded={isFolder() ? expanded() : undefined}
                          classList={{
                            // A folder is active only when its folder note is the open
                            // note; folders without one must not match "nothing open".
                            active: isFolder()
                              ? activePath() !== null && folderNoteOf(entry()) === activePath()
                              : activePath() === path(),
                            'drop-target': dropPath() === path(),
                            dragging: dragPath() === path(),
                          }}
                          style={{
                            transform: `translateY(${vrow.start}px)`,
                            height: `${vrow.size}px`,
                          }}
                          draggable={!isRenaming()}
                          onClick={() => onRowClick(entry())}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              onRowClick(entry())
                            }
                          }}
                          onDblClick={(e) => {
                            e.stopPropagation()
                            startRename(entry())
                          }}
                          onContextMenu={(e) => openMenu(e, entry())}
                          onDragStart={(e) => onDragStart(e, path())}
                          onDragEnd={onDragEnd}
                          onDragOver={(e) => onRowDragOver(e, entry())}
                          onDragLeave={() => onRowDragLeave(entry())}
                          onDrop={(e) => onRowDrop(e, entry())}
                        >
                          <For each={indentGuides()}>{() => <span class="ex-guide" />}</For>
                          <Show when={isFolder()} fallback={<span class="ex-chev-spacer" />}>
                            <button
                              type="button"
                              class="ex-chev"
                              tabindex={-1}
                              aria-label={expanded() ? 'Collapse' : 'Expand'}
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleFolder(path())
                              }}
                            >
                              <Show when={expanded()} fallback={<ChevronRight size={14} />}>
                                <ChevronDown size={14} />
                              </Show>
                            </button>
                          </Show>
                          <FileIcon entry={entry()} expanded={!!expanded()} theme={iconTheme()} />
                          <Show
                            when={isRenaming()}
                            fallback={<span class="ex-name">{label()}</span>}
                          >
                            <input
                              class="ex-rename"
                              value={renameValue()}
                              ref={(el) =>
                                queueMicrotask(() => {
                                  el.focus()
                                  el.select()
                                })
                              }
                              onClick={(e) => e.stopPropagation()}
                              onDblClick={(e) => e.stopPropagation()}
                              onPointerDown={(e) => e.stopPropagation()}
                              onInput={(e) => setRenameValue(e.currentTarget.value)}
                              onKeyDown={(e) => onRenameKey(e, entry())}
                              onBlur={() => commitRename(entry())}
                            />
                          </Show>
                        </div>
                      )
                    }}
                  </Show>
                )
              }}
            </For>
          </div>
        </Show>
      </div>

      <Show when={menu()}>
        {(m) => <ContextMenu x={m().x} y={m().y} items={m().items} onClose={() => setMenu(null)} />}
      </Show>
    </div>
  )
}
