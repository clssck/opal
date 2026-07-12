import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { type Flavor, PALETTES, type Palette } from '../theme/catppuccin'

// Shared by every EditorPane instance. A cached EditorState can outlive the pane
// that created it, so a per-pane compartment cannot reconfigure that state when
// another pane restores it.
export const editorThemeCompartment = new Compartment()

export function editorThemeForFlavor(flavor: Flavor): Extension {
  return catppuccinEditorTheme(PALETTES[flavor], flavor !== 'latte')
}

// A complete Catppuccin theme for CodeMirror: chrome (EditorView.theme) plus
// syntax token colors (HighlightStyle) for the Lezer markdown grammar. Built
// from a Palette so it can swap live via a Compartment on flavor change. Kept as
// one builder because both halves share the palette and ship together.
export function catppuccinEditorTheme(p: Palette, dark: boolean): Extension {
  const theme = EditorView.theme(
    {
      '&': {
        color: p.text,
        backgroundColor: p.base,
        height: '100%',
        fontSize: 'var(--opal-font-size, 15px)',
      },
      '.cm-content': {
        caretColor: p.rosewater,
        lineHeight: 'var(--reading-line-height)',
        maxWidth: 'var(--readable-width)',
        margin: '0 auto',
        padding: '24px 32px',
      },
      '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'var(--reading-line-height)' },
      '&.cm-focused': { outline: 'none' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: p.rosewater, borderLeftWidth: '2px' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: `${p.surface2}99`,
      },
      '.cm-selectionMatch': { backgroundColor: `${p.surface1}88` },
      '.cm-activeLine': { backgroundColor: `${p.surface0}66` },
      '.cm-gutters': { backgroundColor: p.base, color: p.overlay0, border: 'none' },
      '.cm-foldPlaceholder': { backgroundColor: p.surface0, color: p.subtext0, border: 'none' },
      '.cm-panels': { backgroundColor: p.mantle, color: p.text },
      '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${p.surface0}` },
      '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${p.surface0}` },
      '.cm-textfield': {
        backgroundColor: p.base,
        color: p.text,
        border: `1px solid ${p.surface1}`,
        borderRadius: '6px',
      },
      '.cm-button': {
        backgroundColor: p.surface0,
        color: p.text,
        border: `1px solid ${p.surface1}`,
        borderRadius: '6px',
        backgroundImage: 'none',
      },
      '.cm-searchMatch': {
        backgroundColor: `${p.yellow}40`,
        outline: `1px solid ${p.yellow}99`,
      },
      '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: `${p.peach}66` },
      '.cm-tooltip': {
        backgroundColor: p.mantle,
        color: p.text,
        border: `1px solid ${p.surface1}`,
        borderRadius: '8px',
        boxShadow: '0 6px 24px rgba(0, 0, 0, 0.28)',
      },
      '.cm-tooltip.cm-tooltip-autocomplete > ul': {
        fontFamily: 'var(--font-ui)',
        fontSize: '13px',
        maxHeight: '16em',
      },
      '.cm-tooltip-autocomplete > ul > li': { padding: '3px 10px' },
      '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
        backgroundColor: p.surface1,
        color: p.text,
      },
      '.cm-completionLabel': { color: p.text },
      '.cm-completionDetail': { color: p.overlay1, fontStyle: 'italic', marginLeft: '1em' },
      '.cm-completionMatchedText': { color: p.blue, textDecoration: 'none', fontWeight: '600' },
      '.cm-tooltip-autocomplete::after': {
        content: '"⇥ Tab to complete"',
        display: 'block',
        padding: '4px 10px',
        borderTop: `1px solid ${p.surface1}`,
        color: p.overlay0,
        fontSize: '11px',
      },
    },
    { dark },
  )

  const highlight = HighlightStyle.define([
    { tag: [t.heading1, t.heading2], color: p.mauve, fontWeight: '700' },
    { tag: [t.heading3, t.heading4], color: p.blue, fontWeight: '600' },
    { tag: [t.heading5, t.heading6, t.heading], color: p.sapphire, fontWeight: '600' },
    { tag: t.strong, color: p.peach, fontWeight: '700' },
    { tag: t.emphasis, color: p.yellow, fontStyle: 'italic' },
    { tag: t.strikethrough, color: p.overlay1, textDecoration: 'line-through' },
    { tag: [t.link, t.url], color: p.blue, textDecoration: 'underline' },
    { tag: t.monospace, color: p.green },
    { tag: t.quote, color: p.subtext0, fontStyle: 'italic' },
    { tag: [t.list, t.contentSeparator], color: p.teal },
    { tag: t.processingInstruction, color: p.overlay1 },
    { tag: t.labelName, color: p.flamingo },
    { tag: t.comment, color: p.overlay0, fontStyle: 'italic' },
    { tag: t.meta, color: p.subtext0 },
    { tag: t.keyword, color: p.mauve },
    { tag: [t.atom, t.bool], color: p.red },
    { tag: [t.string, t.special(t.string)], color: p.green },
    { tag: t.number, color: p.peach },
    { tag: [t.typeName, t.className], color: p.yellow },
    { tag: [t.function(t.variableName), t.propertyName], color: p.blue },
    { tag: t.operator, color: p.sky },
    { tag: t.invalid, color: p.red },
  ])

  return [theme, syntaxHighlighting(highlight)]
}

// Source mode reads as code (monospace); Live Preview reads as prose
// (proportional). Kept in its own Compartment so EditorPane swaps the font on
// mode change without rebuilding the Catppuccin theme. Sole owner of
// `.cm-content` font-family (catppuccinEditorTheme no longer sets it).
export function editorFont(live: boolean): Extension {
  return EditorView.theme({
    '.cm-content': { fontFamily: live ? 'var(--font-text)' : 'var(--font-mono)' },
  })
}
