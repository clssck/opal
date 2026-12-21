import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { type Flavor, PALETTES, type Palette } from '../theme/catppuccin'

// Shared by every EditorPane instance. A cached EditorState can outlive the pane
// that created it, so a per-pane compartment cannot reconfigure that state when
// another pane restores it.
export const editorThemeCompartment = new Compartment()

// Memoized so reconfiguring with an unchanged flavor is a no-op: style-mod
// never unmounts modules, so rebuilding would accumulate CSS rules and churn
// editor classes on every state creation and cached-tab restore.
const editorThemes = new Map<Flavor, Extension>()

export function editorThemeForFlavor(flavor: Flavor): Extension {
  let theme = editorThemes.get(flavor)
  if (!theme) {
    theme = catppuccinEditorTheme(PALETTES[flavor], flavor !== 'latte')
    editorThemes.set(flavor, theme)
  }
  return theme
}

// A complete palette-driven CodeMirror theme: chrome (EditorView.theme) plus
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
        padding: '24px clamp(16px, 4.5%, 32px)',
      },
      '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'var(--reading-line-height)' },
      '&.cm-focused': { outline: 'none' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: p.rosewater, borderLeftWidth: '2px' },
      '.cm-selectionBackground': { backgroundColor: `${p.surface2}99` },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection':
        {
          backgroundColor: 'var(--selection)',
        },
      '.cm-selectionMatch': { backgroundColor: `${p.surface1}88` },
      '.cm-activeLine': { backgroundColor: `${p.surface0}66` },
      '.cm-gutters': { backgroundColor: p.base, color: p.overlay0, border: 'none' },
      '.cm-foldPlaceholder': { backgroundColor: p.surface0, color: p.subtext0, border: 'none' },
      '.cm-panels': { backgroundColor: p.mantle, color: p.text },
      '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${p.surface0}` },
      '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${p.surface0}` },
      // Wrapped Find controls must leave the match visible even in a short split.
      '.cm-panels:has(.cm-search)': {
        flexShrink: 0,
        maxHeight: '55%',
        overflowY: 'auto',
        scrollPaddingBlock: '3px',
      },
      // CodeMirror separates Find and Replace with a <br>. Inline controls
      // respect that break while still wrapping within a narrow split pane.
      '.cm-panel.cm-search': {
        display: 'block',
        padding: '7px 36px 7px 12px',
        fontFamily: 'var(--font-ui)',
        fontSize: '12px',
      },
      '.cm-panel.cm-search br': { display: 'block' },
      '.cm-panel.cm-search label': {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        margin: '3px 8px 3px 0',
        verticalAlign: 'middle',
        minHeight: '24px',
        fontSize: 'inherit',
        color: p.subtext1,
        textTransform: 'capitalize',
      },
      '.cm-panel.cm-search input[type=checkbox]': { margin: 0, accentColor: p.subtext1 },
      '.cm-panel.cm-search [name=close]': {
        top: '10px',
        right: '6px',
        margin: 0,
        width: '28px',
        height: '28px',
        borderRadius: 'var(--radius)',
        color: p.subtext1,
        fontSize: '16px',
        lineHeight: 1,
        cursor: 'pointer',
      },
      '.cm-panel.cm-search [name=close]:hover': { backgroundColor: p.surface0 },
      '.cm-panel.cm-search .cm-textfield': {
        height: '28px',
        width: 'clamp(10em, 38%, 18em)',
        maxWidth: 'calc(100% - 8px)',
        verticalAlign: 'middle',
        margin: '3px 8px 3px 0',
        padding: '0 8px',
        backgroundColor: p.base,
        color: p.text,
        border: `1px solid ${p.surface1}`,
        borderRadius: '6px',
        fontSize: '13px',
      },
      '.cm-panel.cm-search :focus-visible': {
        outline: `2px solid ${p.mauve}`,
        outlineOffset: '1px',
      },
      '.cm-panel.cm-search .cm-button': {
        height: '28px',
        verticalAlign: 'middle',
        margin: '3px 8px 3px 0',
        padding: '0 10px',
        backgroundColor: p.surface0,
        color: p.text,
        border: `1px solid ${p.surface1}`,
        borderRadius: '6px',
        backgroundImage: 'none',
        fontSize: '12px',
        textTransform: 'capitalize',
        cursor: 'pointer',
      },
      '.cm-panel.cm-search .cm-button:hover': { backgroundColor: p.surface1 },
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
      '.cm-completionDetail': {
        color: p.text,
        fontStyle: 'normal',
        marginLeft: '1em',
        display: 'inline-block',
        maxWidth: 'min(32ch, 50vw)',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        verticalAlign: 'bottom',
        whiteSpace: 'nowrap',
      },
      '.cm-completionMatchedText': { color: p.blue, textDecoration: 'none', fontWeight: '600' },
      '.cm-tooltip-autocomplete::after': {
        content: '"⇥ Tab to complete"',
        display: 'block',
        padding: '4px 10px',
        borderTop: `1px solid ${p.surface1}`,
        color: p.subtext1,
        fontSize: '11px',
      },
    },
    { dark },
  )

  // Markdown prose tokens read CSS variables whose fallbacks are the source-mode
  // colors. Live Preview (`.cm-live-preview`, see livePreview.css) redefines them
  // so rendered prose matches the reading view instead of a code editor.
  const ink = (color: string) =>
    dark ? color : `color-mix(in srgb, ${color} var(--syntax-ink, 100%), black)`
  const highlight = HighlightStyle.define([
    {
      tag: [t.heading1, t.heading2],
      color: `var(--md-heading, ${p.mauve})`,
      fontWeight: 'var(--md-heading-weight, 700)',
    },
    {
      tag: [t.heading3, t.heading4],
      color: `var(--md-heading, ${p.blue})`,
      fontWeight: 'var(--md-heading-weight, 600)',
    },
    {
      tag: [t.heading5, t.heading6, t.heading],
      color: `var(--md-heading-minor, ${p.sapphire})`,
      fontWeight: 'var(--md-heading-weight, 600)',
    },
    { tag: t.strong, color: `var(--md-strong, ${ink(p.peach)})`, fontWeight: '700' },
    { tag: t.emphasis, color: `var(--md-emphasis, ${ink(p.yellow)})`, fontStyle: 'italic' },
    { tag: t.strikethrough, color: p.subtext1, textDecoration: 'line-through' },
    { tag: [t.link, t.url], color: 'var(--link)', textDecoration: 'underline' },
    { tag: t.monospace, color: ink(p.green) },
    {
      tag: t.quote,
      color: `var(--md-quote, ${p.subtext1})`,
      fontStyle: 'var(--md-quote-style, italic)',
    },
    { tag: [t.list, t.contentSeparator], color: `var(--md-list, ${ink(p.teal)})` },
    { tag: t.processingInstruction, color: p.subtext1 },
    { tag: t.labelName, color: ink(p.flamingo) },
    { tag: t.comment, color: p.subtext1, fontStyle: 'italic' },
    { tag: t.meta, color: p.subtext1 },
    { tag: t.keyword, color: ink(p.mauve) },
    { tag: [t.atom, t.bool], color: ink(p.red) },
    { tag: [t.string, t.special(t.string)], color: ink(p.green) },
    { tag: t.number, color: ink(p.peach) },
    { tag: [t.typeName, t.className], color: ink(p.yellow) },
    { tag: [t.function(t.variableName), t.propertyName], color: 'var(--link)' },
    { tag: t.operator, color: ink(p.sky) },
    { tag: t.invalid, color: ink(p.red) },
  ])

  return [theme, syntaxHighlighting(highlight)]
}

// Source mode reads as code (monospace); Live Preview reads as prose
// (proportional). Kept in its own Compartment so EditorPane swaps the font on
// mode change without rebuilding the Catppuccin theme. Sole owner of
// `.cm-content` font-family (catppuccinEditorTheme no longer sets it). Both
// variants are built once so compartment reconfigures reuse the same instance.
const liveFont = EditorView.theme({ '.cm-content': { fontFamily: 'var(--font-text)' } })
const sourceFont = EditorView.theme({ '.cm-content': { fontFamily: 'var(--font-mono)' } })

export function editorFont(live: boolean): Extension {
  return live ? liveFont : sourceFont
}
