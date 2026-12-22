import { describe, expect, test } from 'bun:test';
import { createSearchIndex, type SearchRow } from '../src';

// Rows in pack priority order, like search.json: vendor logos first, cloud service icons after.
const redisLogo: SearchRow = ['logos:redis', 'Redis', 'cache memory', 'logos', 'p1'];
const azureRedis: SearchRow = ['azure:cache-redis', 'Cache Redis', 'databases', 'azure', 'databases'];
const awsRedis: SearchRow = ['aws:res-amazon-elasticache-for-redis', 'Amazon ElastiCache for Redis', 'resource databases', 'aws', 'res'];
const gcpOther: SearchRow = ['gcp:memorystore', 'Memorystore', 'cache redis', 'gcp', 'databases'];

const keys = (rows: SearchRow[], query: string): string[] =>
  createSearchIndex(rows)
    .search(query)
    .map((hit) => hit.key);

describe('a query that names a vendor ranks the vendor logo above cloud services hosting its product', () => {
  test('"redis cache": the Redis logo leads the Azure and AWS hosted editions', () => {
    const hits = keys([redisLogo, azureRedis, awsRedis, gcpOther], 'redis cache');
    expect(hits[0]).toBe('logos:redis');
    expect(hits.indexOf('azure:cache-redis')).toBeGreaterThan(0);
  });

  test('without the vendor logo in the results the hosted editions keep their own ranking', () => {
    const noCache: SearchRow = ['logos:redis', 'Redis', '', 'logos', 'p1'];
    expect(keys([noCache, azureRedis], 'redis cache')).toEqual(['azure:cache-redis']);
  });

  test('a cloud service named exactly like the query still leads', () => {
    expect(keys([redisLogo, azureRedis], 'cache redis')[0]).toBe('azure:cache-redis');
  });

  test('a cloud service that does not name the vendor in its name is untouched', () => {
    const plain = createSearchIndex([gcpOther]).search('redis cache')[0];
    const withLogo = createSearchIndex([redisLogo, gcpOther]).search('redis cache').find((hit) => hit.key === gcpOther[0]);
    expect(withLogo?.score).toBe(plain?.score);
  });

  test("a logo of a cloud provider's own product is no vendor: AWS icons keep their scores", () => {
    const lambdaLogo: SearchRow = ['logos:aws-lambda', 'AWS Lambda', 'function', 'logos', 'p1'];
    const lambdaUrl: SearchRow = ['aws:aws-lambda-function-url', 'AWS Lambda Function Url', 'compute', 'aws', 'compute'];
    const alone = createSearchIndex([lambdaUrl]).search('lambda function')[0];
    const together = createSearchIndex([lambdaLogo, lambdaUrl]).search('lambda function').find((hit) => hit.key === lambdaUrl[0]);
    expect(together?.score).toBe(alone?.score);
  });

  test('the query word alone behaves as before: logo first, hosted editions follow', () => {
    const hits = keys([redisLogo, azureRedis, awsRedis], 'redis');
    expect(hits[0]).toBe('logos:redis');
    expect(hits).toContain('azure:cache-redis');
  });
});
