/**
 * Types of the Mewdraw diagram spec (`mewdraw: model/v1`).
 *
 * The normative description is `schema/model-v1.schema.json`; these types mirror it and a test
 * keeps the enum lists below identical to the schema's. A spec is a YAML (or JSON) document
 * describing a dbt project as nodes, lineage edges and column-level relationships.
 */

export const SPEC_VERSION = "model/v1";

export const NODE_KINDS = ["source", "seed", "model", "snapshot", "exposure", "metric", "semantic_model"] as const;
export const COLUMN_KEYS = ["pk", "fk", "pk-fk"] as const;
export const CARDINALITIES = ["one-to-one", "one-to-many", "many-to-one", "many-to-many"] as const;
export const EDGE_ORIGINS = ["dbt_test", "constraint", "semantic", "inferred"] as const;
export const VIEW_TYPES = ["lineage", "erd"] as const;

export type NodeKind = (typeof NODE_KINDS)[number];
export type ColumnKey = (typeof COLUMN_KEYS)[number];
export type Cardinality = (typeof CARDINALITIES)[number];
export type EdgeOrigin = (typeof EDGE_ORIGINS)[number];
export type ViewType = (typeof VIEW_TYPES)[number];

/** Node kinds that are physical relations with columns and can take part in relationships. */
export const TABLE_KINDS: readonly NodeKind[] = ["source", "seed", "model", "snapshot"];

export interface SpecProject {
	name?: string;
	adapter?: string;
	dbt_version?: string;
	/** ISO 8601 time of the artifacts the facts came from. */
	generated_at?: string;
	/** False when the run had no catalog.json, so column types and undocumented columns are missing. */
	catalog?: boolean;
	extractor?: string;
	description?: string;
}

export interface SpecGroup {
	id: string;
	label: string;
	/** Left-to-right layer position in the lineage view; groups with equal order share a column. */
	order?: number;
}

export interface SpecColumn {
	/** Exactly as the warehouse stores it. */
	name: string;
	data_type?: string;
	description?: string;
	key?: ColumnKey;
	/** `false` only when proven by a not_null test or constraint; absent means unknown. */
	nullable?: boolean;
	tests?: string[];
}

export interface SpecNode {
	/** Stable unique id, the dbt `unique_id`. */
	id: string;
	name: string;
	kind: NodeKind;
	group?: string;
	package?: string;
	version?: number | string;
	latest_version?: number | string;
	database?: string;
	schema?: string;
	relation?: string;
	materialization?: string;
	detail?: string;
	description?: string;
	tags?: string[];
	url?: string;
	path?: string;
	columns?: SpecColumn[];
}

export interface LineageEdge {
	type: "lineage";
	/** Upstream node id. */
	from: string;
	/** Downstream node id. */
	to: string;
}

export interface Endpoint {
	node: string;
	/** One entry per key column; composite keys list several. */
	columns: string[];
}

export interface Discriminator {
	/** Column on the `from` node, e.g. `owner_type`; must exist when the node lists columns. */
	column: string;
	/** Value of `column` that selects this edge's target, e.g. `customer`. */
	value?: string;
}

export interface RelationshipEdge {
	type: "relationship";
	/** Referencing side: the foreign key. */
	from: Endpoint;
	/** Referenced side: the primary or unique key. */
	to: Endpoint;
	/** Read from -> to. */
	cardinality: Cardinality;
	/** Default true: a `to` row may have no `from` rows. */
	from_optional?: boolean;
	/** Default true: a `from` row may have no `to` row (nullable foreign key). */
	to_optional?: boolean;
	origin: EdgeOrigin;
	/** 0..1, required when `origin` is `inferred`. */
	confidence?: number;
	/** Required when `origin` is `inferred`. */
	reason?: string;
	evidence?: string;
	note?: string;
	/**
	 * true: this edge is one of several mutually exclusive candidate targets of the same `from` columns
	 * (a polymorphic association such as `owner_type` + `owner_id`); never treat it as a plain foreign key.
	 * Its siblings are the relationship edges with identical `from.node` and `from.columns`, all ambiguous.
	 * A lone ambiguous edge is legal (only one target was provable). Only allowed when `origin` is `inferred`.
	 */
	ambiguous?: boolean;
	/** Only with `ambiguous: true`: the from-node column that selects the target and the value selecting this one. */
	discriminator?: Discriminator;
}

export type SpecEdge = LineageEdge | RelationshipEdge;

export interface ViewFilter {
	nodes?: string[];
	groups?: string[];
	kinds?: NodeKind[];
	tags?: string[];
}

export interface SpecView {
	id: string;
	label?: string;
	type?: ViewType;
	include?: ViewFilter;
	layout?: { direction?: "LR" | "TB"; spacing?: "compact" | "normal" | "loose" };
}

export interface MewdrawSpec {
	mewdraw: typeof SPEC_VERSION;
	title: string;
	project?: SpecProject;
	groups?: SpecGroup[];
	nodes: SpecNode[];
	edges?: SpecEdge[];
	views?: SpecView[];
}

/** One problem found while validating a spec. */
export interface SpecError {
	/** Location in the document, e.g. `nodes[3].columns[1].key`; empty for the document root. */
	path: string;
	message: string;
}

export type ValidationResult = { ok: true; spec: MewdrawSpec } | { ok: false; errors: SpecError[] };
