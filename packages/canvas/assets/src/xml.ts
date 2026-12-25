/**
 * Minimal XML tree parser/serializer, just enough for SVG icon files.
 *
 * Why not DOMParser: the same code must run in the browser (user-imported SVG),
 * under Bun tests and inside the build pipeline, and the sanitizer must see exactly
 * the same tree everywhere. A ~150 line parser gives us one implementation with
 * no dependency and no DOM. It is deliberately strict about structure (balanced
 * tags, quoted attributes) and deliberately lossy about everything that is not
 * rendering content: comments, processing instructions, DOCTYPE and entity
 * declarations are dropped, and unknown named entities are never expanded
 * (so "billion laughs" style attacks cannot work).
 */

export interface XmlText {
  type: 'text';
  text: string;
}

export interface XmlElement {
  type: 'element';
  name: string;
  /** Insertion-ordered; keys are raw attribute names including any namespace prefix. */
  attrs: Map<string, string>;
  children: XmlNode[];
}

export type XmlNode = XmlElement | XmlText;

export class XmlParseError extends Error {
  constructor(message: string, readonly offset: number) {
    super(`${message} (at offset ${offset})`);
    this.name = 'XmlParseError';
  }
}

/** Real icons nest a handful of levels; this bounds recursion in later tree walks. */
const MAX_DEPTH = 128;

/** Cumulative parser limits, checked before allocating the corresponding tree data. */
export interface XmlParseLimits {
  maxElements: number;
  maxAttributes: number;
  maxTextNodes: number;
  maxNodes: number;
  maxAttributeCharacters: number;
  maxTextCharacters: number;
}

const DEFAULT_PARSE_LIMITS: Readonly<XmlParseLimits> = {
  maxElements: 50_000,
  maxAttributes: 50_000,
  maxTextNodes: 50_000,
  maxNodes: 50_000,
  maxAttributeCharacters: 2_000_000,
  maxTextCharacters: 2_000_000,
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const NAME_START = /[A-Za-z_:]/;
const NAME_CHAR = /[A-Za-z0-9_:.-]/;

function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (_m, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      // Reject surrogates, NUL and out-of-range values instead of emitting broken text.
      if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
      return String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body] ?? '';
  });
}

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Parses a bounded document and returns its root element. Throws XmlParseError on malformed or excessive input. */
export function parseXml(source: string, overrides: Partial<XmlParseLimits> = {}): XmlElement {
  let i = 0;
  const n = source.length;
  let root: XmlElement | null = null;
  const stack: XmlElement[] = [];
  const limits = { ...DEFAULT_PARSE_LIMITS, ...overrides };
  let elements = 0;
  let attributes = 0;
  let textNodes = 0;
  let nodes = 0;
  let attributeCharacters = 0;
  let textCharacters = 0;

  const reserveElement = (offset: number): void => {
    if (elements >= limits.maxElements) throw new XmlParseError('Document has too many elements', offset);
    if (nodes >= limits.maxNodes) throw new XmlParseError('Document has too many nodes', offset);
    elements++;
    nodes++;
  };

  const reserveAttribute = (characters: number, offset: number): void => {
    if (attributes >= limits.maxAttributes) throw new XmlParseError('Document has too many attributes', offset);
    if (characters > limits.maxAttributeCharacters - attributeCharacters)
      throw new XmlParseError('Document has too much attribute data', offset);
    attributes++;
    attributeCharacters += characters;
  };

  const reserveText = (characters: number, offset: number): void => {
    if (textNodes >= limits.maxTextNodes) throw new XmlParseError('Document has too many text nodes', offset);
    if (nodes >= limits.maxNodes) throw new XmlParseError('Document has too many nodes', offset);
    if (characters > limits.maxTextCharacters - textCharacters)
      throw new XmlParseError('Document has too much text data', offset);
    textNodes++;
    nodes++;
    textCharacters += characters;
  };

  const appendChild = (node: XmlNode): void => {
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
  };

  while (i < n) {
    if (source.charCodeAt(i) !== 60 /* < */) {
      const next = source.indexOf('<', i);
      const end = next === -1 ? n : next;
      if (stack.length > 0) {
        reserveText(end - i, i);
        appendChild({ type: 'text', text: decodeEntities(source.slice(i, end)) });
      }
      i = end;
      continue;
    }

    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('-->', i + 4);
      if (end === -1) throw new XmlParseError('Unterminated comment', i);
      i = end + 3;
    } else if (source.startsWith('<![CDATA[', i)) {
      const end = source.indexOf(']]>', i + 9);
      if (end === -1) throw new XmlParseError('Unterminated CDATA section', i);
      if (stack.length > 0) {
        reserveText(end - (i + 9), i);
        appendChild({ type: 'text', text: source.slice(i + 9, end) });
      }
      i = end + 3;
    } else if (source.startsWith('<?', i)) {
      const end = source.indexOf('?>', i + 2);
      if (end === -1) throw new XmlParseError('Unterminated processing instruction', i);
      i = end + 2;
    } else if (source.startsWith('<!', i)) {
      // DOCTYPE, possibly with an internal subset in [...] that may contain '>' characters.
      let depth = 0;
      let j = i + 2;
      for (; j < n; j++) {
        const c = source[j];
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
      }
      if (j >= n) throw new XmlParseError('Unterminated declaration', i);
      i = j + 1;
    } else if (source.startsWith('</', i)) {
      const end = source.indexOf('>', i + 2);
      if (end === -1) throw new XmlParseError('Unterminated closing tag', i);
      const name = source.slice(i + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlParseError(`Unexpected closing tag </${name}>`, i);
      i = end + 1;
    } else {
      // Start tag.
      let j = i + 1;
      if (j >= n || !NAME_START.test(source[j] as string)) throw new XmlParseError('Invalid tag name', i);
      const nameStart = j;
      while (j < n && NAME_CHAR.test(source[j] as string)) j++;
      reserveElement(i);
      const element: XmlElement = { type: 'element', name: source.slice(nameStart, j), attrs: new Map(), children: [] };

      let selfClosing = false;
      for (;;) {
        while (j < n && /\s/.test(source[j] as string)) j++;
        if (j >= n) throw new XmlParseError('Unterminated start tag', i);
        const c = source[j] as string;
        if (c === '>') {
          j++;
          break;
        }
        if (c === '/' && source[j + 1] === '>') {
          selfClosing = true;
          j += 2;
          break;
        }
        if (!NAME_START.test(c)) throw new XmlParseError('Invalid attribute name', j);
        const attrStart = j;
        while (j < n && NAME_CHAR.test(source[j] as string)) j++;
        const attrEnd = j;
        if (attributes >= limits.maxAttributes) throw new XmlParseError('Document has too many attributes', attrStart);
        while (j < n && /\s/.test(source[j] as string)) j++;
        if (source[j] !== '=') throw new XmlParseError(`Attribute "${source.slice(attrStart, attrEnd)}" has no value`, j);
        j++;
        while (j < n && /\s/.test(source[j] as string)) j++;
        const quote = source[j];
        if (quote !== '"' && quote !== "'")
          throw new XmlParseError(`Attribute "${source.slice(attrStart, attrEnd)}" value is not quoted`, j);
        const valueEnd = source.indexOf(quote, j + 1);
        if (valueEnd === -1) throw new XmlParseError('Unterminated attribute value', j);
        reserveAttribute(attrEnd - attrStart + valueEnd - (j + 1), attrStart);
        const attrName = source.slice(attrStart, attrEnd);
        // XML attribute-value normalization: literal whitespace becomes a space; character references survive.
        const rawValue = source.slice(j + 1, valueEnd).replace(/[\t\n\r]/g, ' ');
        if (element.attrs.has(attrName)) throw new XmlParseError(`Duplicate attribute "${attrName}"`, j);
        element.attrs.set(attrName, decodeEntities(rawValue));
        j = valueEnd + 1;
      }

      if (stack.length === 0) {
        if (root) throw new XmlParseError('Multiple root elements', i);
        root = element;
      } else {
        appendChild(element);
      }
      if (!selfClosing) {
        if (stack.length >= MAX_DEPTH) throw new XmlParseError('Document nests too deeply', i);
        stack.push(element);
      }
      i = j;
    }
  }

  if (stack.length > 0) throw new XmlParseError(`Unclosed element <${(stack[stack.length - 1] as XmlElement).name}>`, n);
  if (!root) throw new XmlParseError('Document has no root element', 0);
  return root;
}

export function serializeXml(node: XmlNode): string {
  if (node.type === 'text') return escapeText(node.text);
  let out = `<${node.name}`;
  for (const [name, value] of node.attrs) out += ` ${name}="${escapeAttr(value)}"`;
  if (node.children.length === 0) return `${out}/>`;
  out += '>';
  for (const child of node.children) out += serializeXml(child);
  return `${out}</${node.name}>`;
}
