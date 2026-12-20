import { describe, expect, test } from 'bun:test';
import { pickIcon } from '../src/pick';
import type { IconHit } from '../src/types';

const hit = (key: string, name: string, tags = ''): IconHit => ({ key, name, tags, packId: key.split(':')[0] ?? '', chunkId: 'c', score: 1 });

const HITS = [
  hit('aws:lambda-function', 'AWS Lambda Function', 'serverless'),
  hit('aws:s3', 'Amazon S3', 'bucket storage object'),
  hit('data:snowpipe', 'Snowpipe', 'ingest continuous loading'),
  hit('data:stream', 'Stream', 'cdc change tracking'),
  hit('si:tableau', 'Tableau', 'bi analytics'),
  hit('lucide:database', 'Database', 'storage db'),
];

describe('pickIcon', () => {
  test('takes a hit whose name holds every query word, ignoring vendor words and plurals', () => {
    expect(pickIcon('S3', HITS)?.key).toBe('aws:s3');
    expect(pickIcon('Amazon S3', HITS)?.key).toBe('aws:s3');
    expect(pickIcon('AWS S3', HITS)?.key).toBe('aws:s3');
    expect(pickIcon('Streams', HITS)?.key).toBe('data:stream');
    expect(pickIcon('Snowpipe', HITS)?.key).toBe('data:snowpipe');
  });

  test('refuses a doubtful match instead of returning the top hit', () => {
    expect(pickIcon('dbt staging', HITS)).toBeUndefined();
    expect(pickIcon('Order approval', HITS)).toBeUndefined();
    expect(pickIcon('', HITS)).toBeUndefined();
    expect(pickIcon('---', HITS)).toBeUndefined();
  });

  test('tags count only when the caller allows them', () => {
    expect(pickIcon('bucket', HITS)?.key).toBe('aws:s3');
    expect(pickIcon('bucket', HITS, { nameOnly: true })).toBeUndefined();
    expect(pickIcon('Tableau', HITS, { nameOnly: true })?.key).toBe('si:tableau');
  });

  test('keeps the search order among acceptable hits', () => {
    const both = [hit('a:db', 'Database'), hit('b:db', 'Database')];
    expect(pickIcon('database', both)?.key).toBe('a:db');
  });
});
