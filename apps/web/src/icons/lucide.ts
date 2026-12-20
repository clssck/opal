import * as glyphs from 'lucide'
import { type Component, createRenderEffect } from 'solid-js'

export type LucideIcon = Component<{
  size?: number | string
  class?: string
  'aria-hidden'?: 'true' | 'false'
}>

// Lucide owns the static SVG geometry. Only the host attributes are reactive.
function icon(node: glyphs.IconNode, name: string): LucideIcon {
  return (props) => {
    const svg = glyphs.createElement(node)
    createRenderEffect(
      () => [props.size ?? 24, props.class, props['aria-hidden'] ?? 'true'] as const,
      ([size, classes, hidden]) => {
        svg.setAttribute('width', String(size))
        svg.setAttribute('height', String(size))
        svg.setAttribute('aria-hidden', hidden)
        svg.setAttribute('class', `lucide lucide-${name}${classes ? ` ${classes}` : ''}`)
      },
    )
    return svg
  }
}

export const BookOpen = /* @__PURE__ */ icon(glyphs.BookOpen, 'book-open')
export const BookText = /* @__PURE__ */ icon(glyphs.BookText, 'book-text')
export const Braces = /* @__PURE__ */ icon(glyphs.Braces, 'braces')
export const Brackets = /* @__PURE__ */ icon(glyphs.Brackets, 'brackets')
export const Check = /* @__PURE__ */ icon(glyphs.Check, 'check')
export const ChevronDown = /* @__PURE__ */ icon(glyphs.ChevronDown, 'chevron-down')
export const ChevronRight = /* @__PURE__ */ icon(glyphs.ChevronRight, 'chevron-right')
export const ChevronUp = /* @__PURE__ */ icon(glyphs.ChevronUp, 'chevron-up')
export const ChevronsDown = /* @__PURE__ */ icon(glyphs.ChevronsDown, 'chevrons-down')
export const ChevronsUp = /* @__PURE__ */ icon(glyphs.ChevronsUp, 'chevrons-up')
export const Code = /* @__PURE__ */ icon(glyphs.Code, 'code')
export const Command = /* @__PURE__ */ icon(glyphs.Command, 'command')
export const Database = /* @__PURE__ */ icon(glyphs.Database, 'database')
export const Equal = /* @__PURE__ */ icon(glyphs.Equal, 'equal')
export const File = /* @__PURE__ */ icon(glyphs.File, 'file')
export const FileArchive = /* @__PURE__ */ icon(glyphs.FileArchive, 'file-archive')
export const FileCode = /* @__PURE__ */ icon(glyphs.FileCode, 'file-code')
export const FileLock = /* @__PURE__ */ icon(glyphs.FileLock, 'file-lock')
export const FileMusic = /* @__PURE__ */ icon(glyphs.FileMusic, 'file-music')
export const FilePlus = /* @__PURE__ */ icon(glyphs.FilePlus, 'file-plus')
export const FileText = /* @__PURE__ */ icon(glyphs.FileText, 'file-text')
export const FileType = /* @__PURE__ */ icon(glyphs.FileType, 'file-type')
export const Film = /* @__PURE__ */ icon(glyphs.Film, 'film')
export const Folder = /* @__PURE__ */ icon(glyphs.Folder, 'folder')
export const FolderOpen = /* @__PURE__ */ icon(glyphs.FolderOpen, 'folder-open')
export const FolderPlus = /* @__PURE__ */ icon(glyphs.FolderPlus, 'folder-plus')
export const Heading1 = /* @__PURE__ */ icon(glyphs.Heading1, 'heading-1')
export const Heading2 = /* @__PURE__ */ icon(glyphs.Heading2, 'heading-2')
export const Heading3 = /* @__PURE__ */ icon(glyphs.Heading3, 'heading-3')
export const Highlighter = /* @__PURE__ */ icon(glyphs.Highlighter, 'highlighter')
export const Image = /* @__PURE__ */ icon(glyphs.Image, 'image')
export const Italic = /* @__PURE__ */ icon(glyphs.Italic, 'italic')
export const LetterB = /* @__PURE__ */ icon(glyphs.LetterB, 'letter-b')
export const Link = /* @__PURE__ */ icon(glyphs.Link, 'link')
export const LinkHorizontal = /* @__PURE__ */ icon(glyphs.LinkHorizontal, 'link-horizontal')
export const List = /* @__PURE__ */ icon(glyphs.List, 'list')
export const ListChecks = /* @__PURE__ */ icon(glyphs.ListChecks, 'list-checks')
export const ListOrdered = /* @__PURE__ */ icon(glyphs.ListOrdered, 'list-ordered')
export const ListTree = /* @__PURE__ */ icon(glyphs.ListTree, 'list-tree')
export const Maximize2 = /* @__PURE__ */ icon(glyphs.Maximize2, 'maximize-2')
export const Minus = /* @__PURE__ */ icon(glyphs.Minus, 'minus')
export const Package = /* @__PURE__ */ icon(glyphs.Package, 'package')
export const Palette = /* @__PURE__ */ icon(glyphs.Palette, 'palette')
export const PanelLeft = /* @__PURE__ */ icon(glyphs.PanelLeft, 'panel-left')
export const PanelRight = /* @__PURE__ */ icon(glyphs.PanelRight, 'panel-right')
export const PenLine = /* @__PURE__ */ icon(glyphs.PenLine, 'pen-line')
export const Pencil = /* @__PURE__ */ icon(glyphs.Pencil, 'pencil')
export const Plus = /* @__PURE__ */ icon(glyphs.Plus, 'plus')
export const Quote = /* @__PURE__ */ icon(glyphs.Quote, 'quote')
export const Search = /* @__PURE__ */ icon(glyphs.Search, 'search')
export const Settings = /* @__PURE__ */ icon(glyphs.Settings, 'settings')
export const Sheet = /* @__PURE__ */ icon(glyphs.Sheet, 'sheet')
export const SlidersHorizontal = /* @__PURE__ */ icon(
  glyphs.SlidersHorizontal,
  'sliders-horizontal',
)
export const SquareAxisHorizontal = /* @__PURE__ */ icon(
  glyphs.SquareAxisHorizontal,
  'square-axis-horizontal',
)
export const SquareAxisVertical = /* @__PURE__ */ icon(
  glyphs.SquareAxisVertical,
  'square-axis-vertical',
)
export const Strikethrough = /* @__PURE__ */ icon(glyphs.Strikethrough, 'strikethrough')
export const Tags = /* @__PURE__ */ icon(glyphs.Tags, 'tags')
export const Target = /* @__PURE__ */ icon(glyphs.Target, 'target')
export const Trash = /* @__PURE__ */ icon(glyphs.Trash, 'trash')
export const Type = /* @__PURE__ */ icon(glyphs.Type, 'type')
export const X = /* @__PURE__ */ icon(glyphs.X, 'x')
