import { describe, expect, test } from 'bun:test';
import { SvgError, normalizeUserSvg, sanitizeSvg } from '../src';
import { parseXml } from '../src/xml';

const GEOMETRY = '<path d="M12 2 2 22h20z" fill="#ff0000"/>';

function wrap(inner: string, attrs = 'viewBox="0 0 24 24"'): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
}

describe('parseXml resource budgets', () => {
  test('rejects element, attribute, text and total-node excess before building an unbounded tree', () => {
    expect(() => parseXml('<svg><g/><g/></svg>', { maxElements: 2 })).toThrow('too many elements');
    expect(() => parseXml('<svg a="" b=""/>', { maxAttributes: 1 })).toThrow('too many attributes');
    expect(() => parseXml('<svg abc="def"/>', { maxAttributeCharacters: 5 })).toThrow('too much attribute data');
    expect(() => parseXml('<svg>a<g/>b</svg>', { maxTextNodes: 1 })).toThrow('too many text nodes');
    expect(() => parseXml('<svg>ab</svg>', { maxTextCharacters: 1 })).toThrow('too much text data');
    expect(() => parseXml('<svg><g/></svg>', { maxNodes: 1 })).toThrow('too many nodes');
  });

  test('the default element budget rejects the original flat-tree allocation pattern', () => {
    expect(() => parseXml(`<svg>${'<g/>'.repeat(50_000)}</svg>`)).toThrow('too many elements');
  });
});

describe('sanitizeSvg', () => {
  test('keeps valid icon geometry and the viewBox', () => {
    const out = sanitizeSvg(wrap(`<g transform="translate(1 1)">${GEOMETRY}<circle cx="5" cy="5" r="2" stroke="#000"/></g>`));
    expect(out).toContain('viewBox="0 0 24 24"');
    expect(out).toContain('<path d="M12 2 2 22h20z" fill="#ff0000"/>');
    expect(out).toContain('<circle cx="5" cy="5" r="2" stroke="#000"/>');
    expect(out).toContain('transform="translate(1 1)"');
    expect(out.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  });

  test('strips <script>, including CDATA bodies', () => {
    const out = sanitizeSvg(wrap(`<script><![CDATA[alert(1)]]></script>${GEOMETRY}`));
    expect(out).not.toContain('script');
    expect(out).not.toContain('alert');
    expect(out).toContain('<path');
  });

  test('strips event-handler attributes on any element', () => {
    const out = sanitizeSvg(wrap(`<path d="M0 0h1" onclick="x()" onmouseover="y()"/>`, 'viewBox="0 0 24 24" onload="z()"'));
    expect(out).not.toMatch(/\bon\w+=/i);
    expect(out).toContain('d="M0 0h1"');
  });

  test('strips foreignObject with its HTML payload', () => {
    const out = sanitizeSvg(wrap(`<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="x()"/></div></foreignObject>${GEOMETRY}`));
    expect(out).not.toContain('foreignObject');
    expect(out).not.toContain('<div');
    expect(out).not.toContain('onerror');
  });

  test('unwraps Illustrator <switch> fallbacks but drops their foreignObject', () => {
    const out = sanitizeSvg(wrap(`<switch><foreignObject requiredExtensions="x"/><g>${GEOMETRY}</g></switch>`));
    expect(out).not.toContain('switch');
    expect(out).not.toContain('foreignObject');
    expect(out).toContain('<path');
  });

  test('removes external href / xlink:href and javascript: URLs, keeps internal #refs', () => {
    const out = sanitizeSvg(
      wrap(
        `<defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient><path id="p" d="M0 0h1"/></defs>` +
          `<use href="https://evil.example/x.svg#a"/>` +
          `<use xlink:href="//evil.example/x.svg#a"/>` +
          `<use href="#p"/>` +
          `<image href="http://evil.example/track.png" width="1" height="1"/>` +
          `<a href="javascript:alert(1)"><path d="M1 1h1"/></a>` +
          `<rect width="1" height="1" fill="url(#g)"/>`,
        'viewBox="0 0 24 24" xmlns:xlink="http://www.w3.org/1999/xlink"',
      ),
    );
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('javascript');
    expect(out).toContain('<use href="#p"/>');
    expect(out).toContain('fill="url(#g)"');
    expect(out).toContain('<path d="M1 1h1"/>'); // <a> is unwrapped, its content survives
  });

  test('allows data:image URIs on <image> only', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const out = sanitizeSvg(wrap(`<image href="${png}" width="4" height="4"/><use href="${png}"/><image href="data:text/html;base64,PHNjcmlwdD4=" width="1" height="1"/>`));
    expect(out).toContain(`<image href="${png}"`);
    expect(out).not.toContain('<use');
    expect(out).not.toContain('text/html');
  });

  test('removes @import and external url() from <style> but keeps safe class rules', () => {
    const out = sanitizeSvg(
      wrap(`<style>@import url(https://evil.example/x.css); .a{fill:#123456;background:url(https://evil.example/p.png)} svg{position:fixed;inset:0}</style><path class="a" d="M0 0h1"/>`),
    );
    expect(out).not.toContain('@import');
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('position');
    expect(out).toContain('.a{fill:#123456}');
  });

  test('drops a stylesheet that still contains at-rules after @import removal', () => {
    const out = sanitizeSvg(wrap(`<style>@font-face{font-family:x;src:url(https://evil.example/f.woff)} .a{fill:red}</style><path class="a" d="M0 0h1"/>`));
    expect(out).not.toContain('<style');
    expect(out).not.toContain('evil.example');
  });

  test('filters style attributes to presentation properties with local references', () => {
    const out = sanitizeSvg(wrap(`<path d="M0 0h1" style="fill:#abc;position:fixed;top:0;filter:url(https://evil.example/f.svg#x);stroke:url(#g)"/>`));
    expect(out).toContain('style="fill:#abc;stroke:url(#g)"');
    expect(out).not.toContain('position');
    expect(out).not.toContain('evil.example');
  });

  test('rejects CSS-escape obfuscation of url(', () => {
    const out = sanitizeSvg(wrap(`<path d="M0 0h1" style="fill:u\\72l(https://evil.example/x)"/><path d="M0 0h2" fill="u\\72l(x)"/>`));
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('\\72');
  });

  test('removes editor namespaces, metadata, title/desc, comments, DOCTYPE and processing instructions', () => {
    const out = sanitizeSvg(
      `<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [<!ENTITY x "y">]>` +
        `<!-- made with an editor --><svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" viewBox="0 0 24 24" inkscape:version="1.0">` +
        `<sodipodi:namedview id="nv"/><metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata><title>t</title><desc>d</desc>` +
        `<g inkscape:label="layer" inkscape:groupmode="layer">${GEOMETRY}</g></svg>`,
    );
    expect(out).not.toMatch(/inkscape|sodipodi|metadata|<title|<desc|DOCTYPE|<!--|<\?xml|rdf/);
    expect(out).toContain('<path');
  });

  test('does not expand entities, so entity bombs and injected markup stay inert', () => {
    const bomb = `<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><text>&b;</text></svg>`;
    expect(sanitizeSvg(bomb).length).toBeLessThan(200);
    // An attribute value that decodes to markup must be re-escaped, not emitted raw.
    const out = sanitizeSvg(wrap(`<path d="M0 0" data-x="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"/>`));
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;script&gt;');
  });

  test('is idempotent', () => {
    const once = sanitizeSvg(wrap(`<style>.a{fill:red}</style><defs><linearGradient id="g"/></defs><path class="a" d="M0 0h1" fill="url(#g)" onclick="x()"/>`));
    expect(sanitizeSvg(once)).toBe(once);
  });

  test('rejects non-SVG and malformed input with SvgError', () => {
    expect(() => sanitizeSvg('<html><body/></html>')).toThrow(SvgError);
    expect(() => sanitizeSvg('<svg><g></svg>')).toThrow(SvgError);
    expect(() => sanitizeSvg('not xml at all')).toThrow(SvgError);
    expect(() => sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" width=24/>')).toThrow(SvgError);
  });

  test('rejects oversized SVG text before parsing', () => {
    expect(() => sanitizeSvg(`<svg>${' '.repeat(2_000_000)}</svg>`)).toThrow('SVG is too large');
  });
});

describe('normalizeUserSvg', () => {
  test('derives a viewBox from width/height and drops the fixed size', () => {
    const { svg, w, h } = normalizeUserSvg(`<svg xmlns="http://www.w3.org/2000/svg" width="48px" height="24">${GEOMETRY}</svg>`);
    expect(svg).toContain('viewBox="0 0 48 24"');
    expect(svg).not.toMatch(/\swidth=|\sheight=/);
    expect([w, h]).toEqual([48, 24]);
  });

  test('keeps an existing viewBox and reports its aspect ratio', () => {
    const { svg, w, h } = normalizeUserSvg(wrap(GEOMETRY, 'width="100" height="100" viewBox="0 0 32 16"'));
    expect(svg).toContain('viewBox="0 0 32 16"');
    expect([w, h]).toEqual([32, 16]);
  });

  test('falls back to a square when the SVG declares no size at all', () => {
    const { w, h, svg } = normalizeUserSvg(`<svg xmlns="http://www.w3.org/2000/svg">${GEOMETRY}</svg>`);
    expect([w, h]).toEqual([100, 100]);
    expect(svg).toContain('viewBox="0 0 100 100"');
  });

  test('sanitizes while normalizing', () => {
    const { svg } = normalizeUserSvg(wrap(`<script>x()</script><path d="M0 0h1" onclick="x()"/>`));
    expect(svg).not.toContain('script');
    expect(svg).not.toContain('onclick');
  });

  test('detects single-tone icons as mono and colored ones as not mono', () => {
    expect(normalizeUserSvg(wrap('<path d="M0 0h1" fill="#000"/>')).mono).toBe(true);
    expect(normalizeUserSvg(wrap('<path d="M0 0h1" fill="#fff"/>')).mono).toBe(true);
    expect(normalizeUserSvg(wrap('<path d="M0 0h1"/>')).mono).toBe(true);
    expect(normalizeUserSvg(wrap('<path d="M0 0h1" fill="#ff0000"/>')).mono).toBe(false);
    expect(normalizeUserSvg(wrap('<path d="M0 0h1" fill="#000"/><path d="M1 1h1" fill="#fff"/>')).mono).toBe(false);
    expect(normalizeUserSvg(wrap('<defs><linearGradient id="g"/></defs><path d="M0 0h1" fill="url(#g)"/>')).mono).toBe(false);
  });

  test('rejects oversized input', () => {
    expect(() => normalizeUserSvg(wrap(GEOMETRY), { maxLength: 10 })).toThrow(SvgError);
  });
});
