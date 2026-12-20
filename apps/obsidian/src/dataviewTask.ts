import type { DvTaskResult } from '@opal/core/dataview'
import { setDataviewTask } from '@opal/core/dataview/task-edit'
import type { Editor, TFile, Vault } from 'obsidian'

/** Edit the open buffer, including unsaved changes, or perform a guarded vault transaction. */
export async function writeDataviewTask(
  vault: Vault,
  getEditor: () => Editor | undefined,
  task: DvTaskResult['task'],
  checked: boolean,
  options?: WriteOptions,
) {
  return writeNoteTask(
    vault,
    getEditor,
    task.path,
    (source) => setDataviewTask(source, task, checked),
    options,
    'opal-dataview-task',
  )
}

interface WriteOptions {
  available?: () => boolean
  edited?: (file: TFile, text: string) => void
}

export async function writeNoteTask(
  vault: Vault,
  getEditor: () => Editor | undefined,
  path: string,
  update: (source: string) => string,
  { available, edited }: WriteOptions = {},
  origin = 'opal-task',
) {
  if (available && !available()) throw new Error('Task is unavailable. Try again.')
  const file = vault.getFileByPath(path)
  if (!file || file.extension.toLowerCase() !== 'md') throw new Error('Task note no longer exists.')
  const editor = getEditor()
  if (!editor) {
    await vault.process(file, (source) => {
      if (
        (available && !available()) ||
        file.path !== path ||
        vault.getFileByPath(path) !== file ||
        getEditor()
      )
        throw new Error('Task note changed. Try again.')
      return update(source)
    })
    return
  }

  const source = editor.getValue()
  const next = update(source)
  if (next === source) return
  // Keep CodeMirror's selections, scroll position and undo history intact,
  // even when a recurrence edit inserts another task.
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
  edited?.(file, editor.getValue())
}
