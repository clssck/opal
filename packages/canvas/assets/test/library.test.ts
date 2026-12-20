import { beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { HASHED_PACK_FILE, type IconLibrary, PACK_FILE_HASH_LENGTH, type PackIndex, createIconLibrary, sanitizeSvg } from '../src';

/**
 * These tests run against the REAL generated packs in assets/packs (built by tools/asset-pipeline), served
 * through a fetch shim that reads from disk and records every requested path.
 */
const PACKS_DIR = join(import.meta.dir, '..', '..', '..', '..', 'assets', 'packs');
const BASE_URL = 'https://assets.test/packs';
const INDEX = (await Bun.file(join(PACKS_DIR, 'index.json')).json()) as PackIndex;
const COMPUTE = INDEX.packs.find((p) => p.id === 'aws')?.chunks.find((c) => c.id === 'compute')?.file ?? '';

function createDiskFetch(requests: string[]): typeof globalThis.fetch {
  const shim = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    expect(url.startsWith(`${BASE_URL}/`)).toBe(true);
    const relative = url.slice(BASE_URL.length + 1);
    requests.push(relative);
    const file = Bun.file(join(PACKS_DIR, relative));
    return (await file.exists()) ? new Response(file) : new Response('not found', { status: 404 });
  };
  return shim as typeof globalThis.fetch;
}

function newLibrary(): { library: IconLibrary; requests: string[] } {
  const requests: string[] = [];
  return { library: createIconLibrary({ baseUrl: `${BASE_URL}/`, fetch: createDiskFetch(requests) }), requests };
}

let shared: IconLibrary;
beforeAll(() => {
  shared = newLibrary().library;
});

async function topKeys(query: string, count = 3, pack?: string): Promise<string[]> {
  return (await shared.search(query, { limit: count, pack })).map((hit) => hit.key);
}

describe('search ranking on the generated index', () => {
  test('"lambda" ranks AWS Lambda first', async () => {
    const [first] = await shared.search('lambda');
    expect(first?.key).toBe('aws:aws-lambda');
    expect(first?.name).toBe('AWS Lambda');
  });

  test('"snowflake" finds one Snowflake icon, named like the product', async () => {
    const [first, second] = await shared.search('snowflake', { limit: 2 });
    expect(first).toMatchObject({ key: 'vendors:snowflake', name: 'Snowflake', section: 'match' });
    expect(second?.section).toBe('related');
  });

  test('"dbt" finds the dbt symbol', async () => {
    expect((await topKeys('dbt', 1))[0]).toBe('logos:dbt-icon');
  });

  test('"github actions" finds the GitHub Actions logo', async () => {
    const keys = await topKeys('github actions', 2);
    expect(keys[0]).toBe('logos:github-actions');
    expect(keys).toContain('simple-icons:githubactions');
  });

  test('"s3" finds Amazon S3 first', async () => {
    const [first] = await shared.search('s3');
    expect(first?.key).toBe('aws:amazon-simple-storage-service');
    expect(first?.name).toBe('Amazon S3');
  });

  test('"postgres" finds the PostgreSQL logo', async () => {
    expect((await topKeys('postgres', 1))[0]).toBe('logos:postgresql');
  });

  test('typing is forgiving: case, punctuation, partial words and word order', async () => {
    expect((await topKeys('LAMBDA!'))[0]).toBe('aws:aws-lambda');
    expect((await topKeys('lamb'))[0]).toBe('aws:aws-lambda');
    expect(await topKeys('actions github', 3)).toContain('logos:github-actions');
  });

  test('a name with the query as a whole word beats one where it only starts a longer word', async () => {
    const keys = (await shared.search('lineage', { limit: 50 })).map((hit) => hit.key);
    expect(keys[0]).toBe('data:data-lineage');
    expect(keys).toContain('simple-icons:lineageos');
  });

  test('tags find icons whose names do not contain the query', async () => {
    expect(await topKeys('serverless', 20)).toContain('aws:aws-lambda');
    expect(await topKeys('sqs', 5)).toContain('aws:amazon-simple-queue-service');
    expect(await topKeys('eks', 5)).toContain('aws:amazon-elastic-kubernetes-service');
    expect(await topKeys('gke', 3)).toContain('gcp:google-kubernetes-engine');
    expect(await topKeys('pubsub', 5)).toContain('gcp:category-data-analytics');
  });

  test('kubernetes resources are searchable by abbreviation and spaced CamelCase name', async () => {
    expect((await topKeys('pvc', 1))[0]).toBe('k8s:persistentvolumeclaim');
    expect(await topKeys('stateful set', 3)).toContain('k8s:statefulset');
  });

  test('every query word must match, and nonsense matches nothing', async () => {
    expect(await shared.search('zzzzqqqqxx')).toEqual([]);
    expect(await shared.search('zzzz qqqq')).toEqual([]);
    expect(await shared.search('   ')).toEqual([]);
  });

  test('a multi-word query nothing matches in full drops its filler words', async () => {
    expect((await topKeys('streamlit app', 1))[0]).toBe('logos:streamlit');
    expect(await topKeys('nightly schedule', 5)).toContain('data:scheduler');
    expect((await topKeys('lambda zzzzqqqq', 1))[0]).toBe('aws:aws-lambda');
    expect(await shared.search('streamlit app')).toEqual(await shared.search('streamlit'));
  });

  test('a query that has hits is not widened', async () => {
    expect(await topKeys('snowflake warehouse', 5)).toEqual(expect.arrayContaining(['data:warehouse', 'vendors:snowflake']));
  });

  test('Microsoft Purview is found by its name, with or without the vendor word, and by what it does', async () => {
    expect((await topKeys('purview', 1))[0]).toBe('vendors:purview');
    expect((await topKeys('microsoft purview', 1))[0]).toBe('vendors:purview');
    expect(await topKeys('data governance', 10)).toContain('vendors:purview');
  });

  test('"redis cache" offers the Redis logo before the cloud providers\' hosted Redis services', async () => {
    const keys = await topKeys('redis cache', 10);
    expect(keys.slice(0, 2).sort()).toEqual(['logos:redis', 'simple-icons:redis']);
    expect(keys).toContain('azure:cache-redis');
    expect(keys.indexOf('azure:cache-redis')).toBeGreaterThan(1);
  });

  test('"task" is told apart from to-do tasks by the Task build tool\'s own terms', async () => {
    expect((await topKeys('taskfile', 1))[0]).toBe('simple-icons:task');
    expect((await shared.search('task', { limit: 1 }))[0]?.tags).toContain('build');
  });

  test('limit and pack filters apply', async () => {
    expect((await shared.search('storage', { limit: 5 })).length).toBe(5);
    const azure = await shared.search('storage', { pack: 'azure', limit: 100 });
    expect(azure.length).toBeGreaterThan(0);
    expect(azure.every((hit) => hit.packId === 'azure')).toBe(true);
  });

  test('hits expose where to fetch the icon from', async () => {
    const [hit] = await shared.search('lambda');
    expect(hit).toMatchObject({ packId: 'aws', chunkId: 'compute' });
  });
});

describe('replacements of dropped icons', () => {
  test('the index maps a dropped key to the icon that replaced it, and every replacement resolves', async () => {
    const replaced = await shared.replacements();
    expect(replaced['logos:dbt']).toBe('logos:dbt-icon');
    for (const [dropped, winner] of Object.entries(replaced)) {
      await expect(shared.getIcon(dropped)).rejects.toThrow();
      expect((await shared.getIcon(winner)).key).toBe(winner);
      expect(replaced[winner]).toBeUndefined();
    }
  });
});

describe('product queries are sectioned: the product, its related icons, then glyphs that only share a word', () => {
  const rank = { match: 0, related: 1, other: 2 };

  async function run(query: string) {
    const hits = await shared.search(query, { limit: 50 });
    const order = hits.map((hit) => rank[hit.section ?? 'match']);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    return { keys: hits.map((hit) => hit.key), of: (section: string) => hits.filter((h) => h.section === section).map((h) => h.key) };
  }

  test('"snowflake": the logo first, the Snowflake objects next, the weather icons last', async () => {
    const { keys, of } = await run('snowflake');
    expect(of('match')).toEqual(['vendors:snowflake']);
    expect(of('related').length).toBeGreaterThanOrEqual(15);
    expect(of('related').every((key) => key.startsWith('data:'))).toBe(true);
    expect(of('related')).toContain('data:warehouse');
    expect(of('other')).toEqual(expect.arrayContaining(['lucide:snowflake', 'lucide:thermometer-snowflake']));
    const firstGlyph = keys.findIndex((key) => key.startsWith('lucide:'));
    expect(keys.slice(0, firstGlyph).every((key) => !key.startsWith('lucide:'))).toBe(true);
    expect(keys.slice(firstGlyph).every((key) => key.startsWith('lucide:'))).toBe(true);
  });

  test('"dbt", "airflow", "s3", "kafka" and "power bi" each lead with their one product icon', async () => {
    expect((await run('dbt')).of('match')).toEqual(['logos:dbt-icon']);
    expect((await run('airflow')).of('match')).toEqual(['logos:airflow-icon']);
    expect((await run('s3')).of('match')).toEqual(['aws:amazon-simple-storage-service']);
    expect((await run('kafka')).of('match')).toEqual(['logos:kafka-icon']);
    expect((await run('power bi')).of('match')).toEqual(['vendors:power-bi']);
  });

  test('"dbt" relates the transform and quality icons; "s3" relates longer S3 service names', async () => {
    expect((await run('dbt')).of('related')).toEqual(expect.arrayContaining(['data:transform', 'data:data-quality-check']));
    expect((await run('s3')).of('related')).toContain('aws:amazon-simple-storage-service-glacier');
  });

  test('a glyph that matches only by tag is dropped, not listed: "power bi" shows no power-plug glyphs', async () => {
    const { keys } = await run('power bi');
    expect(keys.filter((key) => key.startsWith('lucide:'))).toEqual([]);
  });

  test('a glyph tagged with the whole query word stays listed: "task" keeps the to-do checklist beside the Task build tool', async () => {
    const { keys } = await run('task');
    expect(keys).toContain('lucide:list-todo');
  });

  test('queries that name no product keep the plain ranking and carry no section', async () => {
    for (const query of ['database', 'warehouse', 'arrow', 'queue', 'user']) {
      const hits = await shared.search(query, { limit: 20 });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.every((hit) => hit.section === undefined)).toBe(true);
    }
    expect((await topKeys('warehouse', 1))[0]).toBe('data:warehouse');
  });
});

describe('library loading behaviour', () => {
  test('index and search are fetched lazily, once, even for concurrent callers', async () => {
    const { library, requests } = newLibrary();
    expect(requests).toEqual([]);
    await Promise.all([library.search('lambda'), library.search('s3'), library.search('dbt')]);
    expect(requests).toEqual(['index.json', INDEX.search]);
    await Promise.all([library.packs(), library.packs()]);
    expect(requests).toEqual(['index.json', INDEX.search]);
  });

  test('chunk fetches are deduplicated and cached', async () => {
    const { library, requests } = newLibrary();
    const [a, b] = await Promise.all([library.getChunk('aws', 'compute'), library.getChunk('aws', 'compute')]);
    expect(a).toBe(b);
    await library.getChunk('aws', 'compute');
    expect(requests.filter((r) => r === COMPUTE).length).toBe(1);
  });

  test('getIcon resolves through the search file and shares the chunk with other lookups', async () => {
    const { library, requests } = newLibrary();
    const [lambda, ec2] = await Promise.all([library.getIcon('aws:aws-lambda'), library.getIcon('aws:amazon-ec2')]);
    expect(lambda).toMatchObject({ key: 'aws:aws-lambda', packId: 'aws', chunkId: 'compute', name: 'AWS Lambda', mono: false });
    expect(lambda.svg.startsWith('<svg')).toBe(true);
    expect(lambda.w).toBeGreaterThan(0);
    expect(lambda.h).toBeGreaterThan(0);
    expect(ec2.chunkId).toBe('compute');
    expect(requests.filter((r) => r === COMPUTE).length).toBe(1);
  });

  test('getIcon with a known chunk id skips the search file (cheap cold loads on slow links)', async () => {
    const { library, requests } = newLibrary();
    const icon = await library.getIcon('aws:aws-lambda', 'compute');
    expect(icon.name).toBe('AWS Lambda');
    expect(requests).not.toContain(INDEX.search);
  });

  test('getSymbolIcon swaps a wordmark logo for its symbol-only variant and keeps the requested name', async () => {
    const docker = await shared.getSymbolIcon('logos:docker');
    expect(docker.key).toBe('logos:docker-icon');
    expect(docker.name).toBe((await shared.getIcon('logos:docker')).name);
    expect(docker.svg).toBe((await shared.getIcon('logos:docker-icon')).svg);
  });

  test('getSymbolIcon leaves symbol-only logos, logos without a variant and other packs alone', async () => {
    expect((await shared.getSymbolIcon('logos:docker-icon')).key).toBe('logos:docker-icon');
    expect((await shared.getSymbolIcon('logos:python')).key).toBe('logos:python');
    expect((await shared.getSymbolIcon('aws:aws-lambda')).key).toBe('aws:aws-lambda');
    expect((await shared.getSymbolIcon('simple-icons:githubactions')).key).toBe('simple-icons:githubactions');
    await expect(shared.getSymbolIcon('logos:does-not-exist')).rejects.toThrow('Unknown icon');
  });

  test('an icon with its own terms carries origin and source through getIcon', async () => {
    const dagster = await shared.getIcon('vendors:dagster');
    expect(dagster.origin).toBe('official');
    expect(dagster.source?.license).toBe('Apache-2.0');
    expect(dagster.source?.sourceUrl).toStartWith('https://github.com/dagster-io/dagster/');
    expect((await shared.getIcon('data:snowpipe')).origin).toBe('generated');
    expect((await shared.getIcon('aws:aws-lambda')).origin).toBeUndefined();
  });

  test('unknown keys and chunks fail clearly', async () => {
    const { library } = newLibrary();
    await expect(library.getIcon('aws:does-not-exist')).rejects.toThrow('Unknown icon');
    await expect(library.getIcon('aws:aws-lambda', 'storage')).rejects.toThrow('not in chunk');
    await expect(library.getChunk('aws', 'nope')).rejects.toThrow('Unknown chunk');
  });

  test('a failed request is not cached, so a retry can succeed', async () => {
    let failures = 1;
    const requests: string[] = [];
    const inner = createDiskFetch(requests);
    const flaky = ((input: string | URL | Request) => (failures-- > 0 ? Promise.resolve(new Response('', { status: 503 })) : inner(input))) as typeof globalThis.fetch;
    const library = createIconLibrary({ baseUrl: BASE_URL, fetch: flaky });
    await expect(library.search('lambda')).rejects.toThrow('HTTP 503');
    expect((await library.search('lambda'))[0]?.key).toBe('aws:aws-lambda');
  });

  test('a chunk deleted by a newer pack build is found again through a freshly read index', async () => {
    const requests: string[] = [];
    const inner = createDiskFetch(requests);
    const reloads: boolean[] = [];
    // The cached index still names a chunk file of the previous build; only a `reload` read returns the current one.
    const stale = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/index.json')) {
        const reload = init?.cache === 'reload';
        reloads.push(reload);
        const response = await inner(input);
        if (reload) return response;
        const old = (await response.json()) as PackIndex;
        const aws = old.packs.find((p) => p.id === 'aws');
        const chunk = aws?.chunks.find((c) => c.id === 'compute');
        if (chunk) chunk.file = 'aws/compute.0000000000.json';
        return Response.json(old);
      }
      return inner(input);
    }) as typeof globalThis.fetch;
    const library = createIconLibrary({ baseUrl: BASE_URL, fetch: stale });
    const icon = await library.getIcon('aws:aws-lambda', 'compute');
    expect(icon.name).toBe('AWS Lambda');
    expect(reloads).toEqual([false, true]);
    expect(requests).toContain('aws/compute.0000000000.json');
    expect(requests).toContain(COMPUTE);
    // The fresh index replaced the cached one: the next chunk does not read it again.
    await library.getChunk('aws', 'storage');
    expect(reloads).toEqual([false, true]);
  });

  test('a chunk that is missing under the fresh index too is an error after one index re-read, not a loop', async () => {
    const requests: string[] = [];
    const inner = createDiskFetch(requests);
    const missing = ((input: string | URL | Request) => (String(input).endsWith(`/${COMPUTE}`) ? Promise.resolve(new Response('', { status: 404 })) : inner(input))) as typeof globalThis.fetch;
    const library = createIconLibrary({ baseUrl: BASE_URL, fetch: missing });
    await expect(library.getChunk('aws', 'compute')).rejects.toThrow('HTTP 404');
    expect(requests.filter((r) => r === 'index.json').length).toBe(2);
  });

  test('packs() reports license metadata for every pack', async () => {
    const packs = await shared.packs();
    expect(packs.map((p) => p.id)).toEqual(['data', 'vendors', 'aws', 'azure', 'gcp', 'k8s', 'logos', 'simple-icons', 'lucide']);
    for (const pack of packs) {
      expect(pack.license.length).toBeGreaterThan(0);
      expect(pack.licenseUrl).toStartWith('https://');
      expect(pack.sourceUrl).toStartWith('https://');
      expect(pack.count).toBe(pack.chunks.reduce((sum, c) => sum + c.count, 0));
    }
  });
});

describe('generated output contract', () => {
  test('index, search rows and chunk files agree with each other', async () => {
    const packs = await shared.packs();
    const rows = (await Bun.file(join(PACKS_DIR, INDEX.search)).json()) as Array<[string, string, string, string, string]>;
    const rowsByChunk = new Map<string, number>();
    for (const [key, name, , packId, chunkId] of rows) {
      expect(key.startsWith(`${packId}:`)).toBe(true);
      expect(name.length).toBeGreaterThan(0);
      rowsByChunk.set(`${packId}/${chunkId}`, (rowsByChunk.get(`${packId}/${chunkId}`) ?? 0) + 1);
    }
    expect(new Set(rows.map((r) => r[0])).size).toBe(rows.length);

    for (const pack of packs) {
      for (const chunk of pack.chunks) {
        const file = Bun.file(join(PACKS_DIR, chunk.file));
        expect(chunk.file).toMatch(new RegExp(`^${pack.id}/${chunk.id}\\.[0-9a-f]{10}\\.json$`));
        expect(chunk.file).toBe(`${pack.id}/${chunk.id}.${new Bun.CryptoHasher('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex').slice(0, 10)}.json`);
        const body = (await file.json()) as { icons: Record<string, { name: string; svg: string; w: number; h: number; mono: boolean }> };
        const keys = Object.keys(body.icons);
        expect(keys.length).toBe(chunk.count);
        expect(rowsByChunk.get(`${pack.id}/${chunk.id}`)).toBe(chunk.count);
        const gzipBytes = Bun.gzipSync(new Uint8Array(await file.arrayBuffer()), { level: 9 }).length;
        // A single oversized icon may exceed the budget on its own; everything else must fit.
        if (keys.length > 1) expect(gzipBytes).toBeLessThanOrEqual(60 * 1024);
      }
    }
  });

  test('every pack file except the index and the successor map is named after its content, and no stale file remains', async () => {
    const hashOf = async (file: string) => new Bun.CryptoHasher('sha256').update(new Uint8Array(await Bun.file(join(PACKS_DIR, file)).arrayBuffer())).digest('hex').slice(0, PACK_FILE_HASH_LENGTH);
    expect(INDEX.search).toBe(`search.${await hashOf(INDEX.search)}.json`);
    const named = new Set([INDEX.search, ...INDEX.packs.flatMap((p) => p.chunks.map((c) => c.file))]);
    for (const file of named) expect(file).toMatch(HASHED_PACK_FILE);
    const onDisk = new Set<string>();
    for await (const file of new Bun.Glob('**/*.json').scan({ cwd: PACKS_DIR })) onDisk.add(file);
    onDisk.delete('index.json');
    onDisk.delete('data/successors.json');
    expect(onDisk).toEqual(named);
  });

  test('every shipped SVG is already sanitized, sized and self-contained', async () => {
    const packs = await shared.packs();
    let checked = 0;
    for (const pack of packs) {
      for (const chunk of pack.chunks) {
        const body = (await Bun.file(join(PACKS_DIR, chunk.file)).json()) as { icons: Record<string, { svg: string; w: number; h: number; mono: boolean }> };
        for (const [key, icon] of Object.entries(body.icons)) {
          // Sanitizing shipped output must be a no-op: the pipeline and the runtime share one sanitizer.
          if (sanitizeSvg(icon.svg) !== icon.svg) throw new Error(`${key} is not stable under sanitizeSvg`);
          expect(icon.svg).toMatch(/viewBox="[^"]+"/);
          expect(icon.svg).not.toMatch(/<svg[^>]*\s(?:width|height)=/);
          expect(icon.w).toBeGreaterThan(0);
          expect(icon.h).toBeGreaterThan(0);
          expect(icon.svg).not.toMatch(/https?:\/\/(?!www\.w3\.org\/(?:2000\/svg|1999\/xlink))/);
          if (pack.id === 'simple-icons' || pack.id === 'lucide') expect(icon.mono).toBe(true);
          if (pack.id === 'aws' || pack.id === 'azure') expect(icon.mono).toBe(false);
          checked++;
        }
      }
    }
    expect(checked).toBe(packs.reduce((sum, p) => sum + p.count, 0));
  });
});
