// @vitest-environment jsdom

import { chooseTemplate, configureTemplates, promptTemplate } from '@opal/core/template-ui'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const dialogMethods = {
  showModal(this: HTMLDialogElement) {
    this.open = true
  },
  close(this: HTMLDialogElement) {
    this.open = false
    this.dispatchEvent(new Event('close'))
  },
}
const installedMethods: string[] = []

// jsdom exposes the element even without a native dialog top layer.
beforeAll(() => {
  for (const [name, method] of Object.entries(dialogMethods)) {
    if (name in HTMLDialogElement.prototype) continue
    Object.defineProperty(HTMLDialogElement.prototype, name, { configurable: true, value: method })
    installedMethods.push(name)
  }
})
afterAll(() => {
  for (const name of installedMethods) Reflect.deleteProperty(HTMLDialogElement.prototype, name)
})
afterEach(() => document.body.replaceChildren())

function dialog() {
  const node = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1)
  if (!node) throw new Error('No open dialog')
  return node
}

function button(root: ParentNode, text: string) {
  const node = Array.from(root.querySelectorAll('button')).find((item) => item.textContent === text)
  if (!node) throw new Error(`Missing button: ${text}`)
  return node
}

function field<T extends HTMLInputElement | HTMLSelectElement>(root: ParentNode, name: string) {
  const node = root.querySelector<T>(`[name="${name}"]`)
  if (!node) throw new Error(`Missing field: ${name}`)
  return node
}

function select(root: ParentNode, name: string) {
  return field<HTMLSelectElement>(root, name)
}

function change(input: HTMLSelectElement, value: string) {
  expect(Array.from(input.options, (option) => option.value)).toContain(value)
  input.value = value
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function ruleFields(root: ParentNode, name: string) {
  return Array.from(root.querySelectorAll<HTMLSelectElement>(`select[name="${name}"]`))
}

const folders = [
  'Projects',
  'Projects/2026',
  'Templates',
  'Templates/Work',
  'Templates-A',
  'Other',
  'Blank',
]
const notes = [
  'Templates/Work/Brief.md',
  'Templates/Brief.md',
  'Templates-A/Adjacent.md',
  'Other/Brief.md',
  'README.md',
]

describe('promptTemplate', () => {
  it('starts on the selected default, submits exact text and restores the opener', async () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    const result = promptTemplate(document.body, 'Client contact?', 'Acme')
    const panel = dialog()
    const answer = field<HTMLInputElement>(panel, 'answer')
    expect(panel.getAttribute('aria-label')).toBe('Client contact?')
    expect(document.activeElement).toBe(answer)
    expect(answer.value.slice(answer.selectionStart ?? 0, answer.selectionEnd ?? 0)).toBe('Acme')
    answer.value = '  Åsa & Ada  '
    const submit = button(panel, 'Continue')
    submit.form?.requestSubmit(submit)
    await expect(result).resolves.toBe('  Åsa & Ada  ')
    expect(panel.isConnected).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it('treats a cleared answer as empty text rather than cancellation', async () => {
    const result = promptTemplate(document.body, 'Summary', 'Default summary')
    const panel = dialog()
    field(panel, 'answer').value = ''
    button(panel, 'Continue').click()
    await expect(result).resolves.toBe('')
  })

  it('lets native cancellation dismiss only the nested prompt without host shortcuts', async () => {
    const root = document.createElement('div')
    const hostShortcut = vi.fn()
    root.addEventListener('keydown', hostShortcut)
    document.body.append(root)
    const parent = promptTemplate(root, 'Project name', '2026')
    const parentPanel = dialog()
    const parentAnswer = field(parentPanel, 'answer')
    const child = promptTemplate(root, 'Department', 'Engineering')
    const childPanel = dialog()
    const answer = field(childPanel, 'answer')
    answer.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }))
    answer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    childPanel.dispatchEvent(new Event('cancel', { cancelable: true }))
    await expect(child).resolves.toBeNull()
    expect(hostShortcut).not.toHaveBeenCalled()
    expect(dialog()).toBe(parentPanel)
    expect(document.activeElement).toBe(parentAnswer)
    button(parentPanel, 'Cancel').click()
    await expect(parent).resolves.toBeNull()
  })
})

describe('chooseTemplate', () => {
  it('distinguishes templates with the same filename by their full paths', async () => {
    const result = chooseTemplate(document.body, ['Templates/Brief.md', 'Templates/Work/Brief.md'])
    const panel = dialog()
    const picker = select(panel, 'template')
    expect(Array.from(picker.options, (option) => option.textContent)).toEqual([
      'Templates/Brief.md',
      'Templates/Work/Brief.md',
    ])
    change(picker, 'Templates/Work/Brief.md')
    button(panel, 'Use template').click()
    await expect(result).resolves.toBe('Templates/Work/Brief.md')
  })

  it('guides users to add a Markdown template when the library is empty', async () => {
    const result = chooseTemplate(document.body, [])
    const panel = dialog()
    expect(panel.textContent).toContain('Create a Markdown note in your template folder')
    expect(panel.querySelector('summary')?.textContent).toBe('Template syntax')
    expect(panel.querySelector('button[type="submit"]')).toBeNull()
    button(panel, 'Close').click()
    await expect(result).resolves.toBeNull()
  })

  it('settles when a host closes its attached dialog', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const result = chooseTemplate(root, ['Templates/Brief.md'])
    const panel = dialog()
    expect(panel.parentElement).toBe(root)
    panel.close()
    await expect(result).resolves.toBeNull()
    expect(root.children).toHaveLength(0)
  })
})

describe('configureTemplates', () => {
  it('supports root and descendant rules while excluding adjacent libraries', async () => {
    const settings = { folder: 'Templates', rules: [] }
    const result = configureTemplates(document.body, settings, folders, notes)
    const panel = dialog()
    const add = button(panel, 'Add rule')
    add.click()
    add.click()
    const [root, child] = ruleFields(panel, 'folder')
    const [defaultTemplate, childTemplate] = ruleFields(panel, 'template')
    expect(Array.from(root.options).find((option) => option.value === '')?.textContent).toBe(
      'Vault root',
    )
    expect(Array.from(defaultTemplate.options, (option) => option.value)).toEqual([
      '',
      'Templates/Brief.md',
      'Templates/Work/Brief.md',
    ])
    change(root, '')
    change(defaultTemplate, 'Templates/Brief.md')
    change(child, 'Projects/2026')
    change(childTemplate, 'Templates/Work/Brief.md')
    button(panel, 'Save').click()
    await expect(result).resolves.toEqual({
      folder: 'Templates',
      rules: [
        { folder: '', template: 'Templates/Brief.md' },
        { folder: 'Projects/2026', template: 'Templates/Work/Brief.md' },
      ],
    })
    expect(settings.rules).toEqual([])
  })

  it('flags duplicates and invalid library destinations, and focuses the next control after removal', async () => {
    const result = configureTemplates(
      document.body,
      {
        folder: 'Templates',
        rules: [{ folder: 'Projects', template: 'Templates/Brief.md' }],
      },
      folders,
      notes,
    )
    const panel = dialog()
    button(panel, 'Add rule').click()
    const [first, second] = ruleFields(panel, 'folder')
    change(second, 'Projects')
    change(ruleFields(panel, 'template')[1], 'Templates/Work/Brief.md')
    const save = button(panel, 'Save')
    save.click()
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe('Use only one rule per folder.')
    expect(document.activeElement).toBe(second)
    expect(second.getAttribute('aria-invalid')).toBe('true')
    change(second, 'Templates/Work')
    save.click()
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain(
      'outside the template folder',
    )
    const row = second.closest('.ot-rule')
    if (!row) throw new Error('Missing rule row')
    button(row, 'Remove').click()
    expect(document.activeElement).toBe(first)
    save.click()
    await expect(result).resolves.toEqual({
      folder: 'Templates',
      rules: [{ folder: 'Projects', template: 'Templates/Brief.md' }],
    })
  })

  it('refilters after library changes and rejects stale templates instead of silently replacing them', async () => {
    const settings = {
      folder: 'Templates',
      rules: [{ folder: '', template: 'Templates/Brief.md' }],
    }
    const result = configureTemplates(document.body, settings, folders, notes)
    const panel = dialog()
    const library = select(panel, 'library')
    const template = select(panel, 'template')
    change(library, 'Blank')
    expect(button(panel, 'Add rule').disabled).toBe(true)
    expect(panel.querySelector('[role="status"]')?.textContent).toContain(
      'Create a Markdown note in “Blank”',
    )
    change(library, 'Other')
    expect(button(panel, 'Add rule').disabled).toBe(false)
    expect(Array.from(template.options, (option) => option.value)).toEqual([
      '',
      'Other/Brief.md',
      'Templates/Brief.md',
    ])
    button(panel, 'Save').click()
    const error = panel.querySelector('[role="alert"]')
    expect(error?.textContent).toBe('Choose a template from the current template folder.')
    expect(template.getAttribute('aria-describedby')).toBe(error?.id)
    expect(document.activeElement).toBe(template)
    change(template, 'Other/Brief.md')
    button(panel, 'Save').click()
    await expect(result).resolves.toEqual({
      folder: 'Other',
      rules: [{ folder: '', template: 'Other/Brief.md' }],
    })
    expect(settings).toEqual({
      folder: 'Templates',
      rules: [{ folder: '', template: 'Templates/Brief.md' }],
    })
  })

  it('allows the default library before it exists and leaves settings untouched on cancel', async () => {
    const settings = { folder: 'Templates', rules: [] }
    const result = configureTemplates(
      document.body,
      settings,
      ['Projects'],
      ['Projects/Runbook.md'],
    )
    const panel = dialog()
    const library = select(panel, 'library')
    expect(library.value).toBe('Templates')
    expect(panel.querySelector('[role="status"]')?.textContent).toContain('“Templates”')
    expect(panel.querySelector('details')?.textContent).toContain('{{prompt:Client|Acme}}')
    change(library, 'Projects')
    button(panel, 'Add rule').click()
    button(panel, 'Cancel').click()
    await expect(result).resolves.toBeNull()
    expect(settings).toEqual({ folder: 'Templates', rules: [] })
  })
})
