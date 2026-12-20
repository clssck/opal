/// <reference types="bun" />
import type { DvTaskResult } from '@opal/core/dataview'
import { readPlannerSettings } from '@opal/core/planner/model'
import { editTask, parseTasks } from '@opal/core/tasks'
import { expect, test } from 'bun:test'
import type { Editor, Vault } from 'obsidian'
import { inlineCodeSpans, sourceInlineFields } from '../src/dataviewInlineSource'
import { writeDataviewTask, writeNoteTask } from '../src/dataviewTask'
import { readingTasks, reconcileTaskEditors, taskTogglePatch } from '../src/taskNote'

const sourceTask: DvTaskResult['task'] = {
  path: 'Projects/Note.md',
  line: 1,
  status: 'todo',
  marker: '🚧',
  checked: false,
  text: 'Replace only the box',
  raw: 'Replace only the box 📅 2026-12-20',
  priority: 'none',
  tags: [],
}

function editableBuffer(initial: string) {
  let content = initial
  const edits: [from: number, to: number, text: string][] = []
  const editor = {
    getValue: () => content,
    offsetToPos: (offset: number) => offset,
    replaceRange(text: string, from: number, to: number) {
      edits.push([from, to, text])
      content = content.slice(0, from) + text + content.slice(to)
    },
  }
  return { editor: editor as unknown as Editor, edits, content: editor.getValue }
}

function storedNote(initial: string, beforeWrite?: () => void) {
  const file = { path: sourceTask.path, extension: 'md' }
  let content = initial
  return {
    file,
    read: () => content,
    vault: {
      getFileByPath: (path: string) => (path === file.path ? file : null),
      async process(_file: typeof file, transform: (text: string) => string) {
        beforeWrite?.()
        content = transform(content)
        return content
      },
    } as unknown as Vault,
  }
}

test('native inline queries ignore escaped runs, JavaScript and code-wrapped examples', () => {
  const line = '\\`= escaped\\` `` `= example` `` `$= app.vault` and `= this.title` or ``= 1 + 2``'
  expect(
    inlineCodeSpans(line).flatMap(({ from, to, expression }) =>
      expression ? [{ source: line.slice(from, to), expression }] : [],
    ),
  ).toEqual([
    { source: '`= this.title`', expression: 'this.title' },
    { source: '``= 1 + 2``', expression: '1 + 2' },
  ])
})

test('Reading matches escaped and code-wrapped fields without consuming the next real field', () => {
  const fields = sourceInlineFields(
    '\\[score:: example] `[score:: code]` [score:: [[Note|View]]] (score:: 0)',
  )
  expect([...fields]).toEqual([
    ['[score', [undefined, '[[Note|View]]']],
    ['(score', ['0']],
  ])
})

test('checking a task patches a dirty editor without saving over its other changes', async () => {
  const stored = 'Saved intro\r\n- [🚧] Replace only the box 📅 2026-12-20\r\nFinal line'
  const dirty = stored.replace('Saved intro', 'Unsaved changes') + '\r\nDraft paragraph'
  const { vault, read } = storedNote(stored)
  const { editor, edits, content } = editableBuffer(dirty)
  await writeDataviewTask(vault, () => editor, sourceTask, true)
  const marker = dirty.indexOf('🚧')
  expect(edits).toEqual([[marker, marker + '🚧'.length, 'x']])
  expect(content()).toBe(dirty.replace('🚧', 'x'))
  expect(read()).toBe(stored)
})

test('identical tasks are edited at the captured source line rather than the first match', async () => {
  const line = '- [🚧] Replace only the box 📅 2026-12-20'
  const { vault, read } = storedNote(`${line}\n${line}`)
  await writeDataviewTask(vault, () => undefined, sourceTask, true)
  expect(read()).toBe(`${line}\n${line.replace('🚧', 'x')}`)
})

test('a stale dirty editor never falls back to overwriting the valid on-disk task', async () => {
  const saved = 'Intro\n- [🚧] Replace only the box 📅 2026-12-20'
  const { vault, read } = storedNote(saved)
  const { editor, edits } = editableBuffer(saved.replace('🚧', '?'))
  await expect(writeDataviewTask(vault, () => editor, sourceTask, true)).rejects.toThrow(
    'task changed',
  )
  expect(edits).toEqual([])
  expect(read()).toBe(saved)
})

test('a closed note is guarded against open or renamed editors at write time', async () => {
  const saved = 'Intro\n- [🚧] Replace only the box 📅 2026-12-20'
  for (const race of ['open', 'rename']) {
    let editor: Editor | undefined
    const { vault, file, read } = storedNote(saved, () => {
      if (race === 'open') editor = editableBuffer(saved).editor
      else file.path = 'Moved.md'
    })
    await expect(writeDataviewTask(vault, () => editor, sourceTask, true)).rejects.toThrow(
      'note changed',
    )
    expect(read()).toBe(saved)
  }
  const { vault, read } = storedNote(saved)
  await writeDataviewTask(vault, () => undefined, sourceTask, true)
  expect(read()).toBe(saved.replace('🚧', 'x'))
})

test('a configured completion updates an open recurring task and publishes the dirty buffer', async () => {
  const saved = 'Intro\r\n- [!] Review 🔁 every week 📅 2026-12-20\r\nTail'
  const dirty = saved.replace('Intro', 'Unsaved heading')
  const { vault, read } = storedNote(saved)
  const { editor, content } = editableBuffer(dirty)
  const [task] = parseTasks(sourceTask.path, saved)
  const { statuses } = readPlannerSettings(undefined)
  statuses.push({ marker: '!', name: 'Ready to review', status: 'doing', next: 'x' })
  const patch = taskTogglePatch(task, statuses)!
  let published = ''
  await writeNoteTask(
    vault,
    () => editor,
    task.path,
    (text) => editTask(text, task, patch, '2026-12-20', statuses),
    {
      edited: (_file, text) => {
        published = text
      },
    },
  )
  expect(
    content()
      .split('\r\n')
      .filter((line) => !line.startsWith('- [')),
  ).toEqual(['Unsaved heading', 'Tail'])
  expect(
    parseTasks(task.path, content()).map(({ marker, due, done }) => [marker, due, done]),
  ).toEqual([
    [' ', '2026-12-27', undefined],
    ['x', '2026-12-20', '2026-12-20'],
  ])
  expect(published).toBe(content())
  expect(read()).toBe(saved)
})

test('custom cycles follow the configured next marker and explicitly exclude non-tasks', () => {
  const { statuses } = readPlannerSettings(undefined)
  statuses.push(
    { marker: '?', name: 'Waiting', status: 'on-hold', next: '/' },
    { marker: 'i', name: 'Information', status: 'non-task', next: 'i' },
  )
  const [waiting, incidental] = parseTasks('A.md', '- [?] Waiting\n- [i] Just information')
  expect(taskTogglePatch(waiting, statuses)).toEqual({ marker: '/' })
  expect(taskTogglePatch(incidental, statuses)).toBeUndefined()
})

test('conflicting source buffers and disabling a delayed vault edit cannot change the note', async () => {
  const saved = 'Intro\n- [ ] Duplicate description'
  const [task] = parseTasks(sourceTask.path, saved)
  let enabled = true
  const { vault, read } = storedNote(saved, () => {
    enabled = false
  })
  const first = editableBuffer(saved)
  const second = editableBuffer(saved.replace('Intro', 'Draft intro'))
  const update = (text: string) => editTask(text, task, { marker: 'x' }, '2026-12-20')
  await expect(
    writeNoteTask(
      vault,
      () => reconcileTaskEditors([first.editor, second.editor]),
      task.path,
      update,
    ),
  ).rejects.toThrow('conflicting open editors')
  expect(first.edits).toEqual([])
  expect(second.edits).toEqual([])
  await expect(
    writeNoteTask(vault, () => undefined, task.path, update, { available: () => enabled }),
  ).rejects.toThrow('note changed')
  expect(read()).toBe(saved)
})

test('a stale task snapshot cannot write into a fenced example or a replacement task', async () => {
  const saved = 'Intro\n- [ ] Review 🔁 every week 📅 2026-12-20\nTail'
  const [task] = parseTasks(sourceTask.path, saved)
  const { vault, read } = storedNote(saved)
  for (const text of [
    saved.replace('Intro', '```tasks').replace('Tail', '```'),
    saved.replace('Review', 'Replacement'),
  ]) {
    const { editor, edits } = editableBuffer(text)
    await expect(
      writeNoteTask(
        vault,
        () => editor,
        task.path,
        (source) => editTask(source, task, { marker: 'x' }, '2026-12-20'),
      ),
    ).rejects.toThrow('task changed')
    expect(edits).toEqual([])
  }
  expect(read()).toBe(saved)
})

test('renaming the indexed note cannot redirect a write to its old source path', async () => {
  const saved = '- [ ] Review'
  const [task] = parseTasks(sourceTask.path, saved)
  const { vault, file, read } = storedNote(saved)
  file.path = 'Renamed.md'
  await expect(
    writeNoteTask(
      vault,
      () => undefined,
      task.path,
      (source) => editTask(source, task, { marker: 'x' }, '2026-12-20'),
    ),
  ).rejects.toThrow('note no longer exists')
  expect(read()).toBe(saved)
})

test('Reading checkboxes match absolute paths and lines even with repeated descriptions', () => {
  const text =
    '# Earlier\n- [ ] Duplicate\n\n> - [ ] Duplicate\n> - [X] Duplicate\n\n```tasks\nnot done\n```'
  const section = { text, lineStart: 3, lineEnd: 4 }
  const boxes = [
    { marker: '', line: 0 },
    { marker: 'x', line: 1 },
  ]
  const [first, second] = readingTasks('Nested/Note.md', section, boxes)
  expect([first?.path, first?.line, second?.line, second?.marker]).toEqual([
    'Nested/Note.md',
    3,
    4,
    'X',
  ])
  const embedded = readingTasks('Nested/Note.md', section, [{ marker: 'x', line: 4 }])
  expect(embedded[0]?.line).toBe(4)
})

test('Reading never guesses which task an ambiguous partial embed represents', () => {
  const tasks = readingTasks(
    'Nested/Note.md',
    { text: 'Intro\n- [ ] Same\n- [ ] Same', lineStart: 1, lineEnd: 2 },
    [{ marker: ' ', line: 1 }],
  )
  expect(tasks).toEqual([undefined])
})
