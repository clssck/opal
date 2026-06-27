import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { type Component, createEffect, on, onCleanup, onMount, Show } from 'solid-js'
import { baseExtensions, catppuccinEditorTheme, editorFont, livePreview } from '../editor'
import { overwriteConflict, reloadFromDisk, setDocContent, state } from '../store'
import { PALETTES } from '../theme/catppuccin'
import { EditorToolbar } from './EditorToolbar'
import './EditorPane.css'

// CodeMirror 6 editor: Catppuccin syntax theme, wikilink autocomplete, live
// autosave through setDocContent, and external-edit conflict resolution.
export const EditorPane: Component = () => {
  let host: HTMLDivElement | undefined
  let view: EditorView | undefined
  // True while the doc is replaced programmatically (file switch / disk reload),
  // so the update listener doesn't echo that change back into the store.
  let applyingExternal = false
  let lastContent = state.doc?.content ?? ''
  // Path backing the current EditorState; a change means swap in a fresh state.
  let currentPath: string | null = null
  const themeCompartment = new Compartment()
  // 'live' mode layers Live Preview decorations + the proportional reading font
  // onto the SAME EditorState; 'source' stays raw monospace. Both ride their own
  // Compartments so switching mode only reconfigures (no state recreation), so
  // undo history and caret survive. Reconfigured by the createEffect on
  // state.mode below.
  const liveCompartment = new Compartment()
  const fontCompartment = new Compartment()

  // Scroll the editor to a source line when the outline panel asks. Graceful: if
  // nothing dispatches the event, this never runs.
  const onScrollToLine = (event: Event): void => {
    // CustomEvent detail carries a 0-based source line; the global event map isn't augmented here.
    const custom = event as CustomEvent<{ line: number }>
    const detail = custom.detail
    const v = view
    if (!v || !detail || typeof detail.line !== 'number') return
    const lineNo = Math.min(Math.max(detail.line + 1, 1), v.state.doc.lines)
    const pos = v.state.doc.line(lineNo).from
    v.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    })
    v.focus()
  }

  // The editor's full config. Rebuilt (with the current flavor) whenever we
  // create a fresh EditorState so each note gets its own undo history.
  const buildExtensions = () => [
    ...baseExtensions,
    themeCompartment.of(catppuccinEditorTheme(PALETTES[state.flavor], state.flavor !== 'latte')),
    liveCompartment.of(state.mode === 'live' ? livePreview() : []),
    fontCompartment.of(editorFont(state.mode === 'live')),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !applyingExternal) {
        const text = update.state.doc.toString()
        lastContent = text
        setDocContent(text)
      }
    }),
  ]

  onMount(() => {
    if (!host) return
    currentPath = state.activeFile
    view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: state.doc?.content ?? '', extensions: buildExtensions() }),
    })
    window.addEventListener('opal:scroll-to-line', onScrollToLine)
  })

  onCleanup(() => {
    window.removeEventListener('opal:scroll-to-line', onScrollToLine)
    view?.destroy()
  })

  // Push store -> editor when they diverge. A new file gets a FRESH EditorState
  // (so undo history never crosses note boundaries); a same-path external change
  // (disk reload / task toggle) is an incremental dispatch. On keystrokes the
  // store already equals the editor, so this is a no-op (no caret jump, no loop).
  createEffect(() => {
    const path = state.activeFile
    const content = state.doc?.content ?? ''
    const v = view
    if (!v) return
    if (path !== currentPath) {
      currentPath = path
      applyingExternal = true
      v.setState(EditorState.create({ doc: content, extensions: buildExtensions() }))
      lastContent = content
      applyingExternal = false
      return
    }
    if (content === lastContent) return
    applyingExternal = true
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: content },
      selection: { anchor: 0 },
      scrollIntoView: true,
    })
    lastContent = content
    applyingExternal = false
  })

  // Recolor the editor live on flavor change.
  createEffect(() => {
    const flavor = state.flavor
    view?.dispatch({
      effects: themeCompartment.reconfigure(
        catppuccinEditorTheme(PALETTES[flavor], flavor !== 'latte'),
      ),
    })
  })

  // Swap view modes WITHOUT recreating EditorState: reconfigure the compartments
  // in place, so undo history and caret are preserved. Deferred so the initial
  // config from buildExtensions isn't redundantly re-applied on mount; file
  // switches still rebuild via the effect above.
  createEffect(
    on(
      () => state.mode,
      (mode) => {
        view?.dispatch({
          effects: [
            liveCompartment.reconfigure(mode === 'live' ? livePreview() : []),
            fontCompartment.reconfigure(editorFont(mode === 'live')),
          ],
        })
      },
      { defer: true },
    ),
  )

  return (
    <div class="editor">
      <EditorToolbar />
      <Show when={state.conflictPath}>
        <div class="conflict">
          <span>This note changed on disk outside Opal.</span>
          <div class="conflict-actions">
            <button type="button" class="btn" onClick={() => void reloadFromDisk()}>
              Reload disk
            </button>
            <button type="button" class="btn btn-primary" onClick={() => void overwriteConflict()}>
              Keep mine
            </button>
          </div>
        </div>
      </Show>
      <div class="editor-cm" ref={host} />
    </div>
  )
}
