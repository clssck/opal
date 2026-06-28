import type { LucideIcon } from 'lucide-solid'
import type { Flavor } from '../theme/catppuccin'

// Minimal description of a tree entry the resolver needs — decoupled from the
// vault domain types so a theme is just a pure (ctx) -> icon function.
export interface IconCtx {
  kind: 'file' | 'folder'
  /** Full entry name incl. extension, e.g. "package.json" / "src". */
  name: string
  /** Lowercase extension without the dot; '' for folders / extensionless files. */
  ext: string
  /** Folder open state (ignored for files). */
  expanded: boolean
  /** Active Catppuccin flavor; only the Catppuccin pack reads it (others ignore). */
  flavor?: Flavor
}

// Colour bucket for the monochrome (lucide) themes; mapped to a CSS colour per
// theme via the explorer's data-icon-theme attribute.
export type IconTone =
  | 'default'
  | 'folder'
  | 'md'
  | 'image'
  | 'pdf'
  | 'code'
  | 'data'
  | 'style'
  | 'media'
  | 'archive'
  | 'doc'
  | 'font'
  | 'db'
  | 'lock'

export type ResolvedIcon =
  | { kind: 'svg'; markup: string }
  | { kind: 'lucide'; icon: LucideIcon; tone: IconTone }

export interface IconTheme {
  id: string
  label: string
  resolve(ctx: IconCtx): ResolvedIcon
}
