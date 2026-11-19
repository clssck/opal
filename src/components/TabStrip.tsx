import { Key } from '@solid-primitives/keyed'
import ChevronDown from 'lucide-solid/icons/chevron-down'
import X from 'lucide-solid/icons/x'
import { type Component, createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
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
// their stable DOM ids rather than any component-local ref. Deferred one frame so
// the target row/panel exists after the layout change.
export function focusPaneActiveTab(groupId: string): void {
  requestAnimationFrame(() => {
    const tab = activeTab(groupId)
    const target =
      (tab ? document.getElementById(tabDomId(tab.id)) : null) ??
      document.getElementById(tabPanelDomId(groupId))
    target?.focus()
  })
}

export const TabStrip: Component<{ group?: string }> = (props) => {
  const group = () => props.group ?? state.activePaneId
  const tabs = () => paneTabs(group())
  const [focusedId, setFocusedId] = createSignal<string | null>(activeTab(group())?.id ?? null)
  // Insertion index highlighted while a tab is dragged over this strip; null when
  // no compatible drag is in flight.
  const [dropIndex, setDropIndex] = createSignal<number | null>(null)
  const [draggingId, setDraggingId] = createSignal<string | null>(null)
  const buttons = new Map<string, HTMLButtonElement>()

  const focusTab = (tabId: string): void => {
    setFocusedId(tabId)
    requestAnimationFrame(() => buttons.get(tabId)?.focus())
  }

  createEffect(() => {
    const current = tabs()
    const activeId = activeTab(group())?.id ?? null
    if (!focusedId() || !current.some((tab) => tab.id === focusedId())) {
      setFocusedId(activeId)
    }
    if (activeId) {
      buttons.get(activeId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  })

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
    const neighbor = current[index + 1] ?? current[index - 1]
    await closeTab(tabId, group())
    const target = neighbor?.id ?? activeTab(group())?.id
    if (target) focusTab(target)
  }

  // Insertion index for the current pointer X, measured against the live tab
  // button centers so it stays correct while the strip is scrolled.
  const dropIndexFromPointer = (clientX: number): number => {
    const centers = tabs()
      .map((tab) => buttons.get(tab.id))
      .filter((element): element is HTMLButtonElement => element !== undefined)
      .map((element) => {
        const rect = element.getBoundingClientRect()
        return rect.left + rect.width / 2
      })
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
    <div class="tab-strip-shell" data-width-mode={state.settings.tabWidthMode}>
      <div
        class="tab-strip"
        classList={{ 'is-drop-target': dropIndex() !== null }}
        role="tablist"
        aria-label="Open notes"
        onDragOver={onStripDragOver}
        onDragLeave={onStripDragLeave}
        onDrop={onStripDrop}
      >
        {/* Keyed by tab id so a session replace (activate, edit, view capture,
            reorder) reconciles existing rows instead of recreating them, which
            would drop keyboard focus off the active tab button. */}
        <Key each={tabs()} by="id">
          {(tab, index) => {
            const active = () => tab().id === activeTab(group())?.id
            const doc = () => documentForPath(tab().path)
            const dirty = () => {
              const value = doc()
              return value ? value.revision !== value.savedRevision : false
            }
            const label = () => basenameOf(nameOf(tab().path))
            onCleanup(() => buttons.delete(tab().id))
            return (
              <div
                role="presentation"
                class="tab-strip-tab"
                classList={{
                  active: active(),
                  preview: tab().preview,
                  'is-dragging': draggingId() === tab().id,
                  'drop-before': dropIndex() === index(),
                  'drop-after': dropIndex() === tabs().length && index() === tabs().length - 1,
                }}
                title={tab().path}
              >
                <button
                  ref={(element) => buttons.set(tab().id, element)}
                  id={tabDomId(tab().id)}
                  type="button"
                  role="tab"
                  class="tab-strip-tab-button"
                  draggable={true}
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
                  tabIndex={focusedId() === tab().id ? 0 : -1}
                  aria-controls={tabPanelDomId(group())}
                  aria-label={`${label()}${tab().preview ? ', preview' : ', pinned'}${dirty() ? ', unsaved changes' : ''}`}
                  aria-description={
                    tab().preview ? 'Press Enter while active to keep this tab open.' : undefined
                  }
                  aria-keyshortcuts={tab().preview ? 'Enter' : undefined}
                  aria-selected={active()}
                  onFocus={() => setFocusedId(tab().id)}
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
                    void activateWorkspaceTab(tab().id, group())
                    if (event.key === 'Enter' && active() && tab().preview)
                      pinTab(tab().id, group())
                  }}
                >
                  <span class="tab-strip-title">{label()}</span>
                  <Show when={dirty()}>
                    <span class="tab-strip-dirty" aria-hidden="true">
                      •
                    </span>
                  </Show>
                </button>
                <button
                  type="button"
                  class="tab-strip-close"
                  tabIndex={-1}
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
        </Key>
      </div>
      <Show when={tabs().length > 0}>
        <details class="tab-overflow">
          <summary aria-label="List all open notes" title="List all open notes">
            <ChevronDown size={14} />
          </summary>
          <div class="tab-overflow-menu" role="menu" aria-label="Open notes">
            <For each={tabs()}>
              {(tab) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={tab.id === activeTab(group())?.id}
                  onClick={(event) => {
                    void activateWorkspaceTab(tab.id, group())
                    focusTab(tab.id)
                    event.currentTarget.closest('details')?.removeAttribute('open')
                  }}
                >
                  {basenameOf(nameOf(tab.path))}
                </button>
              )}
            </For>
          </div>
        </details>
      </Show>
    </div>
  )
}
