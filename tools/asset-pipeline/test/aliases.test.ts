import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createSearchIndex, type PackIndex, type SearchIndex, type SearchRow } from "@opal/canvas-assets";
import { ALIAS_RULES, applyAliases } from "../src/aliases";

const PACKS_DIR = join(import.meta.dir, "..", "..", "..", "assets", "packs");
const packIndex = (await Bun.file(join(PACKS_DIR, "index.json")).json()) as PackIndex;
const rows = (await Bun.file(join(PACKS_DIR, packIndex.search)).json()) as SearchRow[];
// The same ranking index the server (`/api/icons/search`) and the browser build from this file.
const index: SearchIndex = createSearchIndex(rows);

const keys = (query: string, limit = 5): string[] => index.search(query, { limit }).map((hit) => hit.key);

describe("applyAliases", () => {
	const base: SearchRow[] = [
		["azure:data-factories", "Data Factories", "analytics etl", "azure", "analytics"],
		["azure:blob-block", "Blob Block", "", "azure", "general"],
		["aws:aws-lambda", "AWS Lambda", "serverless", "aws", "compute"],
	];

	test("appends alias words to the tags of the named icons only", () => {
		const out = applyAliases(base, [{ keys: ["azure:data-factories"], aliases: ["Azure Data Factory", "ADF"] }]);
		expect(out[0]?.[2]).toBe("analytics etl factory adf");
		expect(out[1]).toEqual(base[1] as SearchRow);
		expect(out[2]).toEqual(base[2] as SearchRow);
	});

	test("fills empty tags without a leading space and drops stop words and repeats", () => {
		const out = applyAliases(base, [
			{ keys: ["azure:blob-block"], aliases: ["blob storage", "the blob of storage"] },
			{ keys: ["azure:blob-block"], aliases: ["storage"] },
		]);
		expect(out[1]?.[2]).toBe("storage");
	});

	test("does not touch name, key, pack or chunk and never mutates its input", () => {
		const snapshot = JSON.stringify(base);
		const out = applyAliases(base, [{ keys: ["aws:aws-lambda"], aliases: ["faas"] }]);
		expect(out[2]).toEqual(["aws:aws-lambda", "AWS Lambda", "serverless faas", "aws", "compute"]);
		expect(JSON.stringify(base)).toBe(snapshot);
	});

	test("an alias for an icon that does not exist fails the build", () => {
		expect(() => applyAliases(base, [{ keys: ["azure:nope", "azure:blob-block"], aliases: ["x"] }])).toThrow(
			"azure:nope",
		);
	});
});

describe("alias rules against the shipped packs", () => {
	test("every rule names icons that exist", () => {
		const known = new Set(rows.map((row) => row[0]));
		for (const rule of ALIAS_RULES) for (const key of rule.keys) expect(known.has(key)).toBe(true);
	});

	test("applying the rules again changes nothing, so search.json is already alias-complete", () => {
		expect(applyAliases(rows)).toEqual(rows);
	});

	// [query, icon that must lead the results, how many results to look in]
	const natural: Array<[string, string, number]> = [
		["snowpipe", "data:snowpipe", 1],
		["stage", "data:internal-stage", 4],
		["stage", "data:external-stage", 4],
		["warehouse", "data:warehouse", 1],
		["azure data factory", "azure:data-factories", 1],
		["data factory", "azure:data-factories", 1],
		["adf", "azure:data-factories", 1],
		["s3", "aws:amazon-simple-storage-service", 1],
		["blob", "azure:blob-block", 3],
		["adls", "azure:storage-accounts", 5],
		["event hub", "azure:event-hubs", 3],
		["kinesis", "aws:amazon-kinesis", 1],
		["glue", "aws:aws-glue", 1],
		["databricks", "logos:databricks-icon", 1],
		["power bi", "vendors:power-bi", 1],
		["fivetran", "data:fivetran-connector", 1],
		["dbt model", "logos:dbt-icon", 1],
		["airflow dag", "data:orchestrator-dag", 4],
		["dagster", "vendors:dagster", 1],
		["dagster", "data:orchestrator-dag", 3],
		["prefect", "vendors:prefect", 1],
		["great expectations", "vendors:great-expectations", 1],
		["great expectations", "data:data-quality-check", 3],
		["census", "data:reverse-etl", 1],
		["hightouch", "data:reverse-etl", 1],
		["redis cache", "logos:redis", 1],
		["taskfile", "simple-icons:task", 1],
	];
	for (const [query, key, within] of natural) {
		test(`"${query}" finds ${key} in the top ${within}`, () => {
			expect(keys(query, within)).toContain(key);
		});
	}

	test("server-side ranking and the pack filter agree with the same index", () => {
		expect(index.search("snowpipe", { pack: "data" })[0]?.key).toBe("data:snowpipe");
		expect(index.search("snowpipe", { pack: "aws" })).toEqual([]);
	});
});
