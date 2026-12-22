import { rmSync } from "node:fs";
import { describe, expect, test } from "bun:test";
import Ajv from "ajv";
import schema from "../schema/model-v1.schema.json";
import {
	CARDINALITIES,
	COLUMN_KEYS,
	EDGE_ORIGINS,
	formatErrors,
	type MewdrawSpec,
	NODE_KINDS,
	specSchema,
	validateSpec,
	VIEW_TYPES,
} from "../src";
import { parseSpecYaml } from "../src/yaml";

const fixture = (name: string): Promise<string> => Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).text();

/** A small valid spec the cases below mutate. */
function good(): MewdrawSpec {
	return {
		mewdraw: "model/v1",
		title: "Shop",
		project: { name: "shop", adapter: "duckdb" },
		groups: [
			{ id: "staging", label: "Staging", order: 1 },
			{ id: "marts", label: "Marts", order: 2 },
		],
		nodes: [
			{
				id: "model.shop.stg_customers",
				name: "stg_customers",
				kind: "model",
				group: "staging",
				columns: [
					{ name: "customer_id", data_type: "INTEGER", key: "pk", nullable: false, tests: ["unique", "not_null"] },
				],
			},
			{
				id: "model.shop.orders",
				name: "orders",
				kind: "model",
				group: "marts",
				columns: [
					{ name: "order_id", key: "pk" },
					{ name: "customer_id", key: "fk" },
				],
			},
		],
		edges: [
			{ type: "lineage", from: "model.shop.stg_customers", to: "model.shop.orders" },
			{
				type: "relationship",
				from: { node: "model.shop.orders", columns: ["customer_id"] },
				to: { node: "model.shop.stg_customers", columns: ["customer_id"] },
				cardinality: "many-to-one",
				origin: "dbt_test",
			},
		],
		views: [{ id: "marts", include: { groups: ["marts"] } }],
	};
}

const DELETE = Symbol("delete");

/**
 * Deep-copy the valid spec and apply `[path, value]` edits, where the path uses the same syntax as
 * error paths (`nodes[1].columns[0].key`) and `DELETE` removes the property. Cases use it to build
 * documents that are invalid on purpose.
 */
function bad(...edits: [path: string, value: unknown][]): unknown {
	const root: unknown = structuredClone(good());
	for (const [path, value] of edits) {
		const keys = path.split(/[.[\]]+/).filter(Boolean);
		const last = keys.pop()!;
		// The walk only visits containers that good() created or that earlier edits inserted.
		let cursor = root as Record<string, unknown>;
		for (const key of keys) cursor = cursor[key] as Record<string, unknown>;
		if (value === DELETE) delete cursor[last];
		else cursor[last] = value;
	}
	return root;
}

describe("validateSpec: valid input", () => {
	test("accepts a complete spec and returns it unchanged", () => {
		const result = validateSpec(good());
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.spec.nodes).toHaveLength(2);
	});

	test("accepts the minimal spec and x- extension keys", () => {
		expect(validateSpec({ mewdraw: "model/v1", title: "t", nodes: [] }).ok).toBe(true);
		const withExt = bad(["x-owner", "data-team"], ["nodes[0].x-lineage-hash", 42]);
		expect(validateSpec(withExt).ok).toBe(true);
	});

	test("accepts a versioned model with numeric and string versions", () => {
		const doc = bad(["nodes[0].version", 2], ["nodes[0].latest_version", "2"]);
		expect(validateSpec(doc).ok).toBe(true);
	});

	test("accepts an inferred relationship that carries confidence and reason", () => {
		const doc = bad(
			["edges[1].origin", "inferred"],
			["edges[1].confidence", 0.8],
			["edges[1].reason", "orders.sql:12 joins on customer_id"],
		);
		expect(validateSpec(doc).ok).toBe(true);
	});

	test("accepts two sibling ambiguous candidates and a lone one", () => {
		const doc = bad(...AMBIGUOUS, [
			"edges[1].discriminator",
			{ column: "customer_id", value: "customer" },
		]) as MewdrawSpec;
		const sibling = {
			...structuredClone(doc.edges![1]!),
			to: { node: "model.shop.orders", columns: ["order_id"] },
			discriminator: { column: "customer_id", value: "order" },
		} as NonNullable<MewdrawSpec["edges"]>[number];
		expect(validateSpec(doc).ok).toBe(true);
		expect(validateSpec({ ...doc, edges: [...doc.edges!, sibling] }).ok).toBe(true);
	});
});

interface Case {
	name: string;
	doc: unknown;
	errors: { path: string; message: string }[];
	/** The JSON Schema alone cannot express cross-reference rules, so ajv accepts these. */
	schemaAccepts?: boolean;
}

const cases: Case[] = [
	{ name: "not an object", doc: ["nodes"], errors: [{ path: "", message: "must be an object (got array)" }] },
	{
		name: "missing required top-level fields",
		doc: {},
		errors: [
			{ path: "mewdraw", message: "is required" },
			{ path: "title", message: "is required" },
			{ path: "nodes", message: "is required" },
		],
	},
	{
		name: "wrong format version",
		doc: bad(["mewdraw", "model/v2"]),
		errors: [{ path: "mewdraw", message: 'must be "model/v1" (got "model/v2")' }],
	},
	{
		name: "unknown top-level key gets a suggestion",
		doc: bad(["titel", "x"]),
		errors: [{ path: "titel", message: "unknown property; did you mean title?" }],
	},
	{
		name: "node kind outside the enum",
		doc: bad(["nodes[1].kind", "mdoel"]),
		errors: [
			{
				path: "nodes[1].kind",
				message:
					'must be one of source, seed, model, snapshot, exposure, metric, semantic_model (got "mdoel"); did you mean model?',
			},
		],
	},
	{
		name: "column key outside the enum",
		doc: bad(["nodes[1].columns[0].key", "primary"]),
		errors: [{ path: "nodes[1].columns[0].key", message: 'must be one of pk, fk, pk-fk (got "primary")' }],
	},
	{
		name: "wrong scalar types",
		doc: bad(["nodes[0].tags", "finance"], ["nodes[0].columns[0].nullable", "no"], ["nodes[1].name", 7]),
		errors: [
			{ path: "nodes[0].columns[0].nullable", message: "must be a boolean (got string)" },
			{ path: "nodes[0].tags", message: "must be an array (got string)" },
			{ path: "nodes[1].name", message: "must be a string (got number)" },
		],
	},
	{
		name: "empty required string and empty column list",
		doc: bad(["nodes[0].id", ""], ["edges[1].from.columns", []]),
		errors: [
			{ path: "nodes[0].id", message: "must not be empty" },
			{ path: "edges[1].from.columns", message: "must have at least 1 item" },
		],
	},
	{
		name: "edge without a discriminating type",
		doc: bad(["edges[0].type", DELETE]),
		errors: [{ path: "edges[0].type", message: "is required (one of lineage, relationship)" }],
	},
	{
		name: "edge type typo",
		doc: bad(["edges[1].type", "relationships"]),
		errors: [
			{
				path: "edges[1].type",
				message: 'must be one of lineage, relationship (got "relationships"); did you mean relationship?',
			},
		],
	},
	{
		name: "relationship missing its fields",
		doc: bad(["edges[1].cardinality", DELETE], ["edges[1].origin", DELETE], ["edges[1].to.columns", DELETE]),
		errors: [
			{ path: "edges[1].cardinality", message: "is required" },
			{ path: "edges[1].origin", message: "is required" },
			{ path: "edges[1].to.columns", message: "is required" },
		],
	},
	{
		name: "bad cardinality and origin",
		doc: bad(["edges[1].cardinality", "many-to-1"], ["edges[1].origin", "guess"]),
		errors: [
			{
				path: "edges[1].cardinality",
				message: 'must be one of one-to-one, one-to-many, many-to-one, many-to-many (got "many-to-1")',
			},
			{ path: "edges[1].origin", message: 'must be one of dbt_test, constraint, semantic, inferred (got "guess")' },
		],
	},
	{
		name: "inferred edge without confidence and reason",
		doc: bad(["edges[1].origin", "inferred"]),
		errors: [
			{ path: "edges[1].confidence", message: "is required" },
			{ path: "edges[1].reason", message: "is required" },
		],
	},
	{
		name: "confidence out of range and reason too long",
		doc: bad(["edges[1].origin", "inferred"], ["edges[1].confidence", 1.5], ["edges[1].reason", "x".repeat(301)]),
		errors: [
			{ path: "edges[1].confidence", message: "must be <= 1 (got 1.5)" },
			{ path: "edges[1].reason", message: "must be at most 300 characters (got 301)" },
		],
	},
	{
		name: "unknown property inside a column",
		doc: bad(["nodes[0].columns[0].data_typ", "INT"]),
		errors: [{ path: "nodes[0].columns[0].data_typ", message: "unknown property; did you mean data_type?" }],
	},
	{
		name: "duplicate node id",
		doc: bad(["nodes[2]", { id: "model.shop.orders", name: "orders_copy", kind: "model" }]),
		errors: [{ path: "nodes[2].id", message: 'duplicate node id "model.shop.orders" (first used at nodes[1])' }],
		schemaAccepts: true,
	},
	{
		name: "duplicate column name in a node",
		doc: bad(["nodes[1].columns[2]", { name: "order_id" }]),
		errors: [{ path: "nodes[1].columns[2].name", message: 'duplicate column "order_id" (first used at columns[0])' }],
		schemaAccepts: true,
	},
	{
		name: "node references an undeclared group",
		doc: bad(["nodes[0].group", "stagin"]),
		errors: [
			{ path: "nodes[0].group", message: 'unknown group "stagin"; did you mean staging? (declare it in groups)' },
		],
		schemaAccepts: true,
	},
	{
		name: "lineage edge to an unknown node",
		doc: bad(["edges[0].to", "model.shop.order"]),
		errors: [{ path: "edges[0].to", message: 'unknown node "model.shop.order"; did you mean "model.shop.orders"?' }],
		schemaAccepts: true,
	},
	{
		name: "lineage self loop",
		doc: bad(["edges[0].to", "model.shop.stg_customers"]),
		errors: [{ path: "edges[0].to", message: "a lineage edge cannot connect a node to itself" }],
		schemaAccepts: true,
	},
	{
		name: "relationship column that does not exist",
		doc: bad(["edges[1].from.columns", ["custmer_id"]]),
		errors: [
			{
				path: "edges[1].from.columns[0]",
				message: 'node "model.shop.orders" has no column "custmer_id"; did you mean "customer_id"?',
			},
		],
		schemaAccepts: true,
	},
	{
		name: "composite key sides of different length",
		doc: bad(["edges[1].from.columns", ["customer_id", "order_id"]]),
		errors: [{ path: "edges[1].to.columns", message: "must list as many columns as from.columns (2), got 1" }],
		schemaAccepts: true,
	},
	{
		name: "relationship endpoint that is not a table-like node",
		doc: bad(
			["nodes[2]", { id: "exposure.shop.dash", name: "dash", kind: "exposure" }],
			["edges[1].to.node", "exposure.shop.dash"],
		),
		errors: [
			{
				path: "edges[1].to.node",
				message: '"exposure.shop.dash" has kind exposure; relationships connect source, seed, model or snapshot nodes',
			},
		],
		schemaAccepts: true,
	},
	{
		name: "view that includes unknown nodes and groups",
		doc: bad(["views", [{ id: "v", include: { nodes: ["model.shop.nope"], groups: ["gold"] } }, { id: "v" }]]),
		errors: [
			{ path: "views[0].include.nodes[0]", message: 'unknown node "model.shop.nope"' },
			{ path: "views[0].include.groups[0]", message: 'unknown group "gold"' },
			{ path: "views[1].id", message: 'duplicate view id "v" (first used at views[0])' },
		],
		schemaAccepts: true,
	},
];
const AMBIGUOUS = [
	["edges[1].origin", "inferred"],
	["edges[1].confidence", 0.6],
	["edges[1].reason", "owner_type selects the table"],
	["edges[1].ambiguous", true],
] as [string, unknown][];

cases.push(
	{
		name: "ambiguous edge that is an artifact fact",
		doc: bad(["edges[1].ambiguous", true]),
		errors: [{ path: "edges[1].ambiguous", message: 'only inferred edges can be ambiguous (origin is "dbt_test")' }],
		schemaAccepts: true,
	},
	{
		name: "discriminator without ambiguous",
		doc: bad(["edges[1].discriminator", { column: "customer_id", value: "x" }]),
		errors: [{ path: "edges[1].discriminator", message: "requires ambiguous: true" }],
		schemaAccepts: true,
	},
	{
		name: "discriminator column that does not exist",
		doc: bad(...AMBIGUOUS, ["edges[1].discriminator", { column: "custmer_id", value: "x" }]),
		errors: [
			{
				path: "edges[1].discriminator.column",
				message: 'node "model.shop.orders" has no column "custmer_id"; did you mean "customer_id"?',
			},
		],
		schemaAccepts: true,
	},
	{
		name: "discriminator without a column",
		doc: bad(...AMBIGUOUS, ["edges[1].discriminator", { value: "x" }]),
		errors: [{ path: "edges[1].discriminator.column", message: "is required" }],
	},
	{
		name: "ambiguous is not a boolean",
		doc: bad(["edges[1].ambiguous", "yes"]),
		errors: [{ path: "edges[1].ambiguous", message: "must be a boolean (got string)" }],
	},
);

describe("validateSpec: error paths and messages", () => {
	for (const c of cases) {
		test(c.name, () => {
			const result = validateSpec(c.doc);
			expect(result.ok).toBe(false);
			if (!result.ok) expect(result.errors).toEqual(c.errors);
		});
	}

	test("formatErrors prints one `path: message` per line and names the root", () => {
		const result = validateSpec(["x"]);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(formatErrors(result.errors)).toBe("(root): must be an object (got array)");
	});

	test("stops collecting after 100 errors", () => {
		const doc = bad(["nodes", Array.from({ length: 150 }, () => ({ id: "", name: "x", kind: "model" }))]);
		const result = validateSpec(doc);
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.errors).toHaveLength(100);
			expect(formatErrors(result.errors).endsWith("(stopped after 100 errors)")).toBe(true);
		}
	});
});

describe("the published JSON Schema and the validator agree", () => {
	const ajv = new Ajv({ allErrors: true, strict: false });
	const validate = ajv.compile(schema);

	test("specSchema is the file served to editors", () => {
		expect(specSchema).toBe(schema);
	});

	test("enum lists in the schema equal the TypeScript constants", () => {
		const defs = schema.definitions;
		expect(defs.node.properties.kind.enum).toEqual([...NODE_KINDS]);
		expect(defs.column.properties.key.enum).toEqual([...COLUMN_KEYS]);
		expect(defs.relationshipEdge.properties.cardinality.enum).toEqual([...CARDINALITIES]);
		expect(defs.relationshipEdge.properties.origin.enum).toEqual([...EDGE_ORIGINS]);
		expect(defs.view.properties.type.enum).toEqual([...VIEW_TYPES]);
		expect(defs.viewFilter.properties.kinds.items.enum).toEqual([...NODE_KINDS]);
	});

	test("ajv accepts the valid spec", () => {
		expect(validate(good())).toBe(true);
	});

	for (const c of cases) {
		test(`same verdict as ajv: ${c.name}`, () => {
			const ours = validateSpec(c.doc).ok;
			const theirs = validate(c.doc);
			expect(ours).toBe(false);
			expect(theirs).toBe(c.schemaAccepts === true);
		});
	}

	test("the schema is itself a valid draft-07 schema", () => {
		expect(ajv.validateSchema(schema)).toBe(true);
	});
});

/**
 * The dbt skill ships `check_spec.py` so an agent can validate a spec with nothing but Python. It
 * re-implements this validator and a YAML subset parser; these tests make drift a failing test.
 */
describe("fixtures/mewdraw-dbt/scripts/check_spec.py agrees with the TypeScript validator", () => {
	const script = new URL("../../../../fixtures/mewdraw-dbt/scripts/check_spec.py", import.meta.url).pathname;
	const python = Bun.which("python3");
	const dir = `${import.meta.dir}/.tmp-parity`;

	function run(args: string[]): { code: number; out: string } {
		if (!python) throw new Error("python3 is not on PATH; the parity tests need it");
		const r = Bun.spawnSync([python, script, ...args]);
		return { code: r.exitCode ?? -1, out: r.stdout.toString() };
	}

	test("the skill's schema copy is byte-identical to the published schema", async () => {
		const copy = await Bun.file(
			new URL("../../../../fixtures/mewdraw-dbt/references/model-v1.schema.json", import.meta.url),
		).text();
		const published = await Bun.file(new URL("../schema/model-v1.schema.json", import.meta.url)).text();
		expect(copy).toBe(published);
	});

	const documents: [string, unknown][] = [
		["valid spec", good()],
		...cases.map((c): [string, unknown] => [c.name, c.doc]),
	];
	for (const [name, doc] of documents) {
		test(`same errors: ${name}`, async () => {
			const file = `${dir}/${name.replace(/\W+/g, "-")}.json`;
			await Bun.write(file, JSON.stringify(doc));
			const ours = validateSpec(doc);
			const theirs = JSON.parse(run([file, "--json"]).out) as unknown;
			expect(theirs).toEqual(ours.ok ? [] : ours.errors);
		});
	}

	test("parses every fixture to the same document as js-yaml", async () => {
		for (const name of ["jaffle-shop.mewdraw.yml", "jaffle-shop.enriched.mewdraw.yml", "tricky.mewdraw.yml"]) {
			const path = new URL(`./fixtures/${name}`, import.meta.url).pathname;
			const expected = parseSpecYaml(await Bun.file(path).text());
			expect(expected.ok).toBe(true);
			const dumped = run([path, "--dump"]);
			expect(dumped.code).toBe(0);
			expect(JSON.parse(dumped.out)).toEqual(expected.ok ? expected.spec : null);
			expect(run([path]).code).toBe(0);
		}
	});

	test("rejects YAML it cannot read faithfully, naming the line", async () => {
		const file = `${dir}/block-scalar.yml`;
		await Bun.write(file, "mewdraw: model/v1\ntitle: >\n  folded\nnodes: []\n");
		const r = run([file]);
		expect(r.code).toBe(1);
		expect(r.out).toContain("line 2");
		expect(r.out).toContain("block scalars");
	});

	test("cleanup", () => {
		rmSync(dir, { recursive: true, force: true });
	});
});

describe("parseSpecYaml", () => {
	const doc = ["mewdraw: model/v1", "title: T", "nodes:", "  - {id: a, name: a, kind: model}"].join("\n");

	test("parses and validates YAML", () => {
		const result = parseSpecYaml(doc);
		expect(result.ok).toBe(true);
	});

	test("accepts the same structure as JSON", () => {
		const result = parseSpecYaml(JSON.stringify(good()));
		expect(result.ok).toBe(true);
	});

	test("reports syntax errors with line and column", () => {
		const result = parseSpecYaml("mewdraw: model/v1\ntitle: [unclosed\nnodes: []\n");
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.errors).toHaveLength(1);
			expect(result.errors[0]!.path).toBe("");
			expect(result.errors[0]!.message).toMatch(/^YAML syntax error at line \d+, column \d+: /);
		}
	});

	test("duplicate keys are an error", () => {
		const result = parseSpecYaml("mewdraw: model/v1\ntitle: a\ntitle: b\nnodes: []\n");
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.errors[0]!.message).toContain("YAML syntax error");
	});

	test("an empty document is rejected", () => {
		expect(parseSpecYaml("")).toEqual({ ok: false, errors: [{ path: "", message: "the document is empty" }] });
	});

	test("structural errors keep document paths", () => {
		const result = parseSpecYaml(doc.replace("kind: model", "kind: table"));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.errors[0]!.path).toBe("nodes[0].kind");
	});

	test("unquoted timestamps and yes/no stay strings", () => {
		const text = [
			"mewdraw: model/v1",
			"title: yes",
			"project:",
			"  generated_at: 2026-11-21T08:05:37Z",
			"nodes: []",
		].join("\n");
		const result = parseSpecYaml(text);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.spec.title).toBe("yes");
			expect(result.spec.project?.generated_at).toBe("2026-11-21T08:05:37Z");
		}
	});

	test("the extractor's tricky identifiers survive YAML quoting", async () => {
		const result = parseSpecYaml(await fixture("tricky.mewdraw.yml"));
		expect(result.ok).toBe(true);
		if (result.ok) {
			const names = result.spec.nodes.flatMap((n) => n.columns ?? []).map((c) => c.name);
			for (const expected of [
				"Order ID",
				"select",
				"null",
				"yes",
				"a: b",
				"tab\there",
				"line\nbreak",
				"日本語",
				'quote"s',
				"#hash",
				"1e3",
				"-dash",
				"trailing ",
			]) {
				expect(names).toContain(expected);
			}
		}
	});

	test("the jaffle-shop fixtures are valid", async () => {
		for (const name of ["jaffle-shop.mewdraw.yml", "jaffle-shop.enriched.mewdraw.yml"]) {
			const result = parseSpecYaml(await fixture(name));
			if (!result.ok) throw new Error(`${name}\n${formatErrors(result.errors)}`);
			expect(result.ok).toBe(true);
		}
	});
});
