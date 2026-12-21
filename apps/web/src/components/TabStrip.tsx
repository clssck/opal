import { isCanvasPath } from '@opal/core/modules'
import { ChevronDown, SquareAxisVertical, X } from '~/icons/lucide'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
} from 'solid-js'
import { parseTabDrag, serializeTabDrag, TAB_DRAG_MIME, tabDropIndex } from '../paneGeometry'
import {
  activateWorkspaceTab,
  activeTab,
  closeTab,
  documentForPath,
  moveWorkspaceTab,
  paneTabs,
  pinTab,
  state,
} from '../store'
import { basenameOf, nameOf } from '../vault/walk'
import './TabStrip.css'

export function tabDomId(tabId: string): string {
  return `opal-tab-${encodeURIComponent(tabId)}`
}

export function tabPanelDomId(groupId: string): string {
  return `opal-tabpanel-${encodeURIComponent(groupId)}`
}

// Move DOM focus to a pane's active tab button, or its tabpanel when that tab has
// no rendered button yet. Split/close hand focus to a different pane, and a
// cross-pane drop lands a tab in another strip, so this addresses elements by
// their stable DOM ids rather than any component-local ref. Wait for the DOM to
// reflect the workspace update before looking up the target.
export function focusPaneActiveTab(groupId: string): void {
  onSettled(() => {
    const tab = activeTab(groupId)
    const target =
      (tab ? document.getElementById(tabDomId(tab.id)) : null) ??
      document.getElementById(tabPanelDomId(groupId))
    target?.focus()
  })
}

// Keep native summary activation and Tab order. Like the other menus, allow
// arrow navigation without selecting a file and dismiss on Escape or exit.
function bindOpenFilesMenu(details: HTMLDetailsElement): void {
  const closeOutside = (event: Event) => {
    if (!details.contains(event.target as Node)) details.open = false
  }
  const unlisten = () => {
    details.ownerDocument.removeEventListener('pointerdown', closeOutside, true)
    details.ownerDocument.removeEventListener('focusin', closeOutside)
  }
  const toggle = () => {
    if (!details.open) return unlisten()
    // The ref can still belong to a template document before mounting.
    const doc = details.ownerDocument
    doc.addEventListener('pointerdown', closeOutside, true)
    doc.addEventListener('focusin', closeOutside)
  }
  const onKey = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return
    const { key } = event
    if (key === 'Escape' && details.open) {
      event.preventDefault()
      details.open = false
      details.querySelector('summary')?.focus()
      return
    }
    const down = key === 'ArrowDown'
    if (!down && key !== 'ArrowUp' && !(details.open && (key === 'Home' || key === 'End'))) return
    event.preventDefault()
    details.open = true
    const menu = details.querySelector('[role=menu]')!
    const current = event.target as HTMLElement
    const next = down ? current.nextElementSibling : current.previousElementSibling
    const edge = down || key === 'Home' ? menu.firstElementChild : menu.lastElementChild
    const target =
      current.parentElement === menu && (down || key === 'ArrowUp') ? (next ?? edge) : edge
    if (target instanceof HTMLElement) target.focus()
  }
  details.addEventListener('toggle', toggle)
  details.addEventListener('keydown', onKey)
  onCleanup(() => {
    unlisten()
    details.removeEventListener('toggle', toggle)
    details.removeEventListener('keydown', onKey)
  })
}

export const TabStrip: Component<{ group?: string }> = (props) => {
  const group = () => props.group ?? state.activePaneId
  const tabs = createMemo(() => paneTabs(group()))
  const activeId = createMemo(() => activeTab(group())?.id ?? null)
  const [focusedId, setFocusedId] = createSignal<string | null>(null)
  const tabStop = createMemo(() => {
    const focused = focusedId()
    const current = tabs()
    return current.some((tab) => tab.id === focused) ? focused : (activeId() ?? current[0]?.id)
  })
  // Insertion index highlighted while a tab is dragged over this strip; null when
  // no compatible drag is in flight.
  const [dropIndex, setDropIndex] = createSignal<number | null>(null)
  const [draggingId, setDraggingId] = createSignal<string | null>(null)
  const centers: number[] = []
  let stripEl: HTMLDivElement | undefined
  let focusRequest: string | null = null

  const focusTab = (tabId: string): void => {
    setFocusedId(tabId)
    focusRequest = tabId
    onSettled(() => {
      if (focusRequest !== tabId) return
      focusRequest = null
      const button = document.getElementById(tabDomId(tabId))
      if (button && stripEl?.contains(button)) button.focus()
    })
  }

  const activeIndex = createMemo(() => {
    const id = activeId()
    return tabs().findIndex((tab) => tab.id === id)
  })
  createEffect(
    // Recheck the reveal when a reorder or width mode shifts the active tab.
    () => [activeId(), activeIndex(), state.settings.tabWidthMode] as const,
    ([id]) => {
      if (id) {
        const button = document.getElementById(tabDomId(id))
        if (button && stripEl?.contains(button)) {
          button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      }
    },
  )

  createEffect(
    () => {
      const id = draggingId()
      return id !== null && !tabs().some((tab) => tab.id === id)
    },
    (left) => {
      // A cross-pane drop can detach the source before it emits dragend.
      if (left) setDraggingId(null)
    },
  )

  const moveFocus = (tabId: string, key: string): void => {
    const current = tabs()
    if (current.length === 0) return
    const index = Math.max(
      0,
      current.findIndex((tab) => tab.id === tabId),
    )
    const nextIndex =
      key === 'Home'
        ? 0
        : key === 'End'
          ? current.length - 1
          : key === 'ArrowLeft'
            ? (index - 1 + current.length) % current.length
            : (index + 1) % current.length
    focusTab(current[nextIndex].id)
  }

  const closeAndFocusNeighbor = async (tabId: string): Promise<void> => {
    const current = tabs()
    const index = current.findIndex((tab) => tab.id === tabId)
    if (index < 0) return
    const groupId = group()
    const neighbor = (current[index + 1] ?? current[index - 1])?.id
    const previousFocus = document.activeElement
    await closeTab(tabId, groupId)
    if (!stripEl?.isConnected || group() !== groupId) return
    const remaining = paneTabs(groupId)
    if (remaining.some((tab) => tab.id === tabId)) return
    // Do not steal focus if the user moved while the successor was loading.
    if (document.activeElement !== previousFocus && document.activeElement !== document.body) return
    const target = remaining.find((tab) => tab.id === neighbor)?.id ?? activeTab(groupId)?.id
    if (target) focusTab(target)
    else focusPaneActiveTab(groupId)
  }

  // Insertion index for the current pointer X, measured against the live tab
  // button centers so it stays correct while the strip is scrolled.
  const dropIndexFromPointer = (clientX: number): number => {
    centers.length = 0
    if (!stripEl) return 0
    for (const element of stripEl.querySelectorAll('[data-tab-id]')) {
      const rect = element.getBoundingClientRect()
      centers.push(rect.left + rect.width / 2)
    }
    return tabDropIndex(clientX, centers)
  }

  const onStripDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes(TAB_DRAG_MIME)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    setDropIndex(dropIndexFromPointer(event.clientX))
  }

  const onStripDragLeave = (event: DragEvent): void => {
    const related = event.relatedTarget
    const strip = event.currentTarget
    if (related instanceof Node && strip instanceof HTMLElement && strip.contains(related)) return
    setDropIndex(null)
  }

  const onStripDrop = (event: DragEvent): void => {
    const payload = parseTabDrag(event.dataTransfer?.getData(TAB_DRAG_MIME))
    setDropIndex(null)
    if (!payload) return
    event.preventDefault()
    let index = dropIndexFromPointer(event.clientX)
    // Same-strip reorder: removing the dragged tab first shifts everything after
    // it left by one, so a rightward move targets one slot earlier.
    if (payload.groupId === group()) {
      const fromIndex = tabs().findIndex((tab) => tab.id === payload.tabId)
      if (fromIndex !== -1 && fromIndex < index) index -= 1
    }
    // Keep focus on the moved tab (it lands in this strip in both the reorder and
    // cross-pane cases), so a drag never drops focus to the body.
    if (moveWorkspaceTab(payload.groupId, payload.tabId, group(), index)) focusTab(payload.tabId)
  }

  return (
    <div class='tab-strip-shell' data-width-mode={state.settings.tabWidthMode}>
      <div
        ref={stripEl}
        class={['tab-strip', { 'is-drop-target': dropIndex() !== null }]}
        role='tablist'
        aria-label='Open files'
        onDragOver={onStripDragOver}
        onDragLeave={onStripDragLeave}
        onDrop={onStripDrop}
      >
        {/* Keyed by tab id so a session replace (activate, edit, view capture,
            reorder) reconciles existing rows instead of recreating them, which
            would drop keyboard focus off the active tab button. */}
        <For each={tabs()} keyed={(tab) => tab.id}>
          {(tab, index) => {
            const active = () => tab().id === activeId()
            const doc = () => documentForPath(tab().path)
            const dirty = () => {
              const value = doc()
              return value ? value.revision !== value.savedRevision : false
            }
            const label = () => basenameOf(nameOf(tab().path))
            return (
              <div
                role='presentation'
                class={[
                  'tab-strip-tab',
                  {
                    active: active(),
                    preview: tab().preview,
                    'is-dragging': draggingId() === tab().id,
                    'drop-before': dropIndex() === index(),
                    'drop-after': dropIndex() === tabs().length && index() === tabs().length - 1,
                  },
                ]}
                title={tab().path}
              >
                <button
                  id={tabDomId(tab().id)}
                  type='button'
                  role='tab'
                  class='tab-strip-tab-button'
                  draggable='true'
                  onDragStart={(event) => {
                    if (!event.dataTransfer) return
                    event.dataTransfer.setData(
                      TAB_DRAG_MIME,
                      serializeTabDrag({ groupId: group(), tabId: tab().id }),
                    )
                    event.dataTransfer.effectAllowed = 'move'
                    setDraggingId(tab().id)
                  }}
                  onDragEnd={() => {
                    setDraggingId(null)
                    setDropIndex(null)
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return
                    event.preventDefault()
                    void closeAndFocusNeighbor(tab().id)
                  }}
                  data-tab-id={tab().id}
                  tabindex={tabStop() === tab().id ? 0 : -1}
                  aria-controls={tabPanelDomId(group())}
                  aria-label={`${label()}${isCanvasPath(tab().path) ? ', canvas' : ''}${tab().preview ? ', preview' : ', pinned'}${dirty() ? ', unsaved changes' : ''}`}
                  aria-description={
                    tab().preview ? 'Press Enter while active to keep this tab open.' : undefined
                  }
                  aria-keyshortcuts={tab().preview ? 'Enter' : undefined}
                  aria-selected={active() ? 'true' : 'false'}
                  onFocus={() => {
                    focusRequest = null
                    setFocusedId(tab().id)
                  }}
                  onClick={() => void activateWorkspaceTab(tab().id, group())}
                  onDblClick={() => pinTab(tab().id, group())}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'ArrowLeft' ||
                      event.key === 'ArrowRight' ||
                      event.key === 'Home' ||
                      event.key === 'End'
                    ) {
                      event.preventDefault()
                      moveFocus(tab().id, event.key)
                      return
                    }
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    const groupId = group()
                    const current = tab()
                    if (
                      event.key === 'Enter' &&
                      current.id === activeTab(groupId)?.id &&
                      current.preview
                    ) {
                      pinTab(current.id, groupId)
                    }
                    void activateWorkspaceTab(current.id, groupId)
                  }}
                >
                  <Show when={isCanvasPath(tab().path)}>
                    <SquareAxisVertical size={14} class='shrink-0' />
                  </Show>
                  <span class='tab-strip-title'>{label()}</span>
                  <Show when={dirty()}>
                    <span class='tab-strip-dirty' aria-hidden='true'>
                      •
                    </span>
                  </Show>
                </button>
                <button
                  type='button'
                  class='tab-strip-close'
                  tabindex={-1}
                  aria-label={`Close ${label()}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    void closeAndFocusNeighbor(tab().id)
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            )
          }}
        </For>
      </div>
      <Show when={tabs().length > 0}>
        <details class='tab-overflow' ref={bindOpenFilesMenu}>
          <summary aria-label='List all open files' title='List all open files'>
            <ChevronDown size={14} />
          </summary>
          <div class='tab-overflow-menu' role='menu' aria-label='Open files'>
            <For each={tabs()} keyed={(tab) => tab.id}>
              {(tab) => (
                <button
                  type='button'
                  role='menuitemradio'
                  aria-checked={tab().id === activeId() ? 'true' : 'false'}
                  onClick={(event) => {
                    const id = tab().id
                    void activateWorkspaceTab(id, group())
                    focusTab(id)
                    event.currentTarget.closest('details')?.removeAttribute('open')
                  }}
                >
                  {isCanvasPath(tab().path) ? nameOf(tab().path) : basenameOf(nameOf(tab().path))}
                </button>
              )}
            </For>
          </div>
        </details>
      </Show>
    </div>
  )
}
