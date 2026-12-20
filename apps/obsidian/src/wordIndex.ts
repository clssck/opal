import { NgramModel } from '@opal/core/ngram'
import type { TFile, Vault } from 'obsidian'
import { VaultIndex } from './vaultIndex'

export class VaultWordIndex extends VaultIndex<string> {
  private model?: NgramModel

  constructor(vault: Vault) {
    super(vault)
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

  protected parse(_file: TFile, text: string, previous?: string): string {
    if (text !== previous) {
      // Keep the last indexed text so edits can undo its exact counts.
      if (previous !== undefined) this.model?.remove(previous)
      this.model?.add(text)
    }
    return text
  }

  protected remove(text: string): void {
    this.model?.remove(text)
  }
}
