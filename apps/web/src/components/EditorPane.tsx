import type { LanguageDescription } from '@codemirror/language'
import type { Extension } from '@codemirror/state'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { isCanvasPath } from '@opal/core/modules'
import {
  type Component,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  onSettled,
  Show,
  untrack,
} from 'solid-js'
import { docText } from '../editor/docText'
import type { livePreview as createLivePreview } from '../editor/livePreview'
import {
  baseExtensions,
  dataviewConfigurationChanged,
  diagramsConfigurationChanged,
  markdownExtension,
  tasksConfigurationChanged,
  vaultTreeChanged,
} from '../editor/setup'
import { EditorStateCache, reconfigureCachedEditorState } from '../editor/stateCache'
import { editorFont, editorThemeCompartment, editorThemeForFlavor } from '../editor/theme'
import { type ScrollToLineDetail, scrollTargetsPane } from '../paneGeometry'
import { registerPlugin } from '../plugins/api'
import { dataviewPlugin } from '../plugins/editor'
import { tablesPlugin } from '../plugins/tables'
import {
  activeDocument,
  activePath,
  activeTab,
  applyManualMerge,
  commitCreatedFiles,
  documentForPath,
  getAdapter,
  overwriteConflict,
  plannerSettings,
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

interface EditorConfiguration {
  live: boolean
  editable: boolean
  flavor: typeof state.flavor
}

type LivePreviewLoader = () => Promise<{ livePreview: typeof createLivePreview }>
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

// Keep editor commands with the lazily loaded Markdown editor.
registerPlugin(tablesPlugin)
registerPlugin(dataviewPlugin)

// The editor state cache is a module-global keyed by `${vaultId}\0${tabId}`.
// Forgetting or switching a vault nulls the session before any pane unmounts, so
// per-pane cleanup can neither compute nor scope the outgoing vault's keys and
// would strand full CodeMirror documents + undo history in memory. Evict the
// whole cache from a standalone reactive scope (independent of pane mount) the
// moment the session's vault changes or clears, so a forgotten vault leaves
// nothing cached.
createRoot(() => {
  createEffect(
    () => state.session?.vaultId ?? null,
    (vaultId, previousVaultId) => {
      if (previousVaultId != null && previousVaultId !== vaultId) editorStateCache.clear()
    },
  )
})

// A cached tab can move between panes. Rebind its listener and editability to
// the receiving pane instead of publishing updates to the pane it left.
const listenerCompartment = new Compartment()
const editableCompartment = new Compartment()

// CodeMirror 6 editor: Catppuccin syntax theme, wikilink autocomplete, live
// autosave through setDocContent, and external-edit conflict resolution.
export const EditorPane: Component<{ group?: string }> = (props) => {
  const group = (): string => props.group ?? state.activePaneId
  let host: HTMLDivElement | undefined
  let view: EditorView | undefined
  const [toolbarState, setToolbarState] = createSignal<EditorState>()
  // True while the doc is replaced programmatically (file switch / disk reload),
  // so the update listener doesn't echo that change back into the store.
  let applyingExternal = false
  let lastContent = ''
  let currentVaultId: string | null = null
  let currentPath: string | null = null
  let currentTabId: string | null = null
  let currentGroupId: string | null = null
  let viewCaptureTimer: number | undefined
  let scrollRestoreFrame = 0
  let treeRefreshFrame = 0
  let codeLanguageFrame = 0
  let mergeInput: HTMLTextAreaElement | undefined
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

  const toolbarView = (): EditorView | undefined => {
    const groupId = group()
    const tab = activeTab(groupId)
    if (
      tab &&
      groupId === currentGroupId &&
      state.session?.vaultId === currentVaultId &&
      tab.id === currentTabId &&
      tab.path === currentPath
    )
      return view
  }

  const configuration = createMemo<EditorConfiguration>(() => ({
    live: state.mode === 'live',
    editable: !state.editorMutationFrozen,
    flavor: state.flavor,
  }))

  const loadCodeLanguages = (): void => {
    if (codeLanguages.length > 0) return
    const requestVersion = ++codeLanguageLoadVersion
    codeLanguageFrame = requestAnimationFrame(() => {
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
    if (livePreviewExtension) return
    const requestVersion = ++livePreviewLoadVersion
    void loadLivePreviewModule().then(({ livePreview }) => {
      const extension = livePreview(() =>
        currentGroupId && currentPath
          ? { groupId: currentGroupId, path: currentPath, vaultId: currentVaultId }
          : null,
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

  const cacheKey = (tabId: string): string => `${currentVaultId ?? ''}\u0000${tabId}`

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
    // A batched vault change can replace the session without an intermediate unmount.
    const session = state.session
    if (!session || session.vaultId !== currentVaultId) return
    const tabStillOpen = session.workspace.groups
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

  const paneListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && !applyingExternal && currentPath) {
      const text = docText(update.state.doc)
      const document = documentForPath(currentPath)
      const previousContent = lastContent
      // Mark this change as local so the store -> editor effect skips the echo.
      lastContent = text
      if (!document || !setDocContent(currentPath, text, document.revision)) {
        lastContent = previousContent
      }
    }
    if (update.selectionSet || update.docChanged) scheduleViewCapture()
    if (
      update.docChanged ||
      (update.selectionSet && !update.startState.selection.eq(update.state.selection)) ||
      update.startState.readOnly !== update.state.readOnly ||
      update.startState.facet(EditorView.editable) !== update.state.facet(EditorView.editable)
    )
      setToolbarState(update.state)
  })

  // The editor's full config. Rebuilt (with the current flavor) whenever we
  // create a fresh EditorState so each note gets its own undo history.
  const buildExtensions = ({ live, flavor, editable }: EditorConfiguration) => [
    EditorState.transactionFilter.of((transaction) =>
      transaction.docChanged && state.editorMutationFrozen ? [] : transaction,
    ),
    editableCompartment.of(EditorView.editable.of(editable)),
    markdownCompartment.of(markdownExtension(codeLanguages)),
    ...baseExtensions,
    editorThemeCompartment.of(editorThemeForFlavor(flavor)),
    liveCompartment.of(live && livePreviewExtension ? livePreviewExtension : []),
    fontCompartment.of(editorFont(live)),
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
    listenerCompartment.of(paneListener),
  ]

  onSettled(() => {
    if (!host) return
    const groupId = group()
    currentVaultId = state.session?.vaultId ?? null
    currentGroupId = groupId
    const tab = activeTab(groupId)
    if (tab && isCanvasPath(tab.path)) return
    const document = activeDocument(groupId)
    currentPath = tab?.path ?? null
    currentTabId = tab?.id ?? null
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
        extensions: buildExtensions(configuration()),
      }),
    })
    setToolbarState(view.state)
    lastContent = content
    view.scrollDOM.scrollTop = tab?.view.scrollTop ?? 0
    view.scrollDOM.addEventListener('scroll', scheduleViewCapture, { passive: true })
    if (configuration().live) loadLivePreviewForPath(currentPath)
    loadCodeLanguages()
    window.addEventListener('opal:scroll-to-line', onScrollToLine)

    return () => {
      livePreviewLoadVersion += 1
      codeLanguageLoadVersion += 1
      cancelAnimationFrame(codeLanguageFrame)
      cancelAnimationFrame(scrollRestoreFrame)
      cancelAnimationFrame(treeRefreshFrame)
      window.clearTimeout(viewCaptureTimer)
      captureView()
      window.removeEventListener('opal:scroll-to-line', onScrollToLine)
      view?.scrollDOM.removeEventListener('scroll', scheduleViewCapture)
      view?.destroy()
      view = undefined
      setToolbarState(undefined)
    }
  })

  // Push store -> editor when they diverge. A new file gets a FRESH EditorState
  // (so undo history never crosses note boundaries); a same-path external change
  // (disk reload / task toggle) is an incremental dispatch. On keystrokes the
  // store already equals the editor, so this is a no-op (no caret jump, no loop).
  createEffect(
    () => {
      const groupId = group()
      const tab = activeTab(groupId)
      if (tab && isCanvasPath(tab.path)) return null
      return {
        vaultId: state.session?.vaultId ?? null,
        groupId,
        anchor: tab?.view.selection.anchor ?? 0,
        head: tab?.view.selection.head ?? 0,
        scrollTop: tab?.view.scrollTop ?? 0,
        config: configuration(),
        path: tab?.path ?? null,
        tabId: tab?.id ?? null,
        content: activeDocument(groupId)?.content ?? '',
      }
    },
    (next) => {
      const editorView = view
      if (!editorView || !next) return
      const { vaultId, groupId, anchor, head, scrollTop, config, path, tabId, content } = next
      if (
        vaultId !== currentVaultId ||
        path !== currentPath ||
        tabId !== currentTabId ||
        groupId !== currentGroupId
      ) {
        window.clearTimeout(viewCaptureTimer)
        cancelAnimationFrame(scrollRestoreFrame)
        // Saving the outgoing view is a command, not an input to the incoming view.
        untrack(captureView)
        livePreviewLoadVersion += 1
        currentVaultId = vaultId
        currentPath = path
        currentTabId = tabId
        currentGroupId = groupId
        applyingExternal = true
        const cached = path && tabId ? editorStateCache.take(cacheKey(tabId), path) : null
        if (cached && cached.doc.toString() === content) {
          const reconfigured = reconfigureCachedEditorState(cached, [
            markdownCompartment.reconfigure(markdownExtension(codeLanguages)),
            editorThemeCompartment.reconfigure(editorThemeForFlavor(config.flavor)),
            liveCompartment.reconfigure(
              config.live && livePreviewExtension ? livePreviewExtension : [],
            ),
            dataviewConfigurationChanged.of(null),
            diagramsConfigurationChanged.of(null),
            tasksConfigurationChanged.of(null),
            fontCompartment.reconfigure(editorFont(config.live)),
            editableCompartment.reconfigure(EditorView.editable.of(config.editable)),
            listenerCompartment.reconfigure(paneListener),
          ])
          // Restoring a completion session asks its providers for a fresh snapshot.
          // Their results belong to CodeMirror, not to the document-sync effect.
          untrack(() => editorView.setState(reconfigured))
        } else {
          editorView.setState(
            EditorState.create({
              doc: content,
              selection: {
                anchor: Math.min(anchor, content.length),
                head: Math.min(head, content.length),
              },
              extensions: buildExtensions(config),
            }),
          )
        }
        setToolbarState(editorView.state)
        lastContent = content
        applyingExternal = false
        scrollRestoreFrame = requestAnimationFrame(() => {
          editorView.scrollDOM.scrollTop = scrollTop
        })
        if (config.live) loadLivePreviewForPath(path)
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
    },
  )

  // Recolor mounted panes and inactive cached states in place. The shared
  // compartment lets a state be restored by a different EditorPane instance
  // without resurrecting the flavor that was active when it was cached.
  createEffect(
    () => state.flavor,
    (flavor) => {
      const effects = [editorThemeCompartment.reconfigure(editorThemeForFlavor(flavor))]
      view?.dispatch({ effects })
      editorStateCache.updateStates((cached) => reconfigureCachedEditorState(cached, effects))
    },
  )

  createEffect(
    () => !state.editorMutationFrozen,
    (editable) => {
      view?.dispatch({
        effects: editableCompartment.reconfigure(EditorView.editable.of(editable)),
      })
    },
  )

  // Swap view modes WITHOUT recreating EditorState: reconfigure the compartments
  // in place, so undo history and caret are preserved. Live Preview's heavy
  // renderer module is requested only after entering live mode and then applied
  // through the existing Compartment.
  createEffect(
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
  )

  createEffect(
    () => (state.settings.modules.dataview ? state.metadataHealth.status : false),
    () => view?.dispatch({ effects: dataviewConfigurationChanged.of(null) }),
    { defer: true },
  )

  createEffect(
    () => state.settings.modules.diagrams,
    () => view?.dispatch({ effects: diagramsConfigurationChanged.of(null) }),
    { defer: true },
  )

  createEffect(
    () => (state.settings.modules.tasks ? plannerSettings().statuses : false),
    () => view?.dispatch({ effects: tasksConfigurationChanged.of(null) }),
    { defer: true },
  )

  // Re-resolve live-preview links once the vault tree settles: when discovery
  // completes and after later file operations. Mid-discovery snapshots are
  // skipped; rebuilds caused by editing or scrolling already use the latest tree.
  createEffect(
    () => (state.discovery.phase === 'scanning' ? null : vaultTree()),
    (tree) => {
      if (!tree || treeRefreshFrame !== 0) return
      treeRefreshFrame = requestAnimationFrame(() => {
        treeRefreshFrame = 0
        view?.dispatch({ effects: vaultTreeChanged.of(null) })
      })
    },
    { defer: true },
  )

  return (
    <div class='editor'>
      <EditorToolbar editorState={toolbarState()} getView={toolbarView} />
      <Show when={activeDocument(group())?.conflict}>
        {(conflict) => {
          const path = () => activePath(group()) ?? ''
          const draft = () => state.session?.drafts[path()]
          const recovered = () => conflict().kind === 'recovered-draft'
          return (
            <div class='conflict' role='alert'>
              <span>
                {recovered()
                  ? 'This recovered draft has a different disk version.'
                  : 'This note changed on disk outside Opal.'}
              </span>
              <Show when={recovered()}>
                <details class='conflict-compare'>
                  <summary>Compare disk and recovered draft</summary>
                  <div class='conflict-versions'>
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
                      ref={(el) => {
                        mergeInput = el
                      }}
                      value={draft()?.content ?? ''}
                      disabled={state.editorMutationFrozen}
                    />
                  </label>
                  <button
                    type='button'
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
              <div class='conflict-actions'>
                <button
                  type='button'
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
                      type='button'
                      class={buttonVariants({ size: 'sm' })}
                      disabled={state.editorMutationFrozen}
                      onClick={() => void overwriteConflict(path())}
                    >
                      Keep mine
                    </button>
                  }
                >
                  <button
                    type='button'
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
      <div
        class='editor-cm'
        ref={(el) => {
          host = el
        }}
      />
    </div>
  )
}
