/// <reference lib="dom" />

import { makeElement } from '@opal/dom'

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Checks the method, not the class: a pop-out's elements have their own constructors. */
export function canFocus(element: Element | null): element is Element & HTMLOrSVGElement {
  return element !== null && 'focus' in element && typeof element.focus === 'function'
}

// A planner may live in an Obsidian pop-out with its own document.
export function controls(root: HTMLElement) {
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) {
    const node = makeElement(root.ownerDocument, tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function button(text: string, action: () => void, className = '') {
    const node = element('button', `op-button ${className}`.trim(), text)
    node.type = 'button'
    node.addEventListener('click', action)
    return node
  }

  function field(text: string, input: HTMLElement) {
    const label = element('label', 'op-field')
    label.append(element('span', '', text), input)
    return label
  }

  function input(name: string, value = '', type = 'text') {
    const node = element('input', 'op-input')
    node.type = type
    node.name = name
    node.value = value
    return node
  }

  function option(value: string, label: string) {
    const node = element('option', '', label)
    node.value = value
    return node
  }

  function select(name: string, entries: Record<string, string>, value: string) {
    const node = element('select', 'op-input')
    node.name = name
    for (const [key, label] of Object.entries(entries)) node.append(option(key, label))
    node.value = value
    return node
  }

  return { element, button, field, input, option, select }
}

export function plannerDialog(root: HTMLElement, title: string, submitLabel: string) {
  const { element, button } = controls(root)
  const dialog = element('dialog', 'op-dialog')
  dialog.setAttribute('aria-label', title)
  const form = element('form', 'op-form')
  const body = element('fieldset', 'op-fields')
  const error = element('div', 'op-error')
  error.setAttribute('role', 'alert')
  error.tabIndex = -1
  const footer = element('div', 'op-actions')
  const close = () => dialog.close()
  const cancel = button('Cancel', close)
  const submit = element('button', 'op-button op-primary', submitLabel)
  submit.type = 'submit'
  footer.append(cancel, submit)
  form.append(element('h2', 'op-heading', title), body, error, footer)
  dialog.append(form)
  const doc = root.ownerDocument
  const opener = doc.activeElement
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove()
      if ((!opener?.isConnected || opener.closest('[hidden]')) && doc.activeElement === doc.body) {
        root.querySelector<HTMLElement>('[data-op-focus-fallback]')?.focus()
      }
    },
    { once: true },
  )
  dialog.addEventListener('cancel', (event) => {
    if (submit.disabled) event.preventDefault()
  })

  function show(save: (event: SubmitEvent) => void | Promise<void>) {
    const actions = footer.querySelectorAll('button')
    function setSaving(saving: boolean) {
      body.disabled = saving
      form.setAttribute('aria-busy', String(saving))
      for (const action of actions) action.disabled = saving
      submit.textContent = saving ? 'Saving…' : submitLabel
    }
    async function handleSubmit(event: SubmitEvent) {
      event.preventDefault()
      if (submit.disabled) return
      error.textContent = ''
      try {
        const result = save(event)
        if (result) {
          setSaving(true)
          await result
        }
        close()
      } catch (reason) {
        setSaving(false)
        error.textContent = errorText(reason)
        error.focus()
      }
    }
    form.addEventListener('submit', (event) => void handleSubmit(event))
    root.append(dialog)
    dialog.showModal()
  }

  return { body, footer, show, close }
}
