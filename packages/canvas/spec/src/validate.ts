import schemaJson from "../schema/model-v1.schema.json";
import { type MewdrawSpec, type SpecError, TABLE_KINDS, type ValidationResult } from "./types";

/** The JSON Schema of `mewdraw: model/v1`. Serve it for editor validation (`yaml-language-server: $schema=`). */
export const specSchema: Readonly<Record<string, unknown>> = schemaJson;

const MAX_ERRORS = 100;

/**
 * A deliberately small interpreter for the subset of JSON Schema that `model-v1.schema.json` uses.
 * It reads the published schema directly so the file and the validator cannot drift apart, and it
 * reports errors with document paths (`nodes[3].columns[1].key`) instead of schema paths.
 * Supported keywords: $ref, const, enum, type, required, properties, patternProperties,
 * additionalProperties:false, items, minItems, minimum, maximum, minLength, maxLength, if/then and
 * discriminated oneOf (every branch pins `type` with `const`).
 */
interface Schema {
	$ref?: string;
	const?: unknown;
	enum?: unknown[];
	type?: string | string[];
	required?: string[];
	properties?: Record<string, Schema>;
	patternProperties?: Record<string, Schema>;
	additionalProperties?: boolean;
	items?: Schema;
	minItems?: number;
	minimum?: number;
	maximum?: number;
	minLength?: number;
	maxLength?: number;
	oneOf?: Schema[];
	if?: Schema;
	then?: Schema;
	definitions?: Record<string, Schema>;
}

const ROOT = schemaJson as unknown as Schema;

function resolve(schema: Schema): Schema {
	if (!schema.$ref) return schema;
	const name = schema.$ref.replace("#/definitions/", "");
	const target = ROOT.definitions?.[name];
	if (!target) throw new Error(`schema $ref ${schema.$ref} does not resolve`);
	return target;
}

function typeName(value: unknown): string {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
	switch (type) {
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "number":
			return typeof value === "number" && Number.isFinite(value);
		case "array":
			return Array.isArray(value);
		case "object":
			return typeof value === "object" && value !== null && !Array.isArray(value);
		case "null":
			return value === null;
		default:
			return typeof value === type;
	}
}

const child = (path: string, key: string): string => (path ? `${path}.${key}` : key);
const show = (value: unknown): string => (typeof value === "string" ? JSON.stringify(value) : String(value));

/** Closest candidate within edit distance 2, for "did you mean" hints. */
function suggest(word: string, candidates: readonly string[]): string | undefined {
	let best: string | undefined;
	let bestDistance = 3;
	for (const candidate of candidates) {
		const d = distance(word, candidate);
		if (d < bestDistance) {
			best = candidate;
			bestDistance = d;
		}
	}
	return best;
}

function distance(a: string, b: string): number {
	if (Math.abs(a.length - b.length) > 2) return 3;
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		for (let j = 1; j <= b.length; j++) {
			row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		prev = row;
	}
	return prev[b.length]!;
}

function walk(value: unknown, schemaIn: Schema, path: string, errors: SpecError[]): void {
	if (errors.length >= MAX_ERRORS) return;
	const schema = resolve(schemaIn);
	const fail = (message: string, p = path): void => {
		if (errors.length < MAX_ERRORS) errors.push({ path: p, message });
	};

	if (schema.oneOf) {
		discriminated(value, schema.oneOf, path, errors);
		return;
	}
	if ("const" in schema && value !== schema.const) {
		fail(`must be ${show(schema.const)} (got ${show(value)})`);
		return;
	}
	if (schema.enum && !schema.enum.includes(value)) {
		const hint = typeof value === "string" ? suggest(value, schema.enum.map(String)) : undefined;
		fail(`must be one of ${schema.enum.join(", ")} (got ${show(value)})${hint ? `; did you mean ${hint}?` : ""}`);
		return;
	}
	if (schema.type) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		if (!types.some((t) => matchesType(value, t))) {
			const wanted = types.map((t) => `${/^[aeiou]/.test(t) ? "an" : "a"} ${t}`).join(" or ");
			fail(`must be ${wanted} (got ${typeName(value)})`);
			return;
		}
	}
	if (typeof value === "string") {
		if (schema.minLength !== undefined && value.length < schema.minLength) fail("must not be empty");
		if (schema.maxLength !== undefined && value.length > schema.maxLength) {
			fail(`must be at most ${schema.maxLength} characters (got ${value.length})`);
		}
	}
	if (typeof value === "number") {
		if (schema.minimum !== undefined && value < schema.minimum) fail(`must be >= ${schema.minimum} (got ${value})`);
		if (schema.maximum !== undefined && value > schema.maximum) fail(`must be <= ${schema.maximum} (got ${value})`);
	}
	if (Array.isArray(value)) {
		if (schema.minItems !== undefined && value.length < schema.minItems) {
			fail(`must have at least ${schema.minItems} item${schema.minItems === 1 ? "" : "s"}`);
		}
		const itemSchema = schema.items;
		if (itemSchema) for (let i = 0; i < value.length; i++) walk(value[i], itemSchema, `${path}[${i}]`, errors);
		return;
	}
	if (typeof value === "object" && value !== null)
		objectKeywords(value as Record<string, unknown>, schema, path, errors);
}

function objectKeywords(obj: Record<string, unknown>, schema: Schema, path: string, errors: SpecError[]): void {
	const props = schema.properties ?? {};
	for (const key of schema.required ?? []) {
		if (!(key in obj)) errors.push({ path: child(path, key), message: "is required" });
	}
	const patterns = Object.keys(schema.patternProperties ?? {}).map((p) => new RegExp(p));
	for (const [key, val] of Object.entries(obj)) {
		const sub = props[key];
		if (sub) {
			walk(val, sub, child(path, key), errors);
		} else if (!patterns.some((re) => re.test(key)) && schema.additionalProperties === false) {
			const allowed = Object.keys(props);
			const hint = suggest(key, allowed);
			errors.push({
				path: child(path, key),
				message: `unknown property${hint ? `; did you mean ${hint}?` : `; allowed: ${allowed.join(", ")}`}`,
			});
		}
	}
	if (schema.if && schema.then) {
		const probe: SpecError[] = [];
		walk(obj, schema.if, path, probe);
		if (probe.length === 0) walk(obj, schema.then, path, errors);
	}
}

/** `oneOf` where every branch fixes `type` with `const`: validate against the branch the document names. */
function discriminated(value: unknown, branches: Schema[], path: string, errors: SpecError[]): void {
	const resolved = branches.map(resolve);
	const tags = resolved.map((b) => b.properties?.type?.const).filter((t): t is string => typeof t === "string");
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		errors.push({ path, message: `must be an object (got ${typeName(value)})` });
		return;
	}
	const tag = (value as Record<string, unknown>).type;
	const index = tags.findIndex((t) => t === tag);
	if (index < 0) {
		const hint = typeof tag === "string" ? suggest(tag, tags) : undefined;
		const message =
			tag === undefined
				? `is required (one of ${tags.join(", ")})`
				: `must be one of ${tags.join(", ")} (got ${show(tag)})${hint ? `; did you mean ${hint}?` : ""}`;
		errors.push({ path: child(path, "type"), message });
		return;
	}
	walk(value, resolved[index]!, path, errors);
}

/** Cross-reference rules the schema cannot express: ids, endpoints, columns and views must resolve. */
function crossCheck(spec: MewdrawSpec, errors: SpecError[]): void {
	const push = (path: string, message: string): void => {
		if (errors.length < MAX_ERRORS) errors.push({ path, message });
	};
	const groupIds = new Map<string, number>();
	(spec.groups ?? []).forEach((g, i) => {
		const first = groupIds.get(g.id);
		if (first !== undefined)
			push(`groups[${i}].id`, `duplicate group id ${show(g.id)} (first used at groups[${first}])`);
		else groupIds.set(g.id, i);
	});

	const nodes = new Map<string, number>();
	const columns = new Map<string, Set<string>>();
	spec.nodes.forEach((n, i) => {
		const first = nodes.get(n.id);
		if (first !== undefined) push(`nodes[${i}].id`, `duplicate node id ${show(n.id)} (first used at nodes[${first}])`);
		else nodes.set(n.id, i);
		if (n.group !== undefined && !groupIds.has(n.group)) {
			const hint = suggest(n.group, [...groupIds.keys()]);
			push(
				`nodes[${i}].group`,
				`unknown group ${show(n.group)}${hint ? `; did you mean ${hint}?` : ""} (declare it in groups)`,
			);
		}
		const seen = new Map<string, number>();
		const names = new Set<string>();
		(n.columns ?? []).forEach((c, j) => {
			const dup = seen.get(c.name);
			if (dup !== undefined)
				push(`nodes[${i}].columns[${j}].name`, `duplicate column ${show(c.name)} (first used at columns[${dup}])`);
			else seen.set(c.name, j);
			names.add(c.name);
		});
		if (!first) columns.set(n.id, names);
	});

	const nodeAt = (id: string): number | undefined => nodes.get(id);
	const unknownNode = (path: string, id: string): void => {
		const hint = suggest(id, [...nodes.keys()]);
		push(path, `unknown node ${show(id)}${hint ? `; did you mean ${show(hint)}?` : ""}`);
	};

	(spec.edges ?? []).forEach((e, i) => {
		const base = `edges[${i}]`;
		if (e.type === "lineage") {
			if (nodeAt(e.from) === undefined) unknownNode(`${base}.from`, e.from);
			if (nodeAt(e.to) === undefined) unknownNode(`${base}.to`, e.to);
			if (e.from === e.to) push(`${base}.to`, "a lineage edge cannot connect a node to itself");
			return;
		}
		for (const side of ["from", "to"] as const) {
			const end = e[side];
			const idx = nodeAt(end.node);
			if (idx === undefined) {
				unknownNode(`${base}.${side}.node`, end.node);
				continue;
			}
			const node = spec.nodes[idx]!;
			if (!TABLE_KINDS.includes(node.kind)) {
				push(
					`${base}.${side}.node`,
					`${show(end.node)} has kind ${node.kind}; relationships connect source, seed, model or snapshot nodes`,
				);
				continue;
			}
			const known = columns.get(end.node) ?? new Set<string>();
			end.columns.forEach((c, j) => {
				if (known.has(c)) return;
				const hint = suggest(c, [...known]);
				push(
					`${base}.${side}.columns[${j}]`,
					`node ${show(end.node)} has no column ${show(c)}${hint ? `; did you mean ${show(hint)}?` : ""}`,
				);
			});
		}
		if (e.from.columns.length !== e.to.columns.length) {
			push(
				`${base}.to.columns`,
				`must list as many columns as from.columns (${e.from.columns.length}), got ${e.to.columns.length}`,
			);
		}
		if (e.ambiguous === true && e.origin !== "inferred") {
			push(`${base}.ambiguous`, `only inferred edges can be ambiguous (origin is ${show(e.origin)})`);
		}
		if (e.discriminator !== undefined) {
			if (e.ambiguous !== true) push(`${base}.discriminator`, "requires ambiguous: true");
			const known = columns.get(e.from.node);
			const col = e.discriminator.column;
			if (known !== undefined && known.size > 0 && !known.has(col)) {
				const hint = suggest(col, [...known]);
				push(
					`${base}.discriminator.column`,
					`node ${show(e.from.node)} has no column ${show(col)}${hint ? `; did you mean ${show(hint)}?` : ""}`,
				);
			}
		}
	});

	const viewIds = new Map<string, number>();
	(spec.views ?? []).forEach((v, i) => {
		const first = viewIds.get(v.id);
		if (first !== undefined) push(`views[${i}].id`, `duplicate view id ${show(v.id)} (first used at views[${first}])`);
		else viewIds.set(v.id, i);
		v.include?.nodes?.forEach((id, j) => {
			if (nodeAt(id) === undefined) unknownNode(`views[${i}].include.nodes[${j}]`, id);
		});
		v.include?.groups?.forEach((id, j) => {
			if (!groupIds.has(id)) push(`views[${i}].include.groups[${j}]`, `unknown group ${show(id)}`);
		});
	});
}

/** Validate an already-parsed document (from YAML or JSON). Returns every problem found, with document paths. */
export function validateSpec(input: unknown): ValidationResult {
	const errors: SpecError[] = [];
	walk(input, ROOT, "", errors);
	if (errors.length === 0) crossCheck(input as MewdrawSpec, errors);
	if (errors.length > 0) return { ok: false, errors };
	return { ok: true, spec: input as MewdrawSpec };
}

/** One error per line: `path: message`, with `(root)` for document-level problems. */
export function formatErrors(errors: readonly SpecError[]): string {
	const lines = errors.map((e) => `${e.path || "(root)"}: ${e.message}`);
	if (errors.length >= MAX_ERRORS) lines.push(`(stopped after ${MAX_ERRORS} errors)`);
	return lines.join("\n");
}
