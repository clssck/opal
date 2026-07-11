import { X } from 'lucide-solid'
import { type Component, createEffect, For, Show } from 'solid-js'
import { closeTab, openFile, pinTab, state } from '../store'
import { basenameOf, nameOf } from '../vault/walk'
import './TabStrip.css'

export const TabStrip: Component = () => (
  <Show when={state.tabs.length > 0}>
    <div class="tab-strip-shell" data-width-mode={state.settings.tabWidthMode}>
      <div class="tab-strip" role="tablist" aria-label="Open notes">
        <For each={state.tabs}>
          {(tab) => {
            const active = () => tab.path === state.activeFile
            const dirty = () => active() && state.doc?.dirty
            const label = () => basenameOf(nameOf(tab.path))
            let element!: HTMLDivElement
            createEffect(() => {
              if (active()) element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            })
            return (
              <div
                ref={element}
                class="tab-strip-tab"
                classList={{ active: active(), preview: tab.preview }}
                title={tab.path}
              >
                <button
                  type="button"
                  role="tab"
                  class="tab-strip-tab-button"
                  aria-label={`${label()}${tab.preview ? ', preview' : ', pinned'}${dirty() ? ', unsaved changes' : ''}`}
                  aria-description={
                    tab.preview ? 'Press Enter while active to keep this tab open.' : undefined
                  }
                  aria-keyshortcuts={tab.preview ? 'Enter' : undefined}
                  aria-selected={active()}
                  onClick={() => void openFile(tab.path)}
                  onDblClick={() => pinTab(tab.path)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !active() || !tab.preview) return
                    event.preventDefault()
                    pinTab(tab.path)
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
                  aria-label={`Close ${basenameOf(nameOf(tab.path))}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    void closeTab(tab.path)
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            )
          }}
        </For>
      </div>
    </div>
  </Show>
)
