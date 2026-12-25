/**
 * SVG sanitizing and normalizing, shared by the asset pipeline (build time) and
 * the editor (user-imported SVG at runtime). Everything here is pure TS on top of
 * the tiny tree parser in ./xml, so results are identical in Bun, Node and browsers.
 *
 * Security model: allow-list, not block-list. The output tree only contains known
 * SVG graphics elements and attributes, every reference is internal (`#id`), and
 * the result is re-serialized from the tree with all text and attribute values
 * escaped, so nothing the input smuggled in as markup survives re-parsing.
 */

import { type XmlElement, type XmlNode, parseXml, serializeXml } from './xml';

export class SvgError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SvgError';
  }
}

/** Fallback size for SVGs that declare neither a viewBox nor numeric width/height. */
const DEFAULT_SIZE = 100;
/** Guard for user imports; icon-like SVGs are a few KB, anything this large is not an icon. */
const DEFAULT_MAX_USER_SVG_LENGTH = 2_000_000;

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/** Elements that may appear in output. Anything else is removed together with its subtree. */
const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath',
  'image', 'marker', 'clipPath', 'mask', 'pattern',
  'linearGradient', 'radialGradient', 'stop',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
  'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood',
  'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feImage', 'feMerge', 'feMergeNode',
  'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
  'style',
]);

/**
 * Elements whose own markup is dropped but whose children are kept. Illustrator wraps content in
 * <switch> next to a <foreignObject> fallback, and <a> only adds navigation, which icons must not have.
 */
const UNWRAPPED_ELEMENTS = new Set(['switch', 'a']);

/** Elements where text content is meaningful; whitespace-only text elsewhere is formatting and is dropped. */
const TEXT_CONTENT_ELEMENTS = new Set(['text', 'tspan', 'textPath', 'style']);

/** Elements allowed to carry a data:image URI in href. Everything else may only reference `#id`. */
const IMAGE_HREF_ELEMENTS = new Set(['image', 'feImage']);

const INTERNAL_REF = /^#\S+$/;
const DATA_IMAGE_URI = /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i;

/** Any `url(` that is not a same-document `url(#id)` reference. */
const FOREIGN_URL = /url\(\s*(?!['"]?\s*#)/i;
const URL_REF = /url\(\s*(['"]?)#([^'")\s]+)\1\s*\)/g;

/** CSS properties icons legitimately use. Layout properties (position, width, z-index...) are not on the list. */
const ALLOWED_STYLE_PROPERTIES = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
  'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'opacity',
  'stop-color', 'stop-opacity', 'flood-color', 'flood-opacity', 'lighting-color', 'color',
  'clip-path', 'clip-rule', 'mask', 'filter', 'display', 'visibility', 'mix-blend-mode', 'isolation',
  'paint-order', 'shape-rendering', 'vector-effect', 'transform', 'transform-origin', 'transform-box',
  'marker-start', 'marker-mid', 'marker-end', 'font-family', 'font-size', 'font-style', 'font-weight',
  'font-variant', 'letter-spacing', 'word-spacing', 'text-anchor', 'text-decoration', 'dominant-baseline',
  'alignment-baseline', 'baseline-shift', 'color-interpolation-filters', 'color-interpolation',
  'image-rendering', 'text-rendering',
]);

/** A rule selector list we accept in <style>: plain class/id selectors only, so rules can never leak onto the host page. */
const SIMPLE_SELECTOR_LIST = /^[.#][A-Za-z_][\w-]*(?:\s*,\s*[.#][A-Za-z_][\w-]*)*$/;

// ---------------------------------------------------------------------------
// CSS helpers
// ---------------------------------------------------------------------------

/** Filters `a:b;c:d` declarations down to allowed properties with safe values. Returns '' when nothing is left. */
function cleanDeclarations(decls: string): string {
  const kept: string[] = [];
  for (const decl of decls.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const value = decl.slice(colon + 1).trim();
    if (!value || !ALLOWED_STYLE_PROPERTIES.has(prop)) continue;
    // Reject CSS escapes (obfuscated `url(`), non-local url() and script-ish values.
    if (value.includes('\\') || FOREIGN_URL.test(value) || /expression\s*\(|javascript:/i.test(value)) continue;
    kept.push(`${prop}:${value}`);
  }
  return kept.join(';');
}

/**
 * Reduces a <style> body to flat `.class{...}` / `#id{...}` rules with allowed declarations.
 * @import/@charset/@namespace statements are stripped; any remaining at-rule (@media, @font-face,
 * @keyframes...) makes the whole stylesheet unsafe-or-unsupported and it is dropped.
 */
function cleanStylesheet(css: string): string {
  let text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@(?:import|charset|namespace)\b[^;]*;?/gi, '');
  if (text.includes('@') || text.includes('\\')) return '';
  text = text.trim();
  const rules: string[] = [];
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  for (let m = rulePattern.exec(text); m; m = rulePattern.exec(text)) {
    const selectors = (m[1] as string).trim();
    if (!SIMPLE_SELECTOR_LIST.test(selectors)) continue;
    const decls = cleanDeclarations(m[2] as string);
    if (decls) rules.push(`${selectors.replace(/\s+/g, '')}{${decls}}`);
  }
  // Anything the rule pattern did not consume (unbalanced braces, nested blocks) means a malformed sheet; do not guess.
  if (text.replace(rulePattern, '').trim() !== '') return '';
  return rules.join('');
}

// ---------------------------------------------------------------------------
// Sanitizer
// ---------------------------------------------------------------------------

interface SanitizeState {
  usesXlink: boolean;
}

function cleanAttribute(element: XmlElement, name: string, rawValue: string, state: SanitizeState): string | null {
  const lower = name.toLowerCase();
  if (lower.startsWith('on')) return null;

  if (name === 'xmlns' || name.startsWith('xmlns:')) return null; // re-added on the root
  if (name === 'xml:space') return rawValue === 'preserve' || rawValue === 'default' ? rawValue : null;
  if (name.includes(':') && name !== 'xlink:href') return null; // editor namespaces: inkscape:, sodipodi:, sketch:...

  const value = rawValue.trim();

  if (name === 'href' || name === 'xlink:href') {
    const ok = INTERNAL_REF.test(value) || (IMAGE_HREF_ELEMENTS.has(element.name) && DATA_IMAGE_URI.test(value));
    if (!ok) return null;
    if (name === 'xlink:href') state.usesXlink = true;
    return value;
  }

  if (name === 'style') return cleanDeclarations(value) || null;

  // Everything else (geometry, presentation attributes, ids, classes) is plain data; it only has to avoid external fetches.
  if (value.includes('\\') || FOREIGN_URL.test(value) || /javascript:|vbscript:/i.test(value)) return null;
  return rawValue;
}

function sanitizeInto(source: XmlElement, out: XmlNode[], holder: string, state: SanitizeState): void {
  for (const child of source.children) {
    if (child.type === 'text') {
      if (TEXT_CONTENT_ELEMENTS.has(holder)) out.push(child);
      continue;
    }
    if (UNWRAPPED_ELEMENTS.has(child.name)) {
      sanitizeInto(child, out, holder, state);
      continue;
    }
    if (!ALLOWED_ELEMENTS.has(child.name)) continue;

    const clean: XmlElement = { type: 'element', name: child.name, attrs: new Map(), children: [] };
    for (const [name, value] of child.attrs) {
      const cleaned = cleanAttribute(child, name, value, state);
      if (cleaned !== null) clean.attrs.set(name, cleaned);
    }
    sanitizeInto(child, clean.children, child.name, state);

    if (child.name === 'style') {
      const css = cleanStylesheet(clean.children.map((c) => (c.type === 'text' ? c.text : '')).join(''));
      if (!css) continue;
      clean.children = [{ type: 'text', text: css }];
    } else if (child.name === 'use' && !clean.attrs.has('href') && !clean.attrs.has('xlink:href')) {
      continue; // a <use> that lost its reference renders nothing
    }
    out.push(clean);
  }
}

function parseSanitizedSvgWithLimit(svgText: string, maxLength: number): XmlElement {
  if (svgText.length > maxLength) throw new SvgError(`SVG is too large (${svgText.length} > ${maxLength} characters)`);
  let root: XmlElement;
  try {
    root = parseXml(svgText, { maxAttributeCharacters: maxLength, maxTextCharacters: maxLength });
  } catch (error) {
    throw new SvgError(`Not a valid SVG document: ${(error as Error).message}`);
  }
  if (root.name !== 'svg') throw new SvgError(`Root element is <${root.name}>, expected <svg>`);

  const state: SanitizeState = { usesXlink: false };
  const clean: XmlElement = { type: 'element', name: 'svg', attrs: new Map([['xmlns', SVG_NS]]), children: [] };
  for (const [name, value] of root.attrs) {
    const cleaned = cleanAttribute(root, name, value, state);
    if (cleaned !== null) clean.attrs.set(name, cleaned);
  }
  sanitizeInto(root, clean.children, 'svg', state);
  if (state.usesXlink) clean.attrs.set('xmlns:xlink', XLINK_NS);
  return clean;
}

/** Parses and sanitizes bounded SVG text into a tree. Throws SvgError if the input is not an SVG document. */
export function parseSanitizedSvg(svgText: string): XmlElement {
  return parseSanitizedSvgWithLimit(svgText, DEFAULT_MAX_USER_SVG_LENGTH);
}

/**
 * Removes everything that can execute code or fetch external resources and returns serialized SVG text.
 * Removes: script, foreignObject, animation elements, event-handler attributes, external href/xlink:href
 * (only `#id` references and data:image URIs survive), @import and external url() in CSS, editor namespaces,
 * metadata, comments, DOCTYPE and processing instructions. Idempotent.
 */
export function sanitizeSvg(svgText: string): string {
  return serializeXml(parseSanitizedSvg(svgText));
}

export { serializeXml as serializeSvg };

// ---------------------------------------------------------------------------
// Id prefixing
// ---------------------------------------------------------------------------

/** cyrb53: fast, well-distributed 53-bit string hash. Not cryptographic; used only to derive stable id prefixes. */
function cyrb53(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Derives a short, stable, XML-name-safe id prefix (`i<9 chars>-`) from any string, e.g. an icon key. */
export function idPrefixFor(seed: string): string {
  return `i${cyrb53(seed).toString(36).padStart(9, '0').slice(0, 9)}-`;
}

function rewriteUrlRefs(value: string, prefix: string, ids: ReadonlySet<string>): string {
  if (!value.includes('url(')) return value;
  return value.replace(URL_REF, (match, quote: string, id: string) => (ids.has(id) ? `url(${quote}#${prefix}${id}${quote})` : match));
}

function prefixStylesheet(css: string, prefix: string, ids: ReadonlySet<string>): string {
  const withSelectors = css.replace(/([^{}]+)\{/g, (_m, selectors: string) => `${selectors.replace(/([.#])([A-Za-z_][\w-]*)/g, `$1${prefix}$2`)}{`);
  return rewriteUrlRefs(withSelectors, prefix, ids);
}

function collectIds(element: XmlElement, ids: Set<string>): void {
  const id = element.attrs.get('id');
  if (id) ids.add(id);
  for (const child of element.children) if (child.type === 'element') collectIds(child, ids);
}

function applyPrefix(element: XmlElement, prefix: string, ids: ReadonlySet<string>): void {
  for (const [name, value] of element.attrs) {
    if (name === 'id') element.attrs.set(name, prefix + value);
    else if (name === 'class') element.attrs.set(name, value.split(/\s+/).filter(Boolean).map((c) => prefix + c).join(' '));
    else if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
      if (ids.has(value.slice(1))) element.attrs.set(name, `#${prefix}${value.slice(1)}`);
    } else element.attrs.set(name, rewriteUrlRefs(value, prefix, ids));
  }
  if (element.name === 'style') {
    for (const child of element.children) if (child.type === 'text') child.text = prefixStylesheet(child.text, prefix, ids);
  }
  for (const child of element.children) if (child.type === 'element') applyPrefix(child, prefix, ids);
}

/**
 * Prefixes every id, class name and reference to them (`url(#x)`, `href="#x"`, CSS selectors) so that many
 * inline copies of different icons in one document cannot collide. Mutates the tree. `prefix` must start
 * with a letter (see idPrefixFor). Apply it exactly once per tree.
 */
export function prefixIds(root: XmlElement, prefix: string): void {
  const ids = new Set<string>();
  collectIds(root, ids);
  applyPrefix(root, prefix, ids);
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Parses a viewBox attribute; null when absent or not four finite numbers with positive width/height. */
function parseViewBox(root: XmlElement): { w: number; h: number } | null {
  const parts = (root.attrs.get('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const [, , w, h] = parts;
  if (parts.length !== 4 || !parts.every(Number.isFinite) || !((w as number) > 0) || !((h as number) > 0)) return null;
  return { w: w as number, h: h as number };
}

/** Intrinsic size from viewBox, else from numeric width/height; null when neither is usable. */
export function intrinsicSize(root: XmlElement): { w: number; h: number } | null {
  const fromViewBox = parseViewBox(root);
  if (fromViewBox) return fromViewBox;
  const dimension = (v: string | undefined): number | null => {
    const m = v ? /^\s*([0-9]*\.?[0-9]+)\s*(?:px)?\s*$/.exec(v) : null;
    const n = m ? Number(m[1]) : Number.NaN;
    return n > 0 ? n : null;
  };
  const w = dimension(root.attrs.get('width'));
  const h = dimension(root.attrs.get('height'));
  return w && h ? { w, h } : null;
}

// ---------------------------------------------------------------------------
// Mono detection / currentColor
// ---------------------------------------------------------------------------

const PAINT_ATTRIBUTES = ['fill', 'stroke', 'stop-color', 'flood-color', 'lighting-color', 'color'] as const;
const PAINT_DECLARATION = /((?:^|[^\w-])(?:fill|stroke|stop-color|flood-color|lighting-color|color))\s*:\s*([^;}]+)/gi;
/** Paint values that carry no color of their own. */
const NEUTRAL_PAINT = new Set(['none', 'transparent', 'inherit', 'currentcolor', 'context-fill', 'context-stroke']);
const ACHROMATIC_NAMES: Record<string, string> = { black: '#000000', white: '#ffffff', gray: '#808080', grey: '#808080', silver: '#c0c0c0' };
/** Largest channel spread still considered "grey" (black, white and every neutral in between). */
const ACHROMATIC_TOLERANCE = 12;

/** Returns '#rrggbb' for parseable colors and a name/function marker (always treated as chromatic) otherwise. */
function canonicalColor(value: string): string {
  const v = value.trim().toLowerCase().replace(/\s*!important$/, '');
  const named = ACHROMATIC_NAMES[v];
  if (named) return named;
  let m = /^#([0-9a-f]{3})[0-9a-f]?$/.exec(v);
  if (m) return `#${(m[1] as string).split('').map((c) => c + c).join('')}`;
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v);
  if (m) return `#${m[1]}`;
  m = /^rgba?\(\s*([\d.]+)(%?)\s*[, ]\s*([\d.]+)%?\s*[, ]\s*([\d.]+)%?/.exec(v);
  if (m) {
    const scale = m[2] ? 2.55 : 1;
    const hex = [m[1], m[3], m[4]].map((c) => Math.max(0, Math.min(255, Math.round(Number(c) * scale))).toString(16).padStart(2, '0'));
    return `#${hex.join('')}`;
  }
  return `other:${v}`;
}

function isAchromatic(color: string): boolean {
  if (!color.startsWith('#')) return false;
  const channels = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16));
  return Math.max(...channels) - Math.min(...channels) <= ACHROMATIC_TOLERANCE;
}

interface PaintSurvey {
  colors: Set<string>;
  /** Gradients, patterns, raster images or paint-server references: never convertible to a single color. */
  complex: boolean;
}

function surveyPaint(element: XmlElement, survey: PaintSurvey): void {
  if (element.name === 'linearGradient' || element.name === 'radialGradient' || element.name === 'pattern' || element.name === 'image' || element.name === 'feImage') {
    survey.complex = true;
  }
  const note = (value: string): void => {
    const v = value.trim().toLowerCase();
    if (NEUTRAL_PAINT.has(v)) return;
    if (v.startsWith('url(')) survey.complex = true;
    else survey.colors.add(canonicalColor(v));
  };
  for (const attr of PAINT_ATTRIBUTES) {
    const value = element.attrs.get(attr);
    if (value !== undefined) note(value);
  }
  const style = element.attrs.get('style');
  const cssText = element.name === 'style' ? element.children.map((c) => (c.type === 'text' ? c.text : '')).join('') : style;
  if (cssText) for (const m of cssText.matchAll(PAINT_DECLARATION)) note(m[2] as string);
  for (const child of element.children) if (child.type === 'element') surveyPaint(child, survey);
}

/**
 * True when the icon is effectively single-tone black/white/grey and can be recolored through `currentColor`:
 * no gradients, patterns or raster images, and at most one distinct achromatic paint color.
 * Icons with no explicit color at all render black by default and count as mono.
 */
export function detectMono(root: XmlElement): boolean {
  const survey: PaintSurvey = { colors: new Set(), complex: false };
  surveyPaint(root, survey);
  if (survey.complex || survey.colors.size > 1) return false;
  const only = [...survey.colors][0];
  return only === undefined || isAchromatic(only);
}

function toCurrentColorValue(value: string): string {
  const v = value.trim().toLowerCase();
  return NEUTRAL_PAINT.has(v) || v.startsWith('url(') ? value : 'currentColor';
}

function applyCurrentColor(element: XmlElement): void {
  for (const attr of PAINT_ATTRIBUTES) {
    const value = element.attrs.get(attr);
    if (value !== undefined) element.attrs.set(attr, toCurrentColorValue(value));
  }
  const style = element.attrs.get('style');
  if (style) element.attrs.set('style', style.replace(PAINT_DECLARATION, (_m, prop: string, value: string) => `${prop}:${toCurrentColorValue(value)}`));
  if (element.name === 'style') {
    for (const child of element.children) {
      if (child.type === 'text') child.text = child.text.replace(PAINT_DECLARATION, (_m, prop: string, value: string) => `${prop}:${toCurrentColorValue(value)}`);
    }
  }
  for (const child of element.children) if (child.type === 'element') applyCurrentColor(child);
}

/**
 * Rewrites every explicit paint color to `currentColor` so the host can tint the icon with CSS `color`.
 * Only call on icons for which detectMono() is true (or whole sets known to be single-tone).
 * The root gets `fill="currentColor"` when it declares no fill, because SVG's default fill is black.
 */
export function convertToCurrentColor(root: XmlElement): void {
  applyCurrentColor(root);
  if (!root.attrs.has('fill')) root.attrs.set('fill', 'currentColor');
}

// ---------------------------------------------------------------------------
// User import
// ---------------------------------------------------------------------------

export interface NormalizedSvg {
  /** Sanitized SVG text with a viewBox, no width/height and prefixed ids. */
  svg: string;
  w: number;
  h: number;
  mono: boolean;
}

export interface NormalizeUserSvgOptions {
  /** Id/class prefix. Defaults to a hash of the sanitized content, so re-importing the same file is stable. */
  idPrefix?: string;
  /** Reject inputs longer than this many characters. Default 2,000,000. */
  maxLength?: number;
}

/**
 * Prepares a user-supplied SVG for inline use on the canvas: sanitizes it, makes sure it has a viewBox
 * (derived from width/height when missing), drops width/height so it scales freely, and prefixes ids so
 * it can coexist with other inline icons. Colors are left untouched; `mono` only reports whether the
 * icon is single-tone and therefore safe to recolor with `convertToCurrentColor`.
 */
export function normalizeUserSvg(svgText: string, options: NormalizeUserSvgOptions = {}): NormalizedSvg {
  const maxLength = options.maxLength ?? DEFAULT_MAX_USER_SVG_LENGTH;
  const root = parseSanitizedSvgWithLimit(svgText, maxLength);
  const size = intrinsicSize(root) ?? { w: DEFAULT_SIZE, h: DEFAULT_SIZE };
  if (!parseViewBox(root)) root.attrs.set('viewBox', `0 0 ${size.w} ${size.h}`);
  root.attrs.delete('width');
  root.attrs.delete('height');

  const mono = detectMono(root);
  prefixIds(root, options.idPrefix ?? idPrefixFor(serializeXml(root)));
  return { svg: serializeXml(root), w: size.w, h: size.h, mono };
}
