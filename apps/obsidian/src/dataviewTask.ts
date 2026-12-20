import type { DvTaskResult } from '@opal/core/dataview'
import { setDataviewTask } from '@opal/core/dataview/task-edit'
import type { Editor, Vault } from 'obsidian'

/** Edit the open buffer, including unsaved changes, or perform a guarded vault transaction. */
export async function writeDataviewTask(
  vault: Vault,
  getEditor: () => Editor | undefined,
  task: DvTaskResult['task'],
  checked: boolean,
) {
  const file = vault.getFileByPath(task.path)
  if (!file || file.extension.toLowerCase() !== 'md') throw new Error('Task note no longer exists.')
  const editor = getEditor()
  if (!editor) {
    await vault.process(file, (source) => {
      if (file.path !== task.path || vault.getFileByPath(task.path) !== file || getEditor())
        throw new Error('Task note changed. Try again.')
      return setDataviewTask(source, task, checked)
    })
    return
  }

  const source = editor.getValue()
  const next = setDataviewTask(source, task, checked)
  if (next === source) return
  // Keep CodeMirror's selections, scroll position and undo history intact. The
  // guarded edit changes just the checkbox status, never the rest of the line.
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
    'opal-dataview-task',
  )
}
