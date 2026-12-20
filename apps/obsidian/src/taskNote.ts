import { statusFor, type TaskMarker } from '@opal/core/planner/model'
import { parseTasks, statusToChar, type TaskItem, type TaskPatch } from '@opal/core/tasks'
import type { Editor, MarkdownSectionInformation } from 'obsidian'

export function taskTogglePatch(
  task: TaskItem,
  statuses: readonly TaskMarker[],
): TaskPatch | undefined {
  const status = statusFor(task, statuses)
  // Leave native checklist behavior alone for symbols configured as non-tasks.
  if (status.status !== 'non-task') return { marker: status.next }
}

export function reconcileTaskEditors(editors: Iterable<Editor>): Editor | undefined {
  let editor: Editor | undefined
  let source: string | undefined
  for (const candidate of editors) {
    if (editor === candidate) continue
    if (!editor) editor = candidate
    else if ((source ??= editor.getValue()) !== candidate.getValue())
      throw new Error('Task note has conflicting open editors.')
  }
  return editor
}

interface RenderedCheckbox {
  marker?: string
  line?: number
}

/** Resolve at render time; never fetch a new task for a stale Reading checkbox. */
export function readingTasks(
  path: string,
  section: MarkdownSectionInformation,
  boxes: readonly RenderedCheckbox[],
): (TaskItem | undefined)[] {
  const { text, lineStart, lineEnd } = section
  if (lineStart < 0 || lineEnd < lineStart) return []
  const lines = text.split('\n')
  const local = lines.length - Number(lines.at(-1) === '') <= lineEnd - lineStart + 1
  const body = local ? text : lines.slice(lineStart, lineEnd + 1).join('\n')
  // An excerpt starting with a thematic break is not file frontmatter.
  const tasks = parseTasks(path, lineStart ? `\n${body}` : body)
  if (lineStart) {
    for (const task of tasks) task.line += lineStart - 1
  }

  const markerMatches = (task: TaskItem, box: RenderedCheckbox) => {
    const marker = task.marker ?? statusToChar(task.status)
    return (
      box.marker === undefined ||
      (box.marker || ' ') === marker ||
      (box.marker === 'x' && marker === 'X')
    )
  }
  // Normally the entire section and all its checkboxes are rendered together.
  if (
    tasks.length === boxes.length &&
    tasks.every((task, index) => {
      const box = boxes[index]
      return (
        markerMatches(task, box) &&
        (box.line === undefined || box.line === task.line || lineStart + box.line === task.line)
      )
    })
  )
    return tasks

  // Transclusions can render only a subset. Without an unambiguous source line
  // we cannot identify a checkbox safely, even if its description is unique.
  const byLine = new Map(tasks.map((task) => [task.line, task]))
  return boxes.map((box) => {
    if (box.line === undefined) return
    const absolute = byLine.get(box.line)
    const relative = byLine.get(lineStart + box.line)
    const a = absolute && markerMatches(absolute, box) ? absolute : undefined
    const b = relative && markerMatches(relative, box) ? relative : undefined
    if (!a || !b || a === b) return a ?? b
  })
}
