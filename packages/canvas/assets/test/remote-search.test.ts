import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createIconLibrary, createSearchIndex, type IconLibrary, type PackIndex, type SearchIndex, type SearchRow } from '../src';

/**
 * `searchUrl` tests against a REAL local HTTP server: it serves the generated packs from disk (so the local
 * fallback works over the network too) and a switchable search endpoint that ranks with the same
 * `createSearchIndex` the browser uses.
 */
const PACKS_DIR = join(import.meta.dir, '..', '..', '..', '..', 'assets', 'packs');
const packIndex = (await Bun.file(join(PACKS_DIR, 'index.json')).json()) as PackIndex;
const SEARCH_FILE = packIndex.search;

type SearchMode = 'ok' | 'error' | 'malformed' | 'not-json';

let server: Bun.Server<undefined>;
let origin: string;
let mode: SearchMode = 'ok';
let searchRequests: URL[] = [];
let packRequests: string[] = [];
let reference: SearchIndex;

beforeAll(async () => {
  const rows = (await Bun.file(join(PACKS_DIR, SEARCH_FILE)).json()) as SearchRow[];
  reference = createSearchIndex(rows);
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/api/icons/search') {
        searchRequests.push(url);
        if (mode === 'error') return new Response('boom', { status: 500 });
        if (mode === 'malformed') return Response.json({ results: [] });
        if (mode === 'not-json') return new Response('<html>not json</html>', { headers: { 'content-type': 'text/html' } });
        const limit = Number(url.searchParams.get('limit') ?? 24);
        const pack = url.searchParams.get('pack') ?? undefined;
        return Response.json({ hits: reference.search(url.searchParams.get('q') ?? '', { limit, pack }) });
      }
      if (url.pathname.startsWith('/packs/')) {
        packRequests.push(url.pathname.slice('/packs/'.length));
        const file = Bun.file(join(PACKS_DIR, url.pathname.slice('/packs/'.length)));
        return (await file.exists()) ? new Response(file) : new Response('missing', { status: 404 });
      }
      return new Response('not found', { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
});

afterAll(async () => {
  await server.stop(true);
});

/** `searchUrl: null` builds a library without remote search. */
function newLibrary(searchUrl: string | null = `${origin}/api/icons/search`): IconLibrary {
  mode = 'ok';
  searchRequests = [];
  packRequests = [];
  return createIconLibrary({ baseUrl: `${origin}/packs`, ...(searchUrl === null ? {} : { searchUrl }) });
}

describe('remote search through searchUrl', () => {
  test('asks the server, sends q/limit/pack, returns its hits and never downloads the search file', async () => {
    const library = newLibrary();
    const hits = await library.search('lambda', { limit: 5, pack: 'aws' });
    expect(hits[0]?.key).toBe('aws:aws-lambda');
    expect(hits).toEqual(reference.search('lambda', { limit: 5, pack: 'aws' }));
    expect(searchRequests).toHaveLength(1);
    expect(searchRequests[0]?.searchParams.get('q')).toBe('lambda');
    expect(searchRequests[0]?.searchParams.get('limit')).toBe('5');
    expect(searchRequests[0]?.searchParams.get('pack')).toBe('aws');
    expect(packRequests).not.toContain(SEARCH_FILE);
  });

  test('limit defaults to and is clamped at the endpoint maximum of 50', async () => {
    const library = newLibrary();
    await library.search('a');
    await library.search('a', { limit: 500 });
    await library.search('a', { limit: 0 });
    expect(searchRequests.map((u) => u.searchParams.get('limit'))).toEqual(['50', '50', '1']);
  });

  test('a query with URL-special characters is encoded', async () => {
    const library = newLibrary();
    await library.search('s3 & ec2?#');
    expect(searchRequests[0]?.searchParams.get('q')).toBe('s3 & ec2?#');
  });

  test('a searchUrl that already has a query string keeps it', async () => {
    const library = newLibrary(`${origin}/api/icons/search?v=2`);
    expect((await library.search('lambda'))[0]?.key).toBe('aws:aws-lambda');
    expect(searchRequests[0]?.searchParams.get('v')).toBe('2');
  });

  test('icons still resolve from the static chunk files, chunk hint from the hit', async () => {
    const library = newLibrary();
    const [hit] = await library.search('lambda', { limit: 1 });
    if (!hit) throw new Error('expected a hit for "lambda"');
    const icon = await library.getIcon(hit.key, hit.chunkId);
    expect(icon.name).toBe('AWS Lambda');
    expect(packRequests).not.toContain(SEARCH_FILE);
  });
});

describe('fallback to the local index', () => {
  const local = async (query: string) => reference.search(query, { limit: 3 });

  test('HTTP error from the endpoint', async () => {
    const library = newLibrary();
    mode = 'error';
    expect(await library.search('lambda', { limit: 3 })).toEqual(await local('lambda'));
    expect(searchRequests).toHaveLength(1);
    expect(packRequests).toContain(SEARCH_FILE);
  });

  test('endpoint answers JSON without hits', async () => {
    const library = newLibrary();
    mode = 'malformed';
    expect((await library.search('lambda', { limit: 3 }))[0]?.key).toBe('aws:aws-lambda');
    expect(packRequests).toContain(SEARCH_FILE);
  });

  test('endpoint answers a non-JSON body', async () => {
    const library = newLibrary();
    mode = 'not-json';
    expect((await library.search('postgres', { limit: 3 }))).toEqual(await local('postgres'));
  });

  test('connection refused (nothing listens on the port)', async () => {
    const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
    const closedPort = probe.port;
    await probe.stop(true);
    const library = newLibrary(`http://127.0.0.1:${closedPort}/api/icons/search`);
    expect(await library.search('lambda', { limit: 3 })).toEqual(await local('lambda'));
    expect(packRequests).toContain(SEARCH_FILE);
  });

  test('a recovered endpoint is used again on the next search', async () => {
    const library = newLibrary();
    mode = 'error';
    await library.search('lambda');
    mode = 'ok';
    searchRequests = [];
    await library.search('lambda');
    expect(searchRequests).toHaveLength(1);
  });

  test('offline clients skip the network search entirely and use the local index', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    try {
      const library = newLibrary();
      expect(await library.search('lambda', { limit: 3 })).toEqual(await local('lambda'));
      expect(searchRequests).toHaveLength(0);
      expect(packRequests).toContain(SEARCH_FILE);
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });

  test('without searchUrl nothing changes: local search only', async () => {
    const library = newLibrary(null);
    expect((await library.search('lambda', { limit: 1 }))[0]?.key).toBe('aws:aws-lambda');
    expect(searchRequests).toHaveLength(0);
  });
});
