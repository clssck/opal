import type { LucideIcon } from 'lucide-solid'
import BookText from 'lucide-solid/icons/book-text'
import Braces from 'lucide-solid/icons/braces'
import Database from 'lucide-solid/icons/database'
import File from 'lucide-solid/icons/file'
import FileArchive from 'lucide-solid/icons/file-archive'
import FileCode from 'lucide-solid/icons/file-code'
import FileLock from 'lucide-solid/icons/file-lock'
import FileMusic from 'lucide-solid/icons/file-music'
import FileText from 'lucide-solid/icons/file-text'
import FileType from 'lucide-solid/icons/file-type'
import Film from 'lucide-solid/icons/film'
import Folder from 'lucide-solid/icons/folder'
import FolderOpen from 'lucide-solid/icons/folder-open'
import Image from 'lucide-solid/icons/image'
import Package from 'lucide-solid/icons/package'
import Palette from 'lucide-solid/icons/palette'
import Sheet from 'lucide-solid/icons/sheet'
import Type from 'lucide-solid/icons/type'
import { extensionCandidates } from '../match'
import type { IconCtx, IconTheme, IconTone, ResolvedIcon } from '../types'

interface Glyph {
  icon: LucideIcon
  tone: IconTone
}

// Expand a category (one glyph, many extensions) into per-ext table entries so
// EXT_GLYPH stays a single static keyed lookup. Used ~13x in lockstep below.
const group = (icon: LucideIcon, tone: IconTone, exts: string[]): Record<string, Glyph> =>
  Object.fromEntries(exts.map((e) => [e, { icon, tone }]))

const EXT_GLYPH: Record<string, Glyph> = {
  ...group(FileText, 'md', ['md', 'mdx', 'markdown']),
  ...group(Image, 'image', [
    'png',
    'jpg',
    'jpeg',
    'gif',
    'svg',
    'webp',
    'avif',
    'bmp',
    'ico',
    'tif',
    'tiff',
  ]),
  ...group(FileMusic, 'media', ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac']),
  ...group(Film, 'media', ['mp4', 'mov', 'mkv', 'webm', 'avi', 'wmv']),
  ...group(FileArchive, 'archive', ['zip', 'tar', 'gz', 'tgz', 'rar', '7z', 'bz2', 'xz']),
  ...group(Palette, 'style', ['css', 'scss', 'sass', 'less', 'styl']),
  ...group(Sheet, 'data', ['csv', 'tsv', 'xls', 'xlsx']),
  ...group(Braces, 'data', ['json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'ini', 'env']),
  ...group(FileText, 'doc', ['doc', 'docx', 'rtf', 'odt', 'ppt', 'pptx', 'epub']),
  ...group(Type, 'font', ['ttf', 'otf', 'woff', 'woff2', 'eot']),
  ...group(Database, 'db', ['db', 'sqlite', 'sql']),
  ...group(FileType, 'pdf', ['pdf']),
  ...group(FileCode, 'code', [
    'ts',
    'tsx',
    'js',
    'jsx',
    'mjs',
    'cjs',
    'mts',
    'cts',
    'py',
    'rb',
    'php',
    'java',
    'kt',
    'kts',
    'swift',
    'c',
    'h',
    'cpp',
    'cc',
    'hpp',
    'cs',
    'go',
    'rs',
    'dart',
    'lua',
    'r',
    'jl',
    'ex',
    'exs',
    'erl',
    'clj',
    'hs',
    'ml',
    'nim',
    'nix',
    'zig',
    'vue',
    'svelte',
    'astro',
    'sh',
    'bash',
    'zsh',
    'fish',
    'ps1',
    'bat',
    'cmd',
    'graphql',
    'gql',
    'wasm',
    'html',
    'htm',
  ]),
}

const LOCK_GLYPH: Glyph = { icon: FileLock, tone: 'lock' }
const FILE_GLYPH: Glyph = { icon: File, tone: 'default' }

const NAME_GLYPH: Record<string, Glyph> = {
  'package.json': { icon: Package, tone: 'data' },
  'package-lock.json': { icon: Package, tone: 'data' },
  readme: { icon: BookText, tone: 'md' },
  'readme.md': { icon: BookText, tone: 'md' },
  license: LOCK_GLYPH,
  'license.md': LOCK_GLYPH,
}

// Shared lucide mapping behind the "Minimal" (monochrome) and "Colorful" (tinted)
// themes — identical glyphs/tones; only the colour treatment differs, and that is
// pure CSS keyed off the explorer's data-icon-theme. Material is the asset-based
// theme; this is the dependency-free pair.
function lucideResolve(ctx: IconCtx): ResolvedIcon {
  if (ctx.kind === 'folder') {
    return { kind: 'lucide', icon: ctx.expanded ? FolderOpen : Folder, tone: 'folder' }
  }
  const name = ctx.name.toLowerCase()
  const byName = NAME_GLYPH[name] ?? (name.endsWith('.lock') ? LOCK_GLYPH : undefined)
  if (byName) return { kind: 'lucide', icon: byName.icon, tone: byName.tone }
  const ext = ctx.ext || extensionCandidates(ctx.name)[0] || ''
  const glyph = EXT_GLYPH[ext] ?? FILE_GLYPH
  return { kind: 'lucide', icon: glyph.icon, tone: glyph.tone }
}

export const minimalTheme: IconTheme = { id: 'minimal', label: 'Minimal', resolve: lucideResolve }
export const colorfulTheme: IconTheme = {
  id: 'colorful',
  label: 'Colorful',
  resolve: lucideResolve,
}
