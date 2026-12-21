import {
  acceptCompletion,
  autocompletion,
  completionStatus,
  startCompletion,
  type CompletionContext,
} from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { EditorState, Prec } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import {
  noteWordCompletions,
  snippetCompletions,
  vaultWordCompletions,
} from '@opal/core/completion'
import { DEFAULT_WRITING, WORD_COMPLETION_SOURCES, type WritingSettings } from '@opal/core/modules'
import { parseSnippets, type Snippet, snippetsProblem, validSnippetPath } from '@opal/core/snippets'
import {
  ButtonComponent,
  editorInfoField,
  Notice,
  type Plugin,
  Setting,
  TextComponent,
} from 'obsidian'
import { editSnippets } from './snippetFile'
import type { IndexCache } from './indexCache'
import { VaultWordIndex } from './wordIndex'

function prose(context: CompletionContext) {
  const { state, pos } = context
  if (!state.field(editorInfoField, false)?.file) return false
  // Obsidian uses token classes instead of the Web editor's Markdown node names.
  const token = syntaxTree(state).resolveInner(pos, -1).name
  return !/(?:codeblock|inline-code|frontmatter|math|hmd-internal-link|hashtag)/i.test(token)
}

export class Writing {
  private readonly index: VaultWordIndex
  private ready = false
  private revision = 0
  private snippets: Snippet[] = []
  private problem: string | null = null
  settings: WritingSettings

  constructor(
    private readonly plugin: Plugin,
    saved: Partial<WritingSettings> | undefined,
    private readonly save: () => void,
    cache?: IndexCache,
  ) {
    const path = saved?.snippetsPath
    this.settings = {
      wordCompletion:
        WORD_COMPLETION_SOURCES.find((mode) => mode === saved?.wordCompletion) ??
        DEFAULT_WRITING.wordCompletion,
      snippetsPath:
        typeof path !== 'string'
          ? DEFAULT_WRITING.snippetsPath
          : validSnippetPath(path)
            ? path
            : '',
    }
    const { vault, workspace } = plugin.app
    this.index = new VaultWordIndex(vault, cache)
    let disposed = false
    plugin.register(() => {
      disposed = true
      this.ready = false
      this.revision++
      this.index.stop()
    })
    workspace.onLayoutReady(() => {
      if (disposed) return
      this.ready = true
      if (this.settings.wordCompletion === 'vault') this.index.start()
      void this.reload()
    })
    const changed = (file: { path: string }, oldPath?: string) => {
      const path = this.settings.snippetsPath
      if (path && (file.path === path || oldPath === path)) void this.reload(true)
    }
    plugin.registerEvent(vault.on('create', changed))
    plugin.registerEvent(vault.on('modify', changed))
    plugin.registerEvent(vault.on('delete', changed))
    plugin.registerEvent(vault.on('rename', changed))

    const words = (context: CompletionContext) => {
      if (!this.ready || this.settings.wordCompletion === 'off' || !prose(context)) return null
      return this.settings.wordCompletion === 'vault'
        ? vaultWordCompletions(context, this.index)
        : noteWordCompletions(context)
    }
    const substitutions = (context: CompletionContext) =>
      this.ready && this.snippets.length && prose(context)
        ? snippetCompletions(context, () => this.snippets)
        : null
    // Extend language data instead of overriding other plugins' completion sources.
    plugin.registerEditorExtension([
      EditorState.languageData.of(() => [{ autocomplete: substitutions }, { autocomplete: words }]),
      autocompletion({
        icons: false,
        interactionDelay: 0,
        maxRenderedOptions: 20,
        // Obsidian hides all completion details by default. Reveal only our expansions.
        optionClass: (option) => (option.type === 'opal-substitution' ? 'opal-substitution' : ''),
      }),
      Prec.highest(
        keymap.of([
          {
            key: 'Tab',
            run: (view) => acceptCompletion(view) || completionStatus(view.state) === 'pending',
          },
          {
            key: 'Ctrl-Space',
            run: (view) => this.settings.wordCompletion !== 'off' && startCompletion(view),
          },
        ]),
      ),
    ])
  }

  // `report` raises a notice for a file edited outside the dialog that Opal
  // can only partly use; startup stays quiet.
  private async reload(report = false) {
    const revision = ++this.revision
    const path = this.settings.snippetsPath
    this.snippets = []
    if (!this.ready || !path) return
    const { vault } = this.plugin.app
    const file = vault.getFileByPath(path)
    if (!file) return
    try {
      const text = await vault.cachedRead(file)
      if (revision !== this.revision) return
      this.snippets = parseSnippets(text)
      // Autosave while typing repeats the same complaint; say it once per change.
      const problem = snippetsProblem(text)
      if (report && problem && problem !== this.problem) {
        new Notice(`${path}: ${problem}. Invalid entries are not used.`)
      }
      this.problem = problem
    } catch {
      if (revision === this.revision) new Notice(`Could not read ${path}.`)
    }
  }

  display(container: HTMLElement) {
    new Setting(container).setName('Writing').setHeading()
    new Setting(container)
      .setName('Word completion')
      .setDesc(
        'Whole vault learns locally from your notes. Press Ctrl+Space after a space to predict the next word.',
      )
      .addDropdown((menu) => {
        menu.addOptions({ vault: 'Whole vault', note: 'This note', off: 'Off' })
        menu.selectEl.setAttribute('aria-label', 'Word completion')
        menu.setValue(this.settings.wordCompletion).onChange((value) => {
          const mode = WORD_COMPLETION_SOURCES.find((item) => item === value)
          if (!mode || mode === this.settings.wordCompletion) return
          this.settings = { ...this.settings, wordCompletion: mode }
          if (mode === 'vault' && this.ready) this.index.start()
          else this.index.stop()
          this.save()
        })
      })
    const row = new Setting(container)
      .setName('Snippets file')
      .setDesc('Tab or Enter expands a trigger. Leave the path blank to disable substitutions.')
    const error = container.createDiv({ cls: 'opal-writing-error', attr: { role: 'alert' } })
    const field = new TextComponent(row.controlEl)
    field.inputEl.setAttribute('aria-label', 'Snippets file')
    field.setPlaceholder(DEFAULT_WRITING.snippetsPath).setValue(this.settings.snippetsPath)
    const edit = new ButtonComponent(row.controlEl)
      .setButtonText('Edit')
      .setDisabled(!this.settings.snippetsPath)
    field.onChange((value) => {
      const path = value.trim()
      const valid = validSnippetPath(path)
      edit.setDisabled(!valid || !path)
      error.setText(
        valid ? '' : 'Choose a vault-relative .yaml or .yml file, e.g. Writing/snippets.yaml.',
      )
      field.inputEl.setAttribute('aria-invalid', String(!valid))
    })
    field.inputEl.addEventListener('change', () => {
      const path = field.getValue().trim()
      if (!validSnippetPath(path) || path === this.settings.snippetsPath) return
      this.settings = { ...this.settings, snippetsPath: path }
      this.save()
      void this.reload()
    })
    edit.onClick(async () => {
      const section = container.createDiv()
      field.setDisabled(true)
      edit.setDisabled(true)
      error.empty()
      const close = () => {
        section.remove()
        field.setDisabled(false)
        edit.setDisabled(false)
        edit.buttonEl.focus()
      }
      try {
        await editSnippets(section, this.plugin.app.vault, this.settings.snippetsPath, close)
      } catch {
        close()
        error.setText('Could not open the snippets file.')
      }
    })
  }
}
