import type { DvTaskResult } from '@opal/core/dataview'
import { setDataviewTask } from '@opal/core/dataview/task-edit'
import type { Editor, Vault } from 'obsidian'
import { type WriteOptions, writeNote } from './noteEdit'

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

export function writeNoteTask(
  vault: Vault,
  getEditor: () => Editor | undefined,
  path: string,
  update: (source: string) => string,
  options?: WriteOptions,
  origin = 'opal-task',
) {
  return writeNote(vault, getEditor, path, update, options, origin, 'Task')
}
