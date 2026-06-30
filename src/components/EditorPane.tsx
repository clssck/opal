import type { LanguageDescription } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { type Component, createEffect, on, onCleanup, onMount, Show } from 'solid-js'
import { baseExtensions, markdownExtension } from '../editor/setup'
import { catppuccinEditorTheme, editorFont } from '../editor/theme'
import {
  getAdapter,
  overwriteConflict,
  refreshTree,
  reloadFromDisk,
  setDocContent,
  state,
} from '../store'
import { PALETTES } from '../theme/catppuccin'
import { ExistsError, type VaultAdapter } from '../vault/adapter'
import { EditorToolbar } from './EditorToolbar'
import './EditorPane.css'

type LivePreviewLoader = () => Promise<{ livePreview: () => Extension }>
type LanguageDataLoader = () => Promise<{ languages: readonly LanguageDescription[] }>

const languageDataLoaders = import.meta.glob<{ languages: readonly LanguageDescription[] }>(
  '../editor/languageData.ts',
)
const loadLanguageDataModule = languageDataLoaders[
  '../editor/languageData.ts'
] as LanguageDataLoader

const livePreviewLoaders = import.meta.glob('../editor/livePreview.ts')
const loadLivePreviewModule = livePreviewLoaders['../editor/livePreview.ts'] as LivePreviewLoader

const PASTED_IMAGE_FOLDER = 'attachments'
const PASTED_IMAGE_PREFIX = 'Pasted image '
const PASTED_IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

function clipboardImageFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const itemFiles = Array.from(data.items)
    .filter((item) => item.kind === 'file' && item.type.toLowerCase().startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
  if (itemFiles.length > 0) return itemFiles
  return Array.from(data.files).filter((file) => file.type.toLowerCase().startsWith('image/'))
}

function pastedImageTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

async function savePastedImages(adapter: VaultAdapter, files: readonly File[]): Promise<string[]> {
  await adapter.createFolder(PASTED_IMAGE_FOLDER)
  const timestamp = pastedImageTimestamp()
  const paths: string[] = []
  const reserved = new Set<string>()
  let suffix = 0
  for (const file of files) {
    const ext = PASTED_IMAGE_EXTENSIONS[file.type.toLowerCase()] ?? 'png'
    for (;;) {
      const disambiguator = suffix === 0 ? '' : ` - ${suffix}`
      const path = `${PASTED_IMAGE_FOLDER}/${PASTED_IMAGE_PREFIX}${timestamp}${disambiguator}.${ext}`
      suffix += 1
      if (reserved.has(path) || (await adapter.exists(path))) continue
      try {
        await adapter.createBinary(path, file)
        reserved.add(path)
        paths.push(path)
        break
      } catch (err) {
        if (err instanceof ExistsError) continue
        throw err
      }
    }
  }
  return paths
}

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
  const markdownCompartment = new Compartment()
  // 'live' mode layers Live Preview decorations + the proportional reading font
  // onto the SAME EditorState; 'source' stays raw monospace. Both ride their own
  // Compartments so switching mode only reconfigures (no state recreation), so
  // undo history and caret survive. Reconfigured by the createEffect on
  // state.mode below.
  const liveCompartment = new Compartment()
  const fontCompartment = new Compartment()
  let livePreviewExtension: Extension | null = null
  let livePreviewLoadVersion = 0
  let codeLanguages: readonly LanguageDescription[] = []
  let codeLanguageLoadVersion = 0

  const livePreviewConfig = (): Extension =>
    state.mode === 'live' && livePreviewExtension ? livePreviewExtension : []

  const loadCodeLanguages = (): void => {
    if (codeLanguages.length > 0) return
    const requestVersion = ++codeLanguageLoadVersion
    requestAnimationFrame(() => {
      if (requestVersion !== codeLanguageLoadVersion) return
      void loadLanguageDataModule().then(({ languages }) => {
        if (requestVersion !== codeLanguageLoadVersion) return
        codeLanguages = languages
        view?.dispatch({
          effects: markdownCompartment.reconfigure(markdownExtension(languages)),
        })
      })
    })
  }

  const loadLivePreviewForPath = (expectedPath: string | null): void => {
    if (state.mode !== 'live' || livePreviewExtension) return
    const requestVersion = ++livePreviewLoadVersion
    void loadLivePreviewModule().then(({ livePreview }) => {
      const extension = livePreview()
      livePreviewExtension = extension
      const v = view
      if (
        !v ||
        requestVersion !== livePreviewLoadVersion ||
        state.mode !== 'live' ||
        currentPath !== expectedPath
      )
        return
      v.dispatch({ effects: liveCompartment.reconfigure(extension) })
    })
  }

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

  const pasteImageFiles = (
    adapter: VaultAdapter,
    files: readonly File[],
    editorView: EditorView,
    expectedPath: string,
    selection: { from: number; to: number },
  ): void => {
    void savePastedImages(adapter, files)
      .then(async (paths) => {
        if (paths.length === 0) return
        if (getAdapter() !== adapter) return
        await refreshTree()
        if (
          view !== editorView ||
          currentPath !== expectedPath ||
          state.activeFile !== expectedPath
        )
          return
        const embed = paths.map((path) => `![[${path}]]`).join('\n')
        editorView.dispatch({
          changes: { from: selection.from, to: selection.to, insert: embed },
          selection: { anchor: selection.from + embed.length },
          scrollIntoView: true,
        })
        editorView.focus()
      })
      .catch(() => undefined)
  }

  // The editor's full config. Rebuilt (with the current flavor) whenever we
  // create a fresh EditorState so each note gets its own undo history.
  const buildExtensions = () => [
    markdownCompartment.of(markdownExtension(codeLanguages)),
    ...baseExtensions,
    themeCompartment.of(catppuccinEditorTheme(PALETTES[state.flavor], state.flavor !== 'latte')),
    liveCompartment.of(livePreviewConfig()),
    fontCompartment.of(editorFont(state.mode === 'live')),
    EditorView.domEventHandlers({
      paste: (event, editorView) => {
        const files = clipboardImageFiles(event.clipboardData)
        if (files.length === 0) return false
        const adapter = getAdapter()
        const expectedPath = currentPath
        if (!adapter || !expectedPath) return false
        event.preventDefault()
        pasteImageFiles(adapter, files, editorView, expectedPath, editorView.state.selection.main)
        return true
      },
    }),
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
    loadLivePreviewForPath(currentPath)
    loadCodeLanguages()
    window.addEventListener('opal:scroll-to-line', onScrollToLine)
  })

  onCleanup(() => {
    livePreviewLoadVersion += 1
    codeLanguageLoadVersion += 1
    window.removeEventListener('opal:scroll-to-line', onScrollToLine)
    view?.destroy()
    view = undefined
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
      livePreviewLoadVersion += 1
      currentPath = path
      applyingExternal = true
      v.setState(EditorState.create({ doc: content, extensions: buildExtensions() }))
      lastContent = content
      applyingExternal = false
      loadLivePreviewForPath(path)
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
  // in place, so undo history and caret are preserved. Live Preview's heavy
  // renderer module is requested only after entering live mode and then applied
  // through the existing Compartment.
  createEffect(
    on(
      () => state.mode,
      (mode) => {
        if (mode !== 'live') livePreviewLoadVersion += 1
        view?.dispatch({
          effects: [
            liveCompartment.reconfigure(
              mode === 'live' && livePreviewExtension ? livePreviewExtension : [],
            ),
            fontCompartment.reconfigure(editorFont(mode === 'live')),
          ],
        })
        if (mode === 'live') loadLivePreviewForPath(currentPath)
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
