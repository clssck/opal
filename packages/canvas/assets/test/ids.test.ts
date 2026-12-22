import { describe, expect, test } from 'bun:test';
import { idPrefixFor, normalizeUserSvg, parseSanitizedSvg, prefixIds, serializeSvg } from '../src';

/** Two icons that each define the same ids/classes, as real exports from one design tool do. */
const ICON_A = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="a"><stop offset="0" stop-color="#f00"/></linearGradient><clipPath id="c"><rect width="10" height="10"/></clipPath><style>.cls-1{fill:url(#a)}</style></defs><path id="shape" class="cls-1" d="M0 0h24v24H0z" clip-path="url(#c)"/><use href="#shape"/></svg>`;
const ICON_B = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="a"><stop offset="0" stop-color="#00f"/></linearGradient><clipPath id="c"><rect width="5" height="5"/></clipPath><style>.cls-1{fill:url(#a)}</style></defs><path id="shape" class="cls-1" d="M1 1h20v20H1z" clip-path="url(#c)"/><use href="#shape"/></svg>`;

function idsOf(svg: string): string[] {
  return [...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1] as string);
}

function prefixed(svg: string, key: string): string {
  const root = parseSanitizedSvg(svg);
  prefixIds(root, idPrefixFor(key));
  return serializeSvg(root);
}

describe('id prefixing', () => {
  test('prefixes every id and rewrites url(#), href, class and CSS selector references together', () => {
    const prefix = idPrefixFor('pack:a');
    const out = prefixed(ICON_A, 'pack:a');
    expect(idsOf(out).sort()).toEqual([`${prefix}a`, `${prefix}c`, `${prefix}shape`]);
    expect(out).toContain(`fill:url(#${prefix}a)`); // the reference inside the <style> rule
    expect(out).toContain(`clip-path="url(#${prefix}c)"`);
    expect(out).toContain(`<use href="#${prefix}shape"/>`);
    expect(out).toContain(`class="${prefix}cls-1"`);
    expect(out).toContain(`.${prefix}cls-1{fill:url(#${prefix}a)}`);
    // Nothing is left pointing at an unprefixed id.
    expect(out).not.toMatch(/url\(#a\)|url\(#c\)|href="#shape"|class="cls-1"/);
  });

  test('icons that reuse the same ids stay collision-free once each has its own prefix', () => {
    const a = prefixed(ICON_A, 'pack:a');
    const b = prefixed(ICON_B, 'pack:b');
    const all = [...idsOf(a), ...idsOf(b)];
    expect(all.length).toBe(6);
    expect(new Set(all).size).toBe(all.length);

    // The failure mode this prevents: in a shared document the second "#a" would resolve to the first gradient.
    const unprefixed = [...idsOf(ICON_A), ...idsOf(ICON_B)];
    expect(new Set(unprefixed).size).toBeLessThan(unprefixed.length);

    // Classes and selectors are separated too, otherwise `.cls-1` rules would restyle the other icon.
    const classesA = [...a.matchAll(/class="([^"]+)"/g)].map((m) => m[1]);
    const classesB = [...b.matchAll(/class="([^"]+)"/g)].map((m) => m[1]);
    expect(classesA).not.toEqual(classesB);
  });

  test('leaves references to ids that do not exist in the icon untouched', () => {
    const out = prefixed(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0" fill="url(#missing)"/><use href="#missing"/></svg>`, 'x:y');
    expect(out).toContain('url(#missing)');
    expect(out).toContain('href="#missing"');
  });

  test('prefixes are stable, unique per key and valid XML name starts', () => {
    expect(idPrefixFor('aws:lambda')).toBe(idPrefixFor('aws:lambda'));
    const prefixes = new Set(Array.from({ length: 5000 }, (_, i) => idPrefixFor(`pack:icon-${i}`)));
    expect(prefixes.size).toBe(5000);
    for (const p of prefixes) expect(p).toMatch(/^[A-Za-z][A-Za-z0-9]*-$/);
  });

  test('normalizeUserSvg gives different imports different prefixes so they can share a document', () => {
    const a = normalizeUserSvg(ICON_A);
    const b = normalizeUserSvg(ICON_B);
    const all = [...idsOf(a.svg), ...idsOf(b.svg)];
    expect(new Set(all).size).toBe(all.length);
    // Re-importing identical content is stable (same prefix), so de-duplication on the canvas is possible.
    expect(normalizeUserSvg(ICON_A).svg).toBe(a.svg);
  });

  test('normalizeUserSvg honours an explicit prefix', () => {
    expect(normalizeUserSvg(ICON_A, { idPrefix: 'mine-' }).svg).toContain('id="mine-a"');
  });
});
