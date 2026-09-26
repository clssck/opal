import type { LanguageDescription } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  type Component,
  createEffect,
  createRoot,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from 'solid-js'
import { docText } from '../editor/docText'
import { baseExtensions, markdownExtension, vaultTreeChanged } from '../editor/setup'
import { EditorStateCache, reconfigureCachedEditorState } from '../editor/stateCache'
import { editorFont, editorThemeCompartment, editorThemeForFlavor } from '../editor/theme'
import { type ScrollToLineDetail, scrollTargetsPane } from '../paneGeometry'
import {
  activeDocument,
  activePath,
  activeTab,
  applyManualMerge,
  commitCreatedFiles,
  documentForPath,
  getAdapter,
  overwriteConflict,
  reloadFromDisk,
  setDocContent,
  state,
  updateTabView,
  useRecoveredDraft,
  vaultTree,
} from '../store'
import { ExistsError, type VaultAdapter } from '../vault/adapter'
import { EditorToolbar } from './EditorToolbar'
import { buttonVariants } from './ui/buttonVariants'
import './EditorPane.css'

interface LivePreviewOwner {
  groupId: string
  path: string
}

type LivePreviewLoader = () => Promise<{
  livePreview: (resolveOwner: () => LivePreviewOwner | null) => Extension
}>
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

function minimalDocumentChange(current: string, next: string) {
  let from = 0
  const prefixLimit = Math.min(current.length, next.length)
  while (from < prefixLimit && current.charCodeAt(from) === next.charCodeAt(from)) from += 1

  let currentTo = current.length
  let nextTo = next.length
  while (
    currentTo > from &&
    nextTo > from &&
    current.charCodeAt(currentTo - 1) === next.charCodeAt(nextTo - 1)
  ) {
    currentTo -= 1
    nextTo -= 1
  }

  return { from, to: currentTo, insert: next.slice(from, nextTo) }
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

const editorStateCache = new EditorStateCache<EditorState>(12)

// The editor state cache is a module-global keyed by `${vaultId}\0${tabId}`.
// Forgetting or switching a vault nulls the session before any pane unmounts, so
// per-pane cleanup can neither compute nor scope the outgoing vault's keys and
// would strand full CodeMirror documents + undo history in memory. Evict the
// whole cache from a standalone reactive scope (independent of pane mount) the
// moment the session's vault changes or clears, so a forgotten vault leaves
// nothing cached.
createRoot(() => {
  let cachedVaultId = state.session?.vaultId ?? null
  createEffect(() => {
    const vaultId = state.session?.vaultId ?? null
    if (cachedVaultId !== null && cachedVaultId !== vaultId) editorStateCache.clear()
    cachedVaultId = vaultId
  })
})

// CodeMirror 6 editor: Catppuccin syntax theme, wikilink autocomplete, live
// autosave through setDocContent, and external-edit conflict resolution.
export const EditorPane: Component<{ group?: string }> = (props) => {
  const group = () => props.group ?? state.activePaneId
  let host: HTMLDivElement | undefined
  let view: EditorView | undefined
  // True while the doc is replaced programmatically (file switch / disk reload),
  // so the update listener doesn't echo that change back into the store.
  let applyingExternal = false
  let lastContent = activeDocument(group())?.content ?? ''
  let currentPath: string | null = null
  let currentTabId: string | null = null
  let currentGroupId: string | null = null
  let viewCaptureTimer: number | undefined
  let mergeInput: HTMLTextAreaElement | undefined
  const markdownCompartment = new Compartment()
  const editableCompartment = new Compartment()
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
      const extension = livePreview(() =>
        currentGroupId && currentPath ? { groupId: currentGroupId, path: currentPath } : null,
      )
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
    const custom = event as CustomEvent<ScrollToLineDetail>
    const detail = custom.detail
    const v = view
    if (!v || !detail || typeof detail.line !== 'number') return
    if (!scrollTargetsPane(detail, group(), currentPath)) return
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
    expectedRevision: number,
    selection: { from: number; to: number },
  ): void => {
    void savePastedImages(adapter, files)
      .then((paths) => {
        if (paths.length === 0) return
        if (state.editorMutationFrozen) return
        if (getAdapter() !== adapter) return
        commitCreatedFiles(paths)
        if (
          view !== editorView ||
          currentPath !== expectedPath ||
          activePath(group()) !== expectedPath ||
          documentForPath(expectedPath)?.revision !== expectedRevision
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

  const cacheKey = (tabId: string): string => `${state.session?.vaultId ?? ''}\u0000${tabId}`

  const activeCacheKeys = (): Set<string> =>
    new Set(
      state.session?.workspace.groups
        .map((group) =>
          group.activeTabId ? `${state.session?.vaultId ?? ''}\u0000${group.activeTabId}` : null,
        )
        .filter((key): key is string => key !== null) ?? [],
    )

  const captureView = (): void => {
    const editorView = view
    if (!editorView || !currentPath || !currentTabId || !currentGroupId) return
    const tabStillOpen = state.session?.workspace.groups
      .find((group) => group.id === currentGroupId)
      ?.tabs.some((tab) => tab.id === currentTabId)
    if (!tabStillOpen) {
      editorStateCache.delete(cacheKey(currentTabId))
      return
    }
    const selection = editorView.state.selection.main
    updateTabView(
      currentTabId,
      {
        scrollTop: editorView.scrollDOM.scrollTop,
        selection: { anchor: selection.anchor, head: selection.head },
      },
      currentGroupId,
    )
    editorStateCache.put(cacheKey(currentTabId), currentPath, editorView.state, activeCacheKeys())
  }

  const scheduleViewCapture = (): void => {
    window.clearTimeout(viewCaptureTimer)
    viewCaptureTimer = window.setTimeout(captureView, 80)
  }

  // The editor's full config. Rebuilt (with the current flavor) whenever we
  // create a fresh EditorState so each note gets its own undo history.
  const buildExtensions = () => [
    EditorState.transactionFilter.of((transaction) =>
      state.editorMutationFrozen && transaction.docChanged ? [] : transaction,
    ),
    editableCompartment.of(EditorView.editable.of(!state.editorMutationFrozen)),
    markdownCompartment.of(markdownExtension(codeLanguages)),
    ...baseExtensions,
    editorThemeCompartment.of(editorThemeForFlavor(state.flavor)),
    liveCompartment.of(livePreviewConfig()),
    fontCompartment.of(editorFont(state.mode === 'live')),
    EditorView.domEventHandlers({
      paste: (event, editorView) => {
        if (state.editorMutationFrozen) return false
        const files = clipboardImageFiles(event.clipboardData)
        if (files.length === 0) return false
        const adapter = getAdapter()
        const expectedPath = currentPath
        const expectedRevision = expectedPath ? documentForPath(expectedPath)?.revision : undefined
        if (!adapter || !expectedPath || expectedRevision === undefined) return false
        event.preventDefault()
        pasteImageFiles(
          adapter,
          files,
          editorView,
          expectedPath,
          expectedRevision,
          editorView.state.selection.main,
        )
        return true
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !applyingExternal && currentPath) {
        const text = docText(update.state.doc)
        const document = documentForPath(currentPath)
        const previousContent = lastContent
        // Solid store observers can run synchronously inside setDocContent.
        // Mark the editor value current before publishing so the store->editor
        // effect never echoes a keystroke as a full-document replacement.
        lastContent = text
        if (!document || !setDocContent(currentPath, text, document.revision)) {
          lastContent = previousContent
        }
      }
      if (update.selectionSet || update.docChanged) scheduleViewCapture()
    }),
  ]

  onMount(() => {
    if (!host) return
    const tab = activeTab(group())
    const document = activeDocument(group())
    currentPath = tab?.path ?? null
    currentTabId = tab?.id ?? null
    currentGroupId = group()
    const selection = tab?.view.selection ?? { anchor: 0, head: 0 }
    const content = document?.content ?? ''
    view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: content,
        selection: {
          anchor: Math.min(selection.anchor, content.length),
          head: Math.min(selection.head, content.length),
        },
        extensions: buildExtensions(),
      }),
    })
    lastContent = content
    view.scrollDOM.scrollTop = tab?.view.scrollTop ?? 0
    view.scrollDOM.addEventListener('scroll', scheduleViewCapture, { passive: true })
    loadLivePreviewForPath(currentPath)
    loadCodeLanguages()
    window.addEventListener('opal:scroll-to-line', onScrollToLine)
  })

  onCleanup(() => {
    livePreviewLoadVersion += 1
    codeLanguageLoadVersion += 1
    window.clearTimeout(viewCaptureTimer)
    captureView()
    window.removeEventListener('opal:scroll-to-line', onScrollToLine)
    view?.scrollDOM.removeEventListener('scroll', scheduleViewCapture)
    view?.destroy()
    view = undefined
  })

  // Push store -> editor when they diverge. A new file gets a FRESH EditorState
  // (so undo history never crosses note boundaries); a same-path external change
  // (disk reload / task toggle) is an incremental dispatch. On keystrokes the
  // store already equals the editor, so this is a no-op (no caret jump, no loop).
  createEffect(() => {
    const tab = activeTab(group())
    const path = tab?.path ?? null
    const tabId = tab?.id ?? null
    const groupId = group()
    const content = activeDocument(group())?.content ?? ''
    const editorView = view
    if (!editorView) return
    if (path !== currentPath || tabId !== currentTabId || groupId !== currentGroupId) {
      window.clearTimeout(viewCaptureTimer)
      // Capturing writes the outgoing tab's view; it must not subscribe this effect.
      untrack(captureView)
      livePreviewLoadVersion += 1
      currentPath = path
      currentTabId = tabId
      currentGroupId = groupId
      applyingExternal = true
      const cached = path && tabId ? editorStateCache.take(cacheKey(tabId), path) : null
      if (cached && cached.doc.toString() === content) {
        const reconfigured = reconfigureCachedEditorState(cached, [
          markdownCompartment.reconfigure(markdownExtension(codeLanguages)),
          editorThemeCompartment.reconfigure(editorThemeForFlavor(state.flavor)),
          liveCompartment.reconfigure(livePreviewConfig()),
          fontCompartment.reconfigure(editorFont(state.mode === 'live')),
          editableCompartment.reconfigure(EditorView.editable.of(!state.editorMutationFrozen)),
        ])
        editorView.setState(reconfigured)
      } else {
        const selection = tab?.view.selection ?? { anchor: 0, head: 0 }
        editorView.setState(
          EditorState.create({
            doc: content,
            selection: {
              anchor: Math.min(selection.anchor, content.length),
              head: Math.min(selection.head, content.length),
            },
            extensions: buildExtensions(),
          }),
        )
      }
      lastContent = content
      applyingExternal = false
      requestAnimationFrame(() => {
        if (currentTabId === tabId) editorView.scrollDOM.scrollTop = tab?.view.scrollTop ?? 0
      })
      loadLivePreviewForPath(path)
      return
    }
    if (content === lastContent) return
    const currentContent = editorView.state.doc.toString()
    if (currentContent === content) {
      lastContent = content
      return
    }
    applyingExternal = true
    editorView.dispatch({ changes: minimalDocumentChange(currentContent, content) })
    lastContent = content
    applyingExternal = false
  })

  // Recolor mounted panes and inactive cached states in place. The shared
  // compartment lets a state be restored by a different EditorPane instance
  // without resurrecting the flavor that was active when it was cached.
  createEffect(() => {
    const effect = editorThemeCompartment.reconfigure(editorThemeForFlavor(state.flavor))
    const effects = [effect]
    view?.dispatch({ effects })
    editorStateCache.updateStates((cached) => reconfigureCachedEditorState(cached, effects))
  })

  createEffect(() => {
    const editable = !state.editorMutationFrozen
    view?.dispatch({
      effects: editableCompartment.reconfigure(EditorView.editable.of(editable)),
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

  // Re-resolve live-preview links once the vault tree settles: when discovery
  // completes and after later file operations. Mid-discovery snapshots are
  // skipped; rebuilds caused by editing or scrolling already use the latest tree.
  let treeRefreshFrame = 0
  createEffect(
    on(
      () => (state.discovery.phase === 'scanning' ? null : vaultTree()),
      (tree) => {
        if (!tree || treeRefreshFrame !== 0) return
        treeRefreshFrame = requestAnimationFrame(() => {
          treeRefreshFrame = 0
          view?.dispatch({ effects: vaultTreeChanged.of(null) })
        })
      },
      { defer: true },
    ),
  )
  onCleanup(() => cancelAnimationFrame(treeRefreshFrame))

  return (
    <div class="editor">
      <EditorToolbar getView={() => view} />
      <Show when={activeDocument(group())?.conflict}>
        {(conflict) => {
          const path = () => activePath(group()) ?? ''
          const draft = () => state.session?.drafts[path()]
          const recovered = () => conflict().kind === 'recovered-draft'
          return (
            <div class="conflict" role="alert">
              <span>
                {recovered()
                  ? 'This recovered draft has a different disk version.'
                  : 'This note changed on disk outside Opal.'}
              </span>
              <Show when={recovered()}>
                <details class="conflict-compare">
                  <summary>Compare disk and recovered draft</summary>
                  <div class="conflict-versions">
                    <section>
                      <strong>Disk</strong>
                      <pre>{conflict().diskContent}</pre>
                    </section>
                    <section>
                      <strong>Recovered draft</strong>
                      <pre>{draft()?.content ?? ''}</pre>
                    </section>
                  </div>
                  <label>
                    Manual merge
                    <textarea
                      ref={mergeInput}
                      value={draft()?.content ?? ''}
                      disabled={state.editorMutationFrozen}
                    />
                  </label>
                  <button
                    type="button"
                    class={buttonVariants({ variant: 'secondary', size: 'sm' })}
                    disabled={state.editorMutationFrozen}
                    onClick={() => {
                      if (mergeInput) applyManualMerge(path(), mergeInput.value)
                    }}
                  >
                    Use manual merge
                  </button>
                </details>
              </Show>
              <div class="conflict-actions">
                <button
                  type="button"
                  class={buttonVariants({ variant: 'secondary', size: 'sm' })}
                  disabled={state.editorMutationFrozen}
                  onClick={() => void reloadFromDisk(path())}
                >
                  Use disk
                </button>
                <Show
                  when={recovered()}
                  fallback={
                    <button
                      type="button"
                      class={buttonVariants({ size: 'sm' })}
                      disabled={state.editorMutationFrozen}
                      onClick={() => void overwriteConflict(path())}
                    >
                      Keep mine
                    </button>
                  }
                >
                  <button
                    type="button"
                    class={buttonVariants({ size: 'sm' })}
                    disabled={state.editorMutationFrozen}
                    onClick={() => useRecoveredDraft(path())}
                  >
                    Use recovered draft
                  </button>
                </Show>
              </div>
            </div>
          )
        }}
      </Show>
      <div class="editor-cm" ref={host} />
    </div>
  )
}
