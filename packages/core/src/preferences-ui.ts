/// <reference lib="dom" />

import { controls } from './planner/dashboard-ui'
import { describePreferences, PREFERENCES_PATH, type PortablePreferences } from './preferences'

/** Resolve true only when the user accepts replacing local settings with this file. */
export function confirmPreferences(
  root: HTMLElement,
  preferences: PortablePreferences,
): Promise<boolean> {
  const { element, button } = controls(root)
  const doc = root.ownerDocument
  const modal = element('dialog', 'opal-template-dialog')
  modal.setAttribute('aria-label', 'Load settings from vault')
  const form = element('form')
  const body = element('div', 'ot-body')
  const footer = element('div', 'ot-actions')
  const { rules, folder } = preferences.templates
  const list = element('ul')
  for (const rule of rules) {
    list.append(element('li', '', `${rule.folder || 'Whole vault'} → ${rule.template}`))
  }
  body.append(
    element('h2', '', 'Load settings from vault?'),
    element(
      'p',
      '',
      `${PREFERENCES_PATH} contains ${describePreferences(preferences)}. Loading replaces this device’s task statuses, saved filters and folder template rules. Template rules apply to new notes, so load only a file you trust.`,
    ),
    element('p', '', `Template library: ${folder}`),
  )
  if (rules.length) body.append(list)
  const submit = element('button', 'op-button', 'Replace settings')
  submit.type = 'submit'
  const cancel = button('Cancel', () => modal.close())
  footer.append(cancel, submit)
  form.append(body, footer)
  modal.append(form)
  modal.addEventListener('keydown', (event) => event.stopPropagation())
  modal.addEventListener('focusin', (event) => event.stopPropagation())
  modal.addEventListener('cancel', (event) => {
    event.preventDefault()
    modal.close()
  })
  const opener = doc.querySelector<HTMLElement | SVGElement>(':focus')
  return new Promise((resolve) => {
    let accepted = false
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      event.stopPropagation()
      accepted = true
      modal.close()
    })
    modal.addEventListener(
      'close',
      () => {
        modal.remove()
        if (doc.activeElement === doc.body && opener?.isConnected) {
          opener.focus({ preventScroll: true })
        }
        resolve(accepted)
      },
      { once: true },
    )
    root.append(modal)
    modal.showModal()
    cancel.focus()
  })
}
