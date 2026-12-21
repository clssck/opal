import { NgramModel } from '@opal/core/ngram'
import type { TFile, Vault } from 'obsidian'
import type { IndexCache } from './indexCache'
import { VaultIndex } from './vaultIndex'

export class VaultWordIndex extends VaultIndex<string> {
  private model?: NgramModel

  constructor(vault: Vault, cache?: IndexCache) {
    super(vault, 0, cache)
  }

  start(): void {
    if (this.model) return
    this.model = new NgramModel()
    super.start()
  }

  stop(): void {
    super.stop()
    this.model = undefined
  }

  complete(context: string[], prefix: string, limit: number): Promise<string[]> {
    return Promise.resolve(this.model?.complete(context, prefix, limit) ?? [])
  }

  protected restore(file: TFile, data: unknown) {
    return typeof data === 'string' ? this.parse(file, data) : undefined
  }

  protected parse(
    _file: TFile,
    text: string,
    previous?: string,
    save?: (data: string) => void,
  ): string {
    if (text === previous) {
      save?.(previous)
      return previous
    }
    if (previous !== undefined) this.model?.remove(previous)
    if (!save) {
      this.model?.add(text)
      return text
    }
    // Store only the indexed phrases, not frontmatter, code or markup.
    // Newlines preserve phrase boundaries when replaying or removing counts.
    const phrases: string[] = []
    this.model?.add(text, (words) => phrases.push(words.join(' ')))
    const prose = phrases.join('\n')
    save(prose)
    return prose
  }

  protected remove(text: string): void {
    this.model?.remove(text)
  }
}
