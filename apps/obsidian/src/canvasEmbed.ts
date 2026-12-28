import { CANVAS_EXTENSION } from '@opal/core/modules'
import { type App, Component, Keymap, type Plugin, type TFile } from 'obsidian'

interface EmbedContext {
  containerEl: HTMLElement
  sourcePath?: string
}

type EmbedCreator = (context: EmbedContext, file: TFile) => Component & { loadFile(): void }

/**
 * Obsidian's own Canvas and Bases draw their embeds through this registry, which covers reading
 * view and Live Preview. It is missing from the public typings, so its absence must be harmless:
 * the note then shows Obsidian's plain file link.
 */
interface EmbedRegistry {
  isExtensionRegistered(extension: string): boolean
  registerExtension(extension: string, creator: EmbedCreator): void
  unregisterExtension(extension: string): void
}

export class CanvasEmbeds {
  private readonly shown = new Set<CanvasEmbed>()

  constructor(plugin: Plugin, enabled: () => boolean) {
    const { app } = plugin
    const registry = (app as App & { embedRegistry?: EmbedRegistry }).embedRegistry
    if (!registry?.registerExtension || registry.isExtensionRegistered(CANVAS_EXTENSION)) return
    registry.registerExtension(
      CANVAS_EXTENSION,
      (context, file) => new CanvasEmbed(app, context, file, enabled, this.shown),
    )
    plugin.register(() => registry.unregisterExtension(CANVAS_EXTENSION))
  }

  refresh() {
    for (const embed of this.shown) embed.loadFile()
  }
}

class CanvasEmbed extends Component {
  private url?: string
  /** Identifies the newest draw; a slower, older one must not replace its picture. */
  private revision = 0
  private dark = false

  constructor(
    private readonly app: App,
    private readonly context: EmbedContext,
    private readonly file: TFile,
    private readonly enabled: () => boolean,
    private readonly shown: Set<CanvasEmbed>,
  ) {
    super()
  }

  onload() {
    const { containerEl: el } = this.context
    this.shown.add(this)
    el.addClass('opal-canvas-embed')
    el.setAttrs({ role: 'link', tabindex: '0', 'aria-label': `Open ${this.file.basename}` })
    this.registerDomEvent(el, 'click', (event) => this.open(event))
    this.registerDomEvent(el, 'keydown', (event) => {
      if (event.key === 'Enter' && event.target === el) this.open(event)
    })
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (file === this.file) this.loadFile()
      }),
    )
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        if (this.dark !== this.isDark()) this.loadFile()
      }),
    )
  }

  onunload() {
    this.revision++
    this.shown.delete(this)
    this.release()
  }

  loadFile() {
    void this.draw(++this.revision)
  }

  private isDark() {
    return this.context.containerEl.doc.body.hasClass('theme-dark')
  }

  private open(event: MouseEvent | KeyboardEvent) {
    // Live Preview would otherwise also move the cursor into the link.
    event.preventDefault()
    event.stopPropagation()
    void this.app.workspace.getLeaf(Keymap.isModEvent(event)).openFile(this.file)
  }

  private async draw(revision: number) {
    if (!this.enabled()) {
      this.message('Opal Canvas is disabled.')
      return
    }
    this.dark = this.isDark()
    try {
      // Dynamic for the same reason as the editor in canvas.ts: the drawing code
      // initializes on the first board shown, not at plugin load.
      const { canvasPicture } = await import('@opal/canvas-ui/export')
      const source = await this.app.vault.cachedRead(this.file)
      const picture = await canvasPicture(source, this.dark ? 'dim' : 'light')
      if (revision !== this.revision) return
      if (!picture) {
        this.message(`${this.file.basename} is empty.`)
        return
      }
      const { containerEl: el } = this.context
      this.release()
      this.url = URL.createObjectURL(picture)
      el.empty()
      const image = el.createEl('img', { attr: { src: this.url, alt: this.file.basename } })
      const width = Number(el.getAttribute('width'))
      if (width > 0) image.width = width
    } catch {
      if (revision === this.revision) this.message(`Could not show ${this.file.basename}.`)
    }
  }

  private message(text: string) {
    this.release()
    this.context.containerEl.empty()
    this.context.containerEl.createDiv({ cls: 'opal-canvas-status', text })
  }

  private release() {
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = undefined
  }
}
