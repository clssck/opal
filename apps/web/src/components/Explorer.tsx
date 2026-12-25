import { isCanvasPath } from '@opal/core/modules'
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileText,
  FileType,
  FolderPlus,
  ListChecks,
  ListTree,
  Pencil,
  SquareAxisVertical,
  Trash as Trash2,
} from '~/icons/lucide'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Repeat,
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
  requestProjectFolder,
  requestTemplatedNote,
  setOverlay,
  state,
  toggleFolder,
  vaultTree,
} from '../store'
import { flattenTree } from '../tree'
import type { TAbstractFile, TFolder } from '../types'
import { ensureCanvasExt, nameOf } from '../vault/walk'
import { ContextMenu, type MenuItem } from './ContextMenu'
import { createExplorerVirtualizer, type ExplorerRowRef } from './createExplorerVirtualizer'
import './Explorer.css'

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

// Both folder-note names are hidden, even if a folder contains both files.
function fileRowPath(path: string): string {
  const parent = parentPath(path)
  return parent && (path === `${parent}/index.md` || path === `${parent}/${nameOf(parent)}.md`)
    ? parent
    : path
}

export const Explorer: Component = () => {
  let scrollEl: HTMLDivElement | undefined
  const listing = createMemo(() => {
    const siblingCounts = new Map<string, number>()
    return { rows: flattenTree(vaultTree(), state.expanded, siblingCounts), siblingCounts }
  })
  const rows = () => listing().rows
  const active = createMemo(() => activePath())
  const activeRow = createMemo(() => {
    const path = active()
    return path ? fileRowPath(path) : null
  })

  const themeId = createMemo(() => resolveIconThemeId(state.settings.iconTheme))
  const [iconTheme, setIconTheme] = createSignal(() => getIconTheme(themeId()))
  createEffect(themeId, (id) => {
    const loaded = loadIconTheme(id)
    if (!(loaded instanceof Promise)) {
      setIconTheme(loaded)
      return
    }
    let current = true
    void loaded.then(
      (theme) => {
        if (current) setIconTheme(theme)
      },
      () => {
        // Keep the synchronous fallback if this theme could not be loaded.
      },
    )
    return () => {
      current = false
    }
  })

  const [focused, setFocused] = createSignal<ExplorerRowRef | null>(null)
  const [dragged, setDragged] = createSignal<ExplorerRowRef | null>(null)
  const virtualizer = createExplorerVirtualizer(rows, () => scrollEl ?? null, focused, dragged)
  // Only the focus owner is pinned. After blur, prefer the open file if it
  // is mounted, otherwise enter the visible window rather than its overscan.
  const tabStop = createMemo(() => {
    const items = virtualizer.items()
    const owner = focused()?.path
    if (owner && items.some((item) => item.node.entry.path === owner)) return owner
    const selected = activeRow()
    if (selected && items.some((item) => item.node.entry.path === selected)) return selected
    const top = scrollEl?.scrollTop ?? 0
    return (items.find((item) => item.position.start >= top) ?? items.at(-1))?.node.entry.path
  })

  // Reveal once per active note, after discovery/expansion makes its row
  // available and the scroll area has dimensions. Do not yank the viewport
  // back to the active note when the user later scrolls or collapses a folder.
  const [reveal, setReveal] = createSignal(active)
  createEffect(active, (path) => {
    if (!path) return
    const parts = path.split('/')
    let prefix = ''
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i]
      if (!state.expanded[prefix]) toggleFolder(prefix)
    }
  })
  createEffect(
    () => {
      const path = reveal()
      if (!path || !virtualizer.hasViewport()) return -1
      const target = fileRowPath(path)
      return rows().findIndex((row) => row.entry.path === target)
    },
    (index) => {
      if (index < 0) return
      const frame = window.requestAnimationFrame(() => {
        virtualizer.scrollToIndex(index, { align: 'auto' })
        setReveal(null)
      })
      return () => window.cancelAnimationFrame(frame)
    },
  )

  let focusRequest: string | null = null
  const focusVisibleRow = (): void => {
    if (focusRequest === null || !scrollEl) return
    for (const row of scrollEl.querySelectorAll<HTMLElement>('.ex-row')) {
      if (row.dataset.path !== focusRequest) continue
      focusRequest = null
      row.focus({ preventScroll: true })
      return
    }
  }
  createEffect(virtualizer.items, focusVisibleRow)

  const focusRow = (index: number): void => {
    const path = rows()[index]?.entry.path
    if (path === undefined) return
    focusRequest = path
    setFocused({ path, index })
    virtualizer.scrollToIndex(index, { align: 'auto' })
    focusVisibleRow()
  }

  // --- context menu -------------------------------------------------------
  const folderActionsEnabled = (): boolean =>
    state.status === 'ready' && state.settings.modules.folders && !state.editorMutationFrozen
  const [menu, setMenu] = createSignal<{
    x: number
    y: number
    items: MenuItem[]
    root?: boolean
  } | null>(null)

  // --- inline rename ------------------------------------------------------
  type Rename = { path: string; initial: string }
  const [rename, setRename] = createSignal<Rename | null>(null)
  let currentRename: Rename | null = null
  const updateRename = (next: Rename | null): void => {
    currentRename = next
    setRename(next)
  }

  const startRename = (entry: TAbstractFile): void => {
    setMenu(null)
    updateRename({
      path: entry.path,
      initial:
        entry.kind === 'file' && (entry.ext === 'md' || isCanvasPath(entry.path))
          ? entry.basename
          : entry.name,
    })
  }
  // The tree replaces the path-keyed row before renameEntry finishes updating
  // folder notes and waypoints. Transfer keyboard focus as soon as it moves.
  let pendingFocus: { origin: HTMLElement; from: string; to: string; vaultId?: string } | null =
    null
  createEffect(rows, (current) => {
    if (!pendingFocus) return
    const { origin, from, to, vaultId } = pendingFocus
    if (
      state.session?.vaultId !== vaultId ||
      (document.activeElement !== origin && document.activeElement !== document.body)
    ) {
      pendingFocus = null
      return
    }
    if (current.some((row) => row.entry.path === from)) return
    const target = fileRowPath(to)
    const index = current.findIndex((row) => row.entry.path === target)
    if (index < 0) return
    pendingFocus = null
    focusRow(index)
  })

  const commitRename = async (
    entry: TAbstractFile,
    value: string,
    origin?: HTMLElement | null,
  ): Promise<void> => {
    if (currentRename?.path !== entry.path) return
    updateRename(null)
    const raw = value.trim()
    if (!raw) return
    let nextName = raw
    if (entry.kind === 'file' && entry.ext === 'md' && !/\.md$/i.test(raw)) nextName = `${raw}.md`
    else if (entry.kind === 'file' && isCanvasPath(entry.path)) nextName = ensureCanvasExt(raw)
    const parent = parentPath(entry.path)
    const to = parent ? `${parent}/${nextName}` : nextName
    if (to === entry.path) return
    const request = origin
      ? { origin, from: entry.path, to, vaultId: state.session?.vaultId }
      : null
    pendingFocus = request
    try {
      await renameEntry(entry.path, to)
    } finally {
      if (pendingFocus === request) pendingFocus = null
    }
  }
  const onRenameKey = (
    event: KeyboardEvent,
    entry: TAbstractFile,
    input: HTMLInputElement,
  ): void => {
    event.stopPropagation()
    if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
    event.preventDefault()
    const origin = input.closest<HTMLElement>('.ex-row')
    if (event.key === 'Enter') void commitRename(entry, input.value, origin)
    else updateRename(null)
    origin?.focus({ preventScroll: true })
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
      await printNotePdf({
        path,
        content,
        tree: vaultTree(),
        mode,
        modules: state.settings.modules,
      })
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
  const creationItems = (parent: string): MenuItem[] => {
    const items: MenuItem[] = [
      { label: 'New note', icon: FilePlus, onSelect: () => openCreator('note', parent) },
    ]
    if (state.settings.modules.canvas) {
      items.push({
        label: 'New canvas',
        icon: SquareAxisVertical,
        onSelect: () => openCreator('canvas', parent),
      })
    }
    items.push({
      label: 'New folder',
      icon: FolderPlus,
      onSelect: () => openCreator('folder', parent),
    })
    if (folderActionsEnabled()) {
      items.push(
        { separator: true },
        {
          label: 'New project folder',
          icon: ListTree,
          onSelect: () => void requestProjectFolder(parent),
        },
        {
          label: 'New note from template',
          icon: FileType,
          onSelect: () => void requestTemplatedNote(parent),
        },
      )
    }
    return items
  }

  const openRootMenu = (e: MouseEvent): void => {
    if (!folderActionsEnabled()) return
    e.preventDefault()
    const trigger = e.currentTarget instanceof HTMLButtonElement ? e.currentTarget : null
    trigger?.focus({ preventScroll: true })
    const anchor = trigger?.getBoundingClientRect()
    setMenu({
      x: anchor?.left ?? e.clientX,
      y: anchor?.bottom ?? e.clientY,
      items: creationItems(''),
      root: true,
    })
  }

  const openMenu = (e: MouseEvent, entry: TAbstractFile): void => {
    e.preventDefault()
    e.stopPropagation()
    if (!currentRename) (e.currentTarget as HTMLElement).focus({ preventScroll: true })
    const items: MenuItem[] = entry.kind === 'folder' ? creationItems(entry.path) : []
    if (entry.kind === 'folder') {
      const home = folderNoteOf(entry)
      if (home) items.push({ separator: true }, ...pdfItems(home))
      else if (folderActionsEnabled()) {
        items.push(
          { separator: true },
          {
            label: 'Create folder note',
            icon: FileText,
            onSelect: () => void createFolderNote(entry.path),
          },
          {
            label: 'Create project dashboard',
            icon: ListChecks,
            onSelect: () => void createFolderNote(entry.path, true),
          },
        )
      }
    } else {
      items.push({ label: 'Open', icon: FileText, onSelect: () => openExplorerFile(entry.path) })
      if (entry.ext === 'md') items.push(...pdfItems(entry.path))
    }
    items.push(
      { separator: true },
      { label: 'Rename', icon: Pencil, onSelect: () => startRename(entry) },
      { label: 'Delete', icon: Trash2, danger: true, onSelect: () => confirmDelete(entry) },
    )
    setMenu({ x: e.clientX, y: e.clientY, items })
  }

  const openExplorerFile = (file: string): void => {
    if (state.ui.planner) setOverlay('planner', false)
    void openFile(file)
  }

  const onRowClick = (entry: TAbstractFile): void => {
    if (currentRename?.path === entry.path) return
    if (entry.kind === 'folder') {
      const note = folderNoteOf(entry)
      if (note) openExplorerFile(note)
      else toggleFolder(entry.path)
    } else {
      openExplorerFile(entry.path)
    }
  }

  const onRowKey = (event: KeyboardEvent, entry: TAbstractFile, index: number): void => {
    if (event.target !== event.currentTarget) return
    switch (event.key) {
      case 'Enter':
      case ' ':
        onRowClick(entry)
        break
      case 'ArrowUp':
        focusRow(index - 1)
        break
      case 'ArrowDown':
        focusRow(index + 1)
        break
      case 'Home':
        focusRow(0)
        break
      case 'End':
        focusRow(rows().length - 1)
        break
      case 'ArrowLeft':
        if (entry.kind === 'folder' && state.expanded[entry.path]) toggleFolder(entry.path)
        else {
          const parent = parentPath(entry.path)
          if (parent) focusRow(rows().findIndex((row) => row.entry.path === parent))
        }
        break
      case 'ArrowRight':
        if (entry.kind === 'folder') {
          if (!state.expanded[entry.path]) toggleFolder(entry.path)
          else if (rows()[index + 1]?.entry.path.startsWith(`${entry.path}/`)) focusRow(index + 1)
        }
        break
      default:
        return
    }
    event.preventDefault()
  }

  // --- drag & drop --------------------------------------------------------
  let dragPath: string | null = null
  const [dropPath, setDropPath] = createSignal<string | null>(null)
  const [rootDrop, setRootDrop] = createSignal(false)
  let dropPathFrame: number | undefined
  let dropTarget: string | null = null
  let springTimer: number | undefined
  let springFolder: string | null = null

  const clearScheduledDropPath = (): void => {
    if (dropPathFrame !== undefined) {
      window.cancelAnimationFrame(dropPathFrame)
      dropPathFrame = undefined
    }
    dropTarget = null
  }
  const clearDropTarget = (): void => {
    clearScheduledDropPath()
    setDropPath(null)
  }
  const scheduleDropPath = (path: string): void => {
    dropTarget = path
    if (dropPathFrame !== undefined) return
    dropPathFrame = window.requestAnimationFrame(() => {
      dropPathFrame = undefined
      setDropPath(dropTarget)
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

  const onDragStart = (e: DragEvent, path: string, index: number): void => {
    if (!e.dataTransfer) return
    dragPath = path
    setDragged({ path, index })
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', path)
  }
  const onDragEnd = (): void => {
    dragPath = null
    setDragged(null)
    clearDropTarget()
    setRootDrop(false)
    clearSpring()
  }
  const onRowDragOver = (e: DragEvent, entry: TAbstractFile): void => {
    if (entry.kind !== 'folder') return // files aren't drop targets; let it bubble to root
    const from = dragPath
    if (!canDrop(from, entry.path)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    scheduleDropPath(entry.path)
    setRootDrop(false)
    scheduleSpring(entry.path)
  }
  const onRowDragLeave = (e: DragEvent, path: string, row: HTMLElement): void => {
    if (e.relatedTarget instanceof Node && row.contains(e.relatedTarget)) return
    if (dropTarget === path) {
      clearDropTarget()
      clearSpring()
    }
  }
  const onRowDrop = (e: DragEvent, entry: TAbstractFile): void => {
    if (entry.kind !== 'folder') return
    e.preventDefault()
    e.stopPropagation()
    const from = dragPath
    onDragEnd()
    if (canDrop(from, entry.path)) void moveEntry(from, entry.path)
  }

  const onRootDragOver = (e: DragEvent): void => {
    const from = dragPath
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
    const from = dragPath
    onDragEnd()
    if (from === null || parentPath(from) === '') return
    if (e.target instanceof Element && e.target.closest('.ex-row')) return
    e.preventDefault()
    void moveEntry(from, '')
  }

  onSettled(() => () => {
    clearSpring()
    clearScheduledDropPath()
  })

  return (
    <div class='explorer'>
      <div class='explorer-head' onContextMenu={openRootMenu}>
        <span class='explorer-title'>Files</span>
        <span class='explorer-actions'>
          <Tooltip>
            <TooltipTrigger
              class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
              aria-label='New note'
              onClick={() => openCreator('note', '')}
            >
              <FilePlus size={16} />
            </TooltipTrigger>
            <TooltipContent>New note</TooltipContent>
          </Tooltip>
          <Show when={state.settings.modules.canvas}>
            <Tooltip>
              <TooltipTrigger
                class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
                aria-label='New canvas'
                onClick={() => openCreator('canvas', '')}
              >
                <SquareAxisVertical size={16} />
              </TooltipTrigger>
              <TooltipContent>New canvas</TooltipContent>
            </Tooltip>
          </Show>
          <Tooltip>
            <TooltipTrigger
              class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
              aria-label='New folder'
              onClick={() => openCreator('folder', '')}
            >
              <FolderPlus size={16} />
            </TooltipTrigger>
            <TooltipContent>New folder</TooltipContent>
          </Tooltip>
          <Show when={folderActionsEnabled()}>
            <Tooltip>
              <TooltipTrigger
                class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
                aria-label='More file actions'
                aria-haspopup='menu'
                aria-expanded={menu()?.root ? 'true' : 'false'}
                onClick={openRootMenu}
              >
                <ChevronDown size={16} />
              </TooltipTrigger>
              <TooltipContent>More file actions</TooltipContent>
            </Tooltip>
          </Show>
        </span>
      </div>

      <div
        ref={scrollEl}
        class={['explorer-list', { 'root-drop': rootDrop() }]}
        role={rows().length ? 'tree' : 'region'}
        aria-label='Files'
        data-icon-theme={state.settings.iconTheme}
        onContextMenu={openRootMenu}
        onDragOver={onRootDragOver}
        onDragLeave={onRootDragLeave}
        onDrop={onRootDrop}
      >
        <Show
          when={rows().length > 0}
          fallback={
            <div class='ex-empty'>
              {!vaultTree()
                ? 'Open a vault to see its files here.'
                : state.discovery.phase === 'scanning'
                  ? 'Looking for files…'
                  : state.discovery.phase === 'failed'
                    ? 'Files could not be loaded. Choose Retry in the vault scan notice.'
                    : 'No files yet. Choose New note or New folder above to get started.'}
            </div>
          }
        >
          <div class='ex-viewport' style={{ height: `${virtualizer.height()}px` }}>
            <For each={virtualizer.items()} keyed={(row) => row.node.entry.path}>
              {(row) => {
                const entry = () => row().node.entry
                const path = () => entry().path
                const index = () => row().position.index
                const isFolder = () => entry().kind === 'folder'
                const selected = () => activeRow() === path()
                const expanded = () => !!state.expanded[path()]
                const draft = () => {
                  const value = rename()
                  return value?.path === path() ? value : null
                }
                const label = () => {
                  const en = entry()
                  return en.kind === 'file' && en.ext === 'md' ? en.basename : en.name
                }
                return (
                  <div
                    class={[
                      'ex-row',
                      {
                        active: selected(),
                        'drop-target': dropPath() === path(),
                        dragging: dragged()?.path === path(),
                      },
                    ]}
                    data-path={path()}
                    role='treeitem'
                    tabindex={tabStop() === path() && !draft() ? 0 : -1}
                    aria-label={label()}
                    aria-level={row().node.depth + 1}
                    aria-posinset={row().node.positionInSet}
                    aria-setsize={listing().siblingCounts.get(parentPath(path()))}
                    aria-selected={selected() ? 'true' : 'false'}
                    aria-expanded={isFolder() ? (expanded() ? 'true' : 'false') : undefined}
                    style={{
                      transform: `translateY(${row().position.start}px)`,
                      height: `${row().position.size}px`,
                    }}
                    draggable={draft() ? 'false' : 'true'}
                    onFocusIn={() => {
                      focusRequest = null
                      setFocused({ path: path(), index: index() })
                    }}
                    onFocusOut={(e) => {
                      if (
                        e.relatedTarget instanceof Node &&
                        e.currentTarget.contains(e.relatedTarget)
                      )
                        return
                      const previous = path()
                      setFocused((current) => (current?.path === previous ? null : current))
                    }}
                    onClick={() => onRowClick(entry())}
                    onKeyDown={(e) => onRowKey(e, entry(), index())}
                    onDblClick={(e) => {
                      e.stopPropagation()
                      startRename(entry())
                    }}
                    onContextMenu={(e) => openMenu(e, entry())}
                    onDragStart={(e) => onDragStart(e, path(), index())}
                    onDragEnd={onDragEnd}
                    onDragOver={(e) => onRowDragOver(e, entry())}
                    onDragLeave={(e) => onRowDragLeave(e, path(), e.currentTarget)}
                    onDrop={(e) => onRowDrop(e, entry())}
                  >
                    <Repeat count={row().node.depth}>{() => <span class='ex-guide' />}</Repeat>
                    <Show when={isFolder()} fallback={<span class='ex-chev-spacer' />}>
                      <button
                        type='button'
                        class='ex-chev'
                        tabindex={-1}
                        aria-label={`${expanded() ? 'Collapse' : 'Expand'} ${label()}`}
                        onDblClick={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          e.currentTarget.parentElement?.focus({ preventScroll: true })
                          toggleFolder(path())
                        }}
                      >
                        <Show when={expanded()} fallback={<ChevronRight size={14} />}>
                          <ChevronDown size={14} />
                        </Show>
                      </button>
                    </Show>
                    <Show
                      when={entry().kind === 'file' && isCanvasPath(path())}
                      fallback={
                        <FileIcon entry={entry()} expanded={expanded()} theme={iconTheme()} />
                      }
                    >
                      <SquareAxisVertical size={16} />
                    </Show>
                    <Show when={draft()} keyed fallback={<span class='ex-name'>{label()}</span>}>
                      {(value) => {
                        let input!: HTMLInputElement
                        // Initialize once per rename, not on virtual row updates.
                        onSettled(() => {
                          if (!input.isConnected) return
                          input.value = value.initial
                          input.focus()
                          input.select()
                        })
                        return (
                          <input
                            ref={input}
                            class='ex-rename'
                            aria-label={`Rename ${label()}`}
                            onClick={(e) => e.stopPropagation()}
                            onDblClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onKeyDown={(e) => onRenameKey(e, entry(), e.currentTarget)}
                            onBlur={(e) => void commitRename(entry(), e.currentTarget.value)}
                          />
                        )
                      }}
                    </Show>
                  </div>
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
