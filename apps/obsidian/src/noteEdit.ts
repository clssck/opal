import type { Editor, MarkdownView, TFile, Vault, Workspace } from 'obsidian'

export function reconcileEditors(
  editors: Iterable<Editor>,
  label = 'This note',
): Editor | undefined {
  let editor: Editor | undefined
  let source: string | undefined
  for (const candidate of editors) {
    if (editor === candidate) continue
    if (!editor) editor = candidate
    else if ((source ??= editor.getValue()) !== candidate.getValue())
      throw new Error(`${label} has conflicting open editors.`)
  }
  return editor
}

function* sourceEditors(workspace: Workspace, file: TFile) {
  const active = workspace.activeEditor
  if (
    active?.file === file &&
    active.editor &&
    (!('getMode' in active) || (active as MarkdownView).getMode() === 'source')
  )
    yield active.editor
  for (const leaf of workspace.getLeavesOfType('markdown')) {
    const view = leaf.view as MarkdownView
    if (view.file === file && view.getMode() === 'source') yield view.editor
  }
}

export function sourceEditor(workspace: Workspace, file: TFile): Editor | undefined {
  return reconcileEditors(sourceEditors(workspace, file))
}

// Keep CodeMirror's selections, scroll position and undo history intact.
export function replaceNoteText(
  editor: Editor,
  source: string,
  next: string,
  origin: string,
): void {
  if (next === source) return
  let start = 0
  let end = source.length
  let nextEnd = next.length
  while (source[start] === next[start]) start++
  while (end > start && nextEnd > start && source[end - 1] === next[nextEnd - 1]) {
    end--
    nextEnd--
  }
  editor.replaceRange(
    next.slice(start, nextEnd),
    editor.offsetToPos(start),
    editor.offsetToPos(end),
    origin,
  )
}

export interface WriteOptions {
  available?: () => boolean
  edited?: (file: TFile, text: string) => void
}

/** Prefer the current draft. Never redirect a delayed transaction to a replacement file. */
export async function writeNote(
  vault: Vault,
  getEditor: () => Editor | undefined,
  path: string,
  update: (source: string) => string,
  { available, edited }: WriteOptions = {},
  origin = 'opal',
  subject?: string,
): Promise<void> {
  const label = subject ? `${subject} note` : 'This note'
  if (available && !available()) throw new Error(`${subject ?? label} is unavailable. Try again.`)
  const file = vault.getFileByPath(path)
  if (!file || file.extension.toLowerCase() !== 'md') throw new Error(`${label} no longer exists.`)
  const editor = getEditor()
  if (!editor) {
    await vault.process(file, (source) => {
      if (
        (available && !available()) ||
        file.path !== path ||
        vault.getFileByPath(path) !== file ||
        getEditor()
      )
        throw new Error(`${label} changed. Try again.`)
      return update(source)
    })
    return
  }
  const source = editor.getValue()
  const next = update(source)
  if (next === source) return
  replaceNoteText(editor, source, next, origin)
  edited?.(file, editor.getValue())
}
