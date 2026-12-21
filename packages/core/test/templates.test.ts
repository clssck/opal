import { expect, test } from 'bun:test'
import {
  movedTemplates,
  readTemplateSettings,
  renderTemplate,
  templateFiles,
  templateFor,
} from '../src/templates'

const unexpectedPrompt = async (label: string): Promise<never> => {
  throw new Error(`Unexpected template prompt: ${label}`)
}

test('loads valid template settings without letting malformed paths escape the library', () => {
  const settings = readTemplateSettings({
    folder: 'Vault Kits/Templates',
    rules: [
      { folder: '', template: 'Vault Kits/Templates/Base.md' },
      { folder: '', template: 'Vault Kits/Templates/Duplicate.md' },
      { folder: 'Books/Reviews', template: 'Vault Kits/Templates/Reviews/Draft.MD' },
      { folder: 'Books/../Notes', template: 'Vault Kits/Templates/Base.md' },
      { folder: 'Books//Reviews', template: 'Vault Kits/Templates/Base.md' },
      { folder: 'Books/', template: 'Vault Kits/Templates/Base.md' },
      { folder: '/Notes', template: 'Vault Kits/Templates/Base.md' },
      { folder: 'Vault Kits/Templates', template: 'Vault Kits/Templates/Base.md' },
      { folder: 'Vault Kits/Templates/Drafts', template: 'Vault Kits/Templates/Base.md' },
      { folder: 'Outside', template: 'Vault Kits/Templates 2/Base.md' },
      { folder: 'Parent', template: 'Vault Kits/Templates/../Base.md' },
      { folder: 'Windows', template: 'C:\\Templates\\Draft.md' },
      { folder: 'Control', template: 'Vault Kits/Templates/Bad\u0000.md' },
      { folder: 'Other', template: 'Vault Kits/Templates/Readme.txt' },
      { folder: 'Coerce', template: { path: 'Vault Kits/Templates/Base.md' } },
      { folder: 0, template: 'Vault Kits/Templates/Base.md' },
      null,
    ],
  })
  expect(settings).toEqual({
    folder: 'Vault Kits/Templates',
    rules: [
      { folder: '', template: 'Vault Kits/Templates/Base.md' },
      { folder: 'Books/Reviews', template: 'Vault Kits/Templates/Reviews/Draft.MD' },
    ],
  })
  expect(readTemplateSettings(null)).toEqual({ folder: 'Templates', rules: [] })
  for (const folder of [
    '',
    'C:/Templates',
    'https://vault/Templates',
    'Foo/../Templates',
    'Foo/.obsidian',
    'Foo\\Templates',
  ]) {
    expect(readTemplateSettings({ folder, rules: {} })).toEqual({ folder: 'Templates', rules: [] })
  }
})

test('chooses by the longest proper folder boundary and ignores the library as a destination', () => {
  const settings = readTemplateSettings({
    rules: [
      { folder: 'Work/Client', template: 'Templates/Client.md' },
      { folder: '', template: 'Templates/Base.md' },
      { folder: 'Work', template: 'Templates/Work.md' },
    ],
  })
  expect(templateFor('Work/Client/2026/Notes.MD', settings)).toBe('Templates/Client.md')
  expect(templateFor('Work/Clientele/Notes.md', settings)).toBe('Templates/Work.md')
  expect(templateFor('Workshop/Notes.md', settings)).toBe('Templates/Base.md')
  expect(templateFor('Top.md', settings)).toBe('Templates/Base.md')
  expect(templateFor('Templates Elsewhere/Notes.md', settings)).toBe('Templates/Base.md')
  for (const path of [
    'Templates/New.md',
    'Templates/Nested/New.md',
    'Work/New.txt',
    'Work/../New.md',
    '/Work/New.md',
    'Work\\New.md',
  ]) {
    expect(templateFor(path, settings)).toBeUndefined()
  }
  expect(
    templateFiles(
      [
        'Templates Elsewhere/Not a template.md',
        'Templates/Sub/Z.MD',
        'Templates/Sub/../Misleading.md',
        'Templates/.obsidian/Private.md',
        'Templates/.md',
        'Templates/A.md',
        'Templates/Format.txt',
        '/Templates/Absolute.md',
      ],
      settings,
    ),
  ).toEqual(['Templates/A.md', 'Templates/Sub/Z.MD'])
})

test('moves nested rule destinations and template references along with folder and note renames', () => {
  const settings = readTemplateSettings({
    folder: 'Area/Kits',
    rules: [
      { folder: '', template: 'Area/Kits/Base.md' },
      { folder: 'Area/Project', template: 'Area/Kits/Nested/Project.md' },
      { folder: 'Area Elsewhere', template: 'Area/Kits/Base.md' },
    ],
  })
  expect(movedTemplates(settings, 'Ar', 'Other')).toBe(settings)
  expect(movedTemplates(settings, 'Area', '../Other')).toBe(settings)
  expect(movedTemplates(settings, 'Area', 'Area')).toBe(settings)
  const moved = movedTemplates(settings, 'Area', 'Archive/Area')
  expect(moved).toEqual({
    folder: 'Archive/Area/Kits',
    rules: [
      { folder: '', template: 'Archive/Area/Kits/Base.md' },
      { folder: 'Archive/Area/Project', template: 'Archive/Area/Kits/Nested/Project.md' },
      { folder: 'Area Elsewhere', template: 'Archive/Area/Kits/Base.md' },
    ],
  })
  const renamed = movedTemplates(
    moved,
    'Archive/Area/Kits/Nested/Project.md',
    'Archive/Area/Kits/Project.MD',
  )
  expect(templateFor('Archive/Area/Project/Plan.md', renamed)).toBe('Archive/Area/Kits/Project.MD')
  const movedOut = movedTemplates(renamed, 'Archive/Area/Kits/Project.MD', 'Archive/Project.MD')
  expect(templateFor('Archive/Area/Project/Plan.md', movedOut)).toBe('Archive/Area/Kits/Base.md')
  expect(templateFor('Area/Project/Plan.md', settings)).toBe('Area/Kits/Nested/Project.md')
})

test('renders local Moment-style dates and times, including literal text and escaped tokens', async () => {
  const now = new Date(2024, 1, 29, 0, 7, 9, 65)
  const source = String.raw`{{date}}/{{time}} | {{date:YYYY [year] \M MM D Do DDD DDDD [{{literal}}]}} | {{time:HH:mm:ss.SSS hh:mm A a}} | {{date:}} {{time: }}`
  await expect(renderTemplate(source, { path: 'Note.md', now }, unexpectedPrompt)).resolves.toBe(
    '2024-02-29/00:07 | 2024 year M 02 29 29th 60 060 {{literal}} | 00:07:09.065 12:07 AM am | 2024-02-29 00:07',
  )
})

test('renders paths, selections and repeated prompts as inert data in source order', async () => {
  const calls: [string, string][] = []
  const text = await renderTemplate(
    '{{title}} | {{folder}} | {{path}} | {{selection}} | {{prompt:Topic|{{literal}}}} {{prompt:Topic|Ignored}} {{prompt:Blank}} {{prompt:Blank|Ignored}} {{query.file.path}}',
    { path: 'Projects/Fall/{{selection}} $&.MD', selection: '{{prompt:Never}} $1' },
    async (label, initial) => {
      calls.push([label, initial])
      return initial
    },
  )
  expect(calls).toEqual([
    ['Topic', '{{literal}}'],
    ['Blank', ''],
  ])
  expect(text).toBe(
    '{{selection}} $& | Projects/Fall | Projects/Fall/{{selection}} $&.MD | {{prompt:Never}} $1 | {{literal}} {{literal}}   {{query.file.path}}',
  )
  await expect(
    renderTemplate('{{folder}}/{{selection}}', { path: 'Root.md' }, unexpectedPrompt),
  ).resolves.toBe('/')
})

test('preserves escaped syntax, unknown placeholders and non-template Markdown verbatim', async () => {
  const source =
    String.raw`\{{title}} \\{{title}} \\\{{title}} \{{prompt:Skipped}} \{{query.file.path}} {{unknown {{title}}}}
{{unfinished
{{title}}
` + '```dataviewjs\nthrow new Error("This is note content")\n```'
  await expect(renderTemplate(source, { path: 'Title.md' }, unexpectedPrompt)).resolves.toBe(
    String.raw`{{title}} \Title \{{title}} {{prompt:Skipped}} \{{query.file.path}} {{unknown {{title}}}}
{{unfinished
Title
` + '```dataviewjs\nthrow new Error("This is note content")\n```',
  )
})

test('cancelling any prompt discards the entire rendering and stops later prompts', async () => {
  const calls: string[] = []
  const result = await renderTemplate(
    'Start {{prompt:A|one}} {{prompt:B|two}} {{prompt:C|three}}',
    { path: 'Note.md' },
    async (label, initial) => {
      calls.push(label)
      return label === 'B' ? null : initial
    },
  )
  expect(result).toBeNull()
  expect(calls).toEqual(['A', 'B'])
})

test('invalid note paths, dates and prompt labels give actionable errors', async () => {
  await expect(
    renderTemplate('{{title}}', { path: '../Private.md' }, unexpectedPrompt),
  ).rejects.toThrow('Markdown note inside the vault')
  await expect(
    renderTemplate('{{date}}', { path: 'Note.md', now: new Date(Number.NaN) }, unexpectedPrompt),
  ).rejects.toThrow('valid date')
  await expect(
    renderTemplate('{{prompt: |No label}}', { path: 'Note.md' }, unexpectedPrompt),
  ).rejects.toThrow('Add a prompt label')
})
