/// <reference types="bun" />
import type { DvTaskResult } from '@opal/core/dataview'
import { expect, test } from 'bun:test'
import type { Editor, Vault } from 'obsidian'
import { inlineCodeSpans, sourceInlineFields } from '../src/dataviewInlineSource'
import { writeDataviewTask } from '../src/dataviewTask'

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
