import { createSearchIndex, type SearchIndex, type SearchOptions } from './search';
import type { Icon, IconChunk, IconHit, PackIndex, PackInfo, SearchRow } from './types';

export interface IconLibraryOptions {
  /** Where `assets/packs` is served from, absolute or site-relative, e.g. `/assets/packs`. */
  baseUrl: string;
  /** Defaults to the global fetch. Injectable for tests and for hosts that need auth headers. */
  fetch?: typeof globalThis.fetch;
  /**
   * Server search endpoint, absolute or site-relative (e.g. `/api/icons/search`), answering
   * `GET ?q=&limit=&pack=` with `{ hits: IconHit[] }` ranked by the same `createSearchIndex`. When set and the
   * browser is online, `search()` asks it instead of downloading the search file; when the client is offline or
   * the request fails (network error, non-2xx, malformed body) it falls back to the local index.
   */
  searchUrl?: string;
}

/** Largest `limit` the server search endpoint accepts. */
const REMOTE_MAX_LIMIT = 50;

export interface IconLibrary {
  /** Pack metadata (licenses, counts, chunk list). Fetches index.json once. */
  packs(): Promise<PackInfo[]>;
  /** Trademark notices that go with the packs' licences (empty when the index predates them). */
  trademarks(): Promise<string[]>;
  /** Dropped icon keys mapped to the icon that replaces each (`PackIndex.replaced`; empty when the index predates it). */
  replacements(): Promise<Readonly<Record<string, string>>>;
  /**
   * Fuzzy search over names and tags across all packs. With `searchUrl` the server answers while online;
   * otherwise (or on failure) the search file named by index.json is fetched once, on first call, and searched locally.
   */
  search(query: string, options?: SearchOptions): Promise<IconHit[]>;
  /**
   * Resolves one icon. `chunkId` skips the search file lookup when the caller already knows the chunk
   * (e.g. it was stored next to the key in a saved diagram), which keeps cold loads on slow links small.
   */
  getIcon(key: string, chunkId?: string): Promise<Icon>;
  /**
   * The icon to put on a diagram node that also carries a text label. A full logo (`logos:dbt`) already spells
   * the product name, so when the pack has its symbol-only variant (`logos:dbt-icon`) that one is returned instead;
   * `key` is the variant's, `name` stays the requested icon's so the caption reads "dbt", not "dbt Icon".
   * Anything else resolves exactly like `getIcon`.
   */
  getSymbolIcon(key: string, chunkId?: string): Promise<Icon>;
  /** Fetches (and caches) a whole chunk, e.g. to render a category browser. */
  getChunk(packId: string, chunkId: string): Promise<IconChunk>;
}

/** A pack file answered with an HTTP error status. */
class FetchStatusError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
  ) {
    super(`Failed to fetch ${path}: HTTP ${status}`);
  }
}

export function createIconLibrary(options: IconLibraryOptions): IconLibrary {
  const base = options.baseUrl.replace(/\/+$/, '');
  // Resolve lazily so a library can be constructed before a global fetch exists (e.g. SSR, test setup).
  const doFetch = (url: string, init?: RequestInit): Promise<Response> => (options.fetch ?? globalThis.fetch)(url, init);

  async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await doFetch(`${base}/${path}`, init);
    if (!response.ok) throw new FetchStatusError(path, response.status);
    return (await response.json()) as T;
  }

  // Promises are cached, not results, so concurrent callers share one request. Failures are evicted
  // so a flaky connection can be retried instead of poisoning the session.
  let indexPromise: Promise<PackIndex> | undefined;
  let searchPromise: Promise<SearchIndex> | undefined;
  const chunkPromises = new Map<string, Promise<IconChunk>>();

  function loadIndex(fresh = false): Promise<PackIndex> {
    if (!fresh && indexPromise) return indexPromise;
    // `reload` skips every cache between here and the server: the index is the only pack file that may be stale.
    const promise = fetchJson<PackIndex>('index.json', fresh ? { cache: 'reload' } : undefined);
    indexPromise = promise;
    promise.catch(() => {
      if (indexPromise === promise) indexPromise = undefined;
    });
    return promise;
  }

  /**
   * Fetches the pack file `pick` finds in the index. Pack files are named after their content and a new pack build
   * deletes the old ones, so a 404 means the cached index is out of date: read the index afresh and try its name once.
   */
  async function fetchIndexed<T>(pick: (index: PackIndex) => string | undefined, what: string): Promise<T> {
    const file = pick(await loadIndex());
    if (file === undefined) throw new Error(`Unknown ${what}`);
    try {
      return await fetchJson<T>(file);
    } catch (error) {
      if (!(error instanceof FetchStatusError) || error.status !== 404) throw error;
      const current = pick(await loadIndex(true));
      if (current === undefined || current === file) throw error;
      return fetchJson<T>(current);
    }
  }

  function loadSearch(): Promise<SearchIndex> {
    searchPromise ??= fetchIndexed<SearchRow[]>((index) => index.search, 'search file')
      .then(createSearchIndex)
      .catch((error: unknown) => {
        searchPromise = undefined;
        throw error;
      });
    return searchPromise;
  }

  function getChunk(packId: string, chunkId: string): Promise<IconChunk> {
    const cacheKey = `${packId}/${chunkId}`;
    let promise = chunkPromises.get(cacheKey);
    if (!promise) {
      promise = fetchIndexed<IconChunk>((index) => index.packs.find((p) => p.id === packId)?.chunks.find((c) => c.id === chunkId)?.file, `chunk ${cacheKey}`).catch((error: unknown) => {
        chunkPromises.delete(cacheKey);
        throw error;
      });
      chunkPromises.set(cacheKey, promise);
    }
    return promise;
  }

  async function remoteSearch(url: string, query: string, searchOptions: SearchOptions = {}): Promise<IconHit[]> {
    const params = new URLSearchParams({ q: query });
    // The endpoint accepts 1..50; the local index's own default is also 50.
    params.set('limit', String(Math.min(REMOTE_MAX_LIMIT, Math.max(1, searchOptions.limit ?? REMOTE_MAX_LIMIT))));
    if (searchOptions.pack !== undefined) params.set('pack', searchOptions.pack);
    const response = await doFetch(`${url}${url.includes('?') ? '&' : '?'}${params}`);
    if (!response.ok) throw new Error(`Icon search failed: HTTP ${response.status}`);
    const body: unknown = await response.json();
    const hits = typeof body === 'object' && body !== null && 'hits' in body ? body.hits : undefined;
    if (!Array.isArray(hits)) throw new Error('Icon search answered without a hits array');
    return hits as IconHit[];
  }

  async function getIcon(key: string, chunkId?: string): Promise<Icon> {
    const packId = key.slice(0, key.indexOf(':'));
    const location = chunkId === undefined ? (await loadSearch()).locate(key) : { packId, chunkId };
    if (!location) throw new Error(`Unknown icon "${key}"`);
    const icon = (await getChunk(location.packId, location.chunkId)).icons[key];
    if (!icon) throw new Error(`Icon "${key}" is not in chunk ${location.packId}/${location.chunkId}`);
    return { key, packId: location.packId, chunkId: location.chunkId, ...icon };
  }

  return {
    async packs() {
      return (await loadIndex()).packs;
    },

    async trademarks() {
      return (await loadIndex()).trademarks ?? [];
    },

    async replacements() {
      return (await loadIndex()).replaced ?? {};
    },

    async search(query, searchOptions) {
      // Only a positive `navigator.onLine === false` skips the server; servers and tests have no navigator.
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (options.searchUrl !== undefined && !offline) {
        const hits = await remoteSearch(options.searchUrl, query, searchOptions).catch(() => undefined);
        if (hits) return hits;
      }
      return (await loadSearch()).search(query, searchOptions);
    },

    getChunk,

    getIcon,

    async getSymbolIcon(key, chunkId) {
      const icon = await getIcon(key, chunkId);
      if (!key.startsWith('logos:') || key.endsWith('-icon')) return icon;
      const symbol = await getIcon(`${key}-icon`).catch(() => undefined);
      return symbol ? { ...symbol, name: icon.name } : icon;
    },
  };
}
