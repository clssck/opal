/// <reference lib="dom" />

import { controls } from './planner/dashboard-ui'
import { readTemplateSettings, templateFiles, type TemplateSettings } from './templates'

function templateDialog(root: HTMLElement, title: string) {
  const ui = controls(root)
  const { element, button } = ui
  const modal = element('dialog', 'opal-template-dialog')
  modal.setAttribute('aria-label', title)
  const form = element('form')
  const body = element('div', 'ot-body')
  const footer = element('div', 'ot-actions')
  const cancel = button('Cancel', () => modal.close())
  footer.append(cancel)
  body.append(element('h2', '', title))
  form.append(body, footer)
  modal.append(form)

  // A host settings dialog may also handle Escape, Tab and focus at document level.
  modal.addEventListener('keydown', (event) => event.stopPropagation())
  modal.addEventListener('focusin', (event) => event.stopPropagation())
  modal.addEventListener('cancel', (event) => {
    event.preventDefault()
    modal.close()
  })

  function show<T>(focus: HTMLElement, submission?: { label: string; read(): T | undefined }) {
    const doc = root.ownerDocument
    const opener = doc.activeElement
    let result: T | null = null
    // Keep compatibility with hosts whose browser predates Promise.withResolvers().
    return new Promise<T | null>((resolve) => {
      if (submission) {
        const submit = element('button', 'op-button', submission.label)
        submit.type = 'submit'
        footer.append(submit)
      }
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        event.stopPropagation()
        const value = submission?.read()
        if (value === undefined) return
        result = value
        modal.close()
      })
      modal.addEventListener(
        'close',
        () => {
          modal.remove()
          if (
            doc.activeElement === doc.body &&
            opener?.isConnected &&
            'focus' in opener &&
            typeof opener.focus === 'function'
          ) {
            opener.focus({ preventScroll: true })
          }
          resolve(result)
        },
        { once: true },
      )
      focus.autofocus = true
      root.append(modal)
      modal.showModal()
      focus.focus()
    })
  }

  return { ...ui, modal, body, cancel, show }
}

export function promptTemplate(
  root: HTMLElement,
  label: string,
  initial: string,
): Promise<string | null> {
  const { input, body, show } = templateDialog(root, label)
  const answer = input('answer', initial)
  answer.setAttribute('aria-label', label)
  body.append(answer)
  const result = show(answer, { label: 'Continue', read: () => answer.value })
  answer.select()
  return result
}

function syntaxReference(root: HTMLElement) {
  const { element } = controls(root)
  const details = element('details')
  const examples = element('dl')
  for (const [token, meaning] of [
    ['{{title}}', 'Note name without .md'],
    ['{{path}}', 'Full note path'],
    ['{{folder}}', 'Parent folder path'],
    ['{{selection}}', 'Selected text when inserting'],
    ['{{date}} · {{date:YYYY-MM-DD}}', 'Today, with optional format'],
    ['{{time}} · {{time:HH:mm}}', 'Local time, with optional format'],
    ['{{prompt:Client|Acme}}', 'Ask for Client. Omit |Acme for no default.'],
  ]) {
    examples.append(element('dt', '', token), element('dd', '', meaning))
  }
  details.append(element('summary', '', 'Template syntax'), examples)
  return details
}

export function chooseTemplate(
  root: HTMLElement,
  paths: readonly string[],
): Promise<string | null> {
  const ui = templateDialog(root, 'Choose a template')
  const { body, cancel, element, field, option, show } = ui
  if (!paths.length) {
    body.append(
      element(
        'p',
        '',
        'Create a Markdown note in your template folder, then try again. You can choose the folder in template settings.',
      ),
      syntaxReference(root),
    )
    cancel.textContent = 'Close'
    return show<string>(cancel)
  }
  const picker = element('select', 'op-input')
  picker.name = 'template'
  for (const path of paths) picker.append(option(path, path))
  body.append(field('Markdown template', picker), syntaxReference(root))
  return show(picker, { label: 'Use template', read: () => picker.value })
}

let nextErrorId = 0

export function configureTemplates(
  root: HTMLElement,
  settings: TemplateSettings,
  folders: readonly string[],
  notes: readonly string[],
): Promise<TemplateSettings | null> {
  const ui = templateDialog(root, 'Folder templates')
  const { body, button, element, field, modal, option, show } = ui
  modal.classList.add('ot-settings')
  const library = element('select', 'op-input')
  library.name = 'library'
  const destinations = new Set([''])
  for (const folder of folders) {
    if (readTemplateSettings({ folder }).folder === folder) destinations.add(folder)
  }
  for (const path of destinations) if (path) library.append(option(path, path))
  const initialLibrary = readTemplateSettings({ folder: settings.folder }).folder
  if (!destinations.has(initialLibrary)) library.append(option(initialLibrary, initialLibrary))
  library.value = initialLibrary
  const id = ++nextErrorId
  const hint = element('p')
  hint.id = `opal-template-library-${id}`
  hint.setAttribute('role', 'status')
  library.setAttribute('aria-describedby', hint.id)
  const rules = element('div', 'ot-rules')
  const add = button('Add rule', () => addRule().focus())
  body.append(
    field('Template folder', library),
    hint,
    syntaxReference(root),
    element('h3', '', 'New note rules'),
    element(
      'p',
      '',
      'Subfolders inherit the closest rule. A vault root rule applies everywhere except the template folder and folders with their own rules.',
    ),
    rules,
    add,
  )

  let available: string[]
  const rows = new Map<HTMLElement, { folder: HTMLSelectElement; template: HTMLSelectElement }>()
  const error = element('p', 'ot-error')
  error.id = `opal-template-error-${id}`
  error.setAttribute('role', 'alert')
  function clearError() {
    const invalid = rules.querySelector('[aria-invalid]')
    invalid?.removeAttribute('aria-invalid')
    invalid?.removeAttribute('aria-describedby')
    error.remove()
  }
  function invalid(input: HTMLSelectElement, message: string) {
    input.setAttribute('aria-invalid', 'true')
    input.setAttribute('aria-describedby', error.id)
    error.textContent = message
    input.closest('.ot-rule')?.append(error)
    input.focus()
    return undefined
  }
  rules.addEventListener('change', clearError)

  function updateTemplate(select: HTMLSelectElement, value: string) {
    select.replaceChildren(option('', 'Choose a template'))
    for (const path of available) select.append(option(path, path.slice(library.value.length + 1)))
    if (value && !available.includes(value)) select.append(option(value, `Unavailable: ${value}`))
    select.value = value
  }

  function updateLibrary() {
    clearError()
    available = templateFiles(notes, { folder: library.value, rules: [] })
    hint.textContent = available.length
      ? `${available.length} Markdown template${available.length === 1 ? '' : 's'} in this folder and its subfolders.`
      : `Create a Markdown note in “${library.value}” to use it as a template.`
    add.disabled = !available.length
    for (const { template } of rows.values()) updateTemplate(template, template.value)
  }

  function addRule(rule?: TemplateSettings['rules'][number]) {
    const row = element('div', 'ot-rule')
    const folder = element('select', 'op-input')
    folder.name = 'folder'
    // The empty string is a valid destination (vault root), not a placeholder.
    folder.append(option('/', 'Choose a folder'))
    for (const path of destinations) folder.append(option(path, path || 'Vault root'))
    if (rule) {
      if (!destinations.has(rule.folder))
        folder.append(option(rule.folder, `Missing: ${rule.folder}`))
      folder.value = rule.folder
    }
    const template = element('select', 'op-input')
    template.name = 'template'
    updateTemplate(template, rule?.template ?? '')
    const remove = button('Remove', () => {
      clearError()
      const next = row.nextElementSibling ?? row.previousElementSibling
      const focus = next?.querySelector('select') ?? (add.disabled ? library : add)
      focus.focus()
      rows.delete(row)
      row.remove()
    })
    row.append(field('Folder', folder), field('Template', template), remove)
    rows.set(row, { folder, template })
    rules.append(row)
    return folder
  }

  library.addEventListener('change', updateLibrary)
  updateLibrary()
  for (const rule of settings.rules) addRule(rule)
  return show(library, {
    label: 'Save',
    read: () => {
      clearError()
      const result: TemplateSettings = { folder: library.value, rules: [] }
      const seen = new Set<string>()
      for (const { folder, template } of rows.values()) {
        const path = folder.value
        if (!destinations.has(path)) return invalid(folder, 'Choose an existing folder.')
        if (path === library.value || path.startsWith(`${library.value}/`)) {
          return invalid(folder, 'Choose a folder outside the template folder.')
        }
        if (seen.has(path)) return invalid(folder, 'Use only one rule per folder.')
        if (!available.includes(template.value))
          return invalid(template, 'Choose a template from the current template folder.')
        seen.add(path)
        result.rules.push({ folder: path, template: template.value })
      }
      return result
    },
  })
}
