import { DEFAULT_SNIPPETS_TEMPLATE, parseSnippetsStrict } from '@opal/core/snippets'
import { ButtonComponent, Setting, type Vault } from 'obsidian'

export function validSnippetPath(path: string) {
  return (
    !path ||
    (/\.ya?ml$/i.test(path) &&
      !/[\\:\p{Cc}]/u.test(path) &&
      path.split('/').every((part) => part && part.trim() === part && !part.startsWith('.')))
  )
}

/** Edit in the settings window: Obsidian doesn't have a built-in YAML file view. */
export async function editSnippets(
  container: HTMLElement,
  vault: Vault,
  path: string,
  close: () => void,
) {
  const file = vault.getFileByPath(path)
  const source = file ? await vault.read(file) : DEFAULT_SNIPPETS_TEMPLATE
  if (!container.isConnected) return
  new Setting(container)
    .setName(file ? `Edit ${path}` : `Create ${path}`)
    .setDesc('One trigger: expansion per line. Quote values containing a colon or #.')
  const input = container.createEl('textarea', { cls: 'opal-snippets-input' })
  input.setAttribute('aria-label', 'YAML substitutions')
  input.spellcheck = false
  input.value = source
  const error = container.createDiv({ cls: 'opal-writing-error', attr: { role: 'alert' } })
  const actions = new Setting(container)
  const cancel = new ButtonComponent(actions.controlEl).setButtonText('Cancel').onClick(close)
  const save = new ButtonComponent(actions.controlEl)
    .setButtonText(file ? 'Save' : 'Create')
    .setCta()
  save.onClick(async () => {
    const text = input.value
    try {
      parseSnippetsStrict(text)
    } catch {
      error.setText(
        'Use a YAML map of letters, numbers or underscores to plain text, e.g. btw: by the way.',
      )
      input.setAttribute('aria-invalid', 'true')
      input.focus()
      return
    }
    error.empty()
    input.removeAttribute('aria-invalid')
    save.setDisabled(true)
    cancel.setDisabled(true)
    input.disabled = true
    try {
      if (file) {
        await vault.process(file, (current) => {
          if (file.path !== path || current !== source) throw new Error('Snippets changed')
          return text
        })
      } else {
        const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')))
        if (folder && !vault.getFolderByPath(folder)) await vault.createFolder(folder)
        await vault.create(path, text)
      }
      close()
    } catch {
      error.setText(
        'Could not save. Check the file for changes and reopen it before editing again.',
      )
      cancel.setDisabled(false)
      input.disabled = false
      input.readOnly = true
    }
  })
  input.focus()
}
