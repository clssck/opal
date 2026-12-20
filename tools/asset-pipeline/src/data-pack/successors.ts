/**
 * "What usually comes next" for data pipeline tools, emitted as `assets/packs/data/successors.json`.
 *
 * The editor reads it when a node's anchor is clicked and offers the likely next steps (Snowflake -> dbt, Tableau,
 * Streamlit...). A node is looked up by icon key first (`byIcon`), then by its normalised label (`byLabel`), so
 * a plain text box labelled "Snowpipe" resolves the same way as the Snowpipe icon.
 *
 * Normalised label: lowercase, accents removed, split on non-alphanumerics, joined by single spaces (`words`).
 * Every icon key and successor id is validated against the built packs, so a renamed icon fails the build.
 */
import { words } from "../text";

export type SuccessorKind = "source" | "ingest" | "storage" | "transform" | "orchestrate" | "serve" | "quality" | "ml";

export interface SuccessorNode {
	label: string;
	/** Preferred icon key, used for the suggestion tile. */
	icon: string;
	kind: SuccessorKind;
}

export interface Successors {
	version: 1;
	nodes: Record<string, SuccessorNode>;
	/** Node ids, most likely first. */
	next: Record<string, string[]>;
	/** Any icon key (all packs) -> node id. */
	byIcon: Record<string, string>;
	/** Normalised label -> node id. */
	byLabel: Record<string, string>;
}

interface NodeSpec {
	id: string;
	label: string;
	kind: SuccessorKind;
	/** The first key is the preferred icon; the rest are other packs' icons for the same thing. */
	icons: string[];
	/** Other labels people write on a box for this node; the display label is always included. */
	labels?: string[];
	next: string[];
}

const NODES: NodeSpec[] = [
	// ------------------------------------------------------------------------------------------ sources
	{
		id: "s3",
		label: "Amazon S3",
		kind: "source",
		icons: ["aws:amazon-simple-storage-service", "data:object-storage"],
		labels: ["s3", "s3 bucket", "object storage", "data lake"],
		next: ["external-stage", "snowpipe", "glue", "databricks"],
	},
	{
		id: "blob",
		label: "Azure Blob / ADLS",
		kind: "source",
		icons: ["azure:storage-accounts", "azure:data-lake-storage-gen1", "azure:blob-block"],
		labels: ["adls", "azure blob", "blob storage", "azure data lake storage"],
		next: ["external-stage", "snowpipe", "adf", "databricks"],
	},
	{
		id: "kafka",
		label: "Kafka",
		kind: "source",
		icons: ["logos:kafka-icon", "aws:amazon-managed-streaming-for-apache-kafka"],
		labels: ["apache kafka", "confluent", "msk", "topic"],
		next: ["snowpipe", "databricks", "glue", "queue-topic"],
	},
	{
		id: "queue-topic",
		label: "Queue / Topic",
		kind: "source",
		icons: ["data:queue-topic", "azure:event-hubs", "aws:amazon-kinesis", "aws:amazon-kinesis-data-streams"],
		labels: ["event hub", "event hubs", "kinesis", "pub sub", "queue"],
		next: ["snowpipe", "databricks", "glue", "dynamic-table"],
	},
	{
		id: "api",
		label: "API",
		kind: "source",
		icons: ["data:api"],
		labels: ["rest api", "webhook", "saas"],
		next: ["fivetran", "adf", "external-stage", "snowpipe"],
	},
	{
		id: "source-system",
		label: "Source System",
		kind: "source",
		icons: ["data:source-system"],
		labels: [
			"oltp",
			"erp",
			"crm",
			"operational database",
			"postgres",
			"postgresql",
			"mysql",
			"oracle",
			"sql server",
			"salesforce",
			"sap",
		],
		next: ["fivetran", "adf", "airbyte", "kafka"],
	},
	{
		id: "file",
		label: "File",
		kind: "source",
		icons: ["data:file", "data:csv-file", "data:parquet-file", "vendors:parquet"],
		labels: ["csv", "csv file", "parquet", "parquet file", "json file", "flat file"],
		next: ["internal-stage", "external-stage", "snowpipe"],
	},

	// ------------------------------------------------------------------------------------------ ingestion
	{
		id: "fivetran",
		label: "Fivetran",
		kind: "ingest",
		icons: ["data:fivetran-connector", "data:elt-connector"],
		labels: ["stitch", "elt connector", "managed connector"],
		next: ["raw", "snowflake", "dbt", "data-quality"],
	},
	{ id: "airbyte", label: "Airbyte", kind: "ingest", icons: ["logos:airbyte-icon"], next: ["raw", "snowflake", "dbt"] },
	{
		id: "adf",
		label: "Azure Data Factory",
		kind: "ingest",
		icons: ["azure:data-factories"],
		labels: ["adf", "data factory"],
		next: ["internal-stage", "raw", "snowflake", "databricks"],
	},
	{
		id: "glue",
		label: "AWS Glue",
		kind: "ingest",
		icons: ["aws:aws-glue", "logos:aws-glue"],
		labels: ["glue", "glue job"],
		next: ["s3", "snowflake", "raw"],
	},
	{
		id: "internal-stage",
		label: "Internal Stage",
		kind: "ingest",
		icons: ["data:internal-stage"],
		labels: ["stage", "snowflake stage", "user stage", "table stage"],
		next: ["snowpipe", "raw", "table"],
	},
	{
		id: "external-stage",
		label: "External Stage",
		kind: "ingest",
		icons: ["data:external-stage"],
		labels: ["external stage", "storage integration"],
		next: ["snowpipe", "raw", "external-table"],
	},
	{
		id: "snowpipe",
		label: "Snowpipe",
		kind: "ingest",
		icons: ["data:snowpipe"],
		labels: ["pipe", "snowpipe streaming", "auto ingest"],
		next: ["raw", "stream", "dynamic-table", "task"],
	},

	// ------------------------------------------------------------------------------------------ Snowflake objects
	{
		id: "snowflake",
		label: "Snowflake",
		kind: "storage",
		icons: ["vendors:snowflake"],
		labels: ["snowflake data cloud", "data warehouse"],
		next: ["dbt", "tableau", "powerbi", "streamlit", "data-quality", "reverse-etl"],
	},
	{
		id: "database",
		label: "Database",
		kind: "storage",
		icons: ["data:database"],
		labels: ["snowflake database", "raw database", "analytics"],
		next: ["schema", "warehouse", "share"],
	},
	{
		id: "schema",
		label: "Schema",
		kind: "storage",
		icons: ["data:schema"],
		labels: ["snowflake schema", "schemas"],
		next: ["table", "view", "dynamic-table", "stream"],
	},
	{
		id: "raw",
		label: "RAW",
		kind: "storage",
		icons: ["data:bronze-layer"],
		labels: ["raw layer", "bronze", "landing"],
		next: ["stream", "dbt", "dynamic-table", "data-quality"],
	},
	{
		id: "table",
		label: "Table",
		kind: "storage",
		icons: ["data:table"],
		labels: ["tables"],
		next: ["stream", "view", "dynamic-table", "dbt", "powerbi"],
	},
	{
		id: "view",
		label: "View",
		kind: "storage",
		icons: ["data:view"],
		labels: ["secure view", "views"],
		next: ["tableau", "powerbi", "bi-dashboard", "share"],
	},
	{
		id: "materialized-view",
		label: "Materialized View",
		kind: "storage",
		icons: ["data:materialized-view"],
		labels: ["mv"],
		next: ["tableau", "powerbi", "bi-dashboard"],
	},
	{
		id: "dynamic-table",
		label: "Dynamic Table",
		kind: "storage",
		icons: ["data:dynamic-table"],
		labels: ["dt", "dynamic tables"],
		next: ["dynamic-table", "tableau", "powerbi", "streamlit", "data-quality"],
	},
	{
		id: "external-table",
		label: "External Table",
		kind: "storage",
		icons: ["data:external-table", "data:open-table-format", "vendors:iceberg", "data:delta-lake"],
		labels: ["iceberg table", "delta table", "open table format"],
		next: ["view", "dbt", "dynamic-table"],
	},
	{
		id: "stream",
		label: "Stream",
		kind: "storage",
		icons: ["data:stream"],
		labels: ["snowflake stream", "cdc", "change data capture"],
		next: ["task", "dynamic-table", "dbt"],
	},
	{
		id: "task",
		label: "Task",
		kind: "orchestrate",
		icons: ["data:task"],
		labels: ["snowflake task", "scheduled task"],
		next: ["table", "stored-procedure", "dbt", "task"],
	},
	{
		id: "warehouse",
		label: "Virtual Warehouse",
		kind: "storage",
		icons: ["data:warehouse"],
		labels: ["warehouse", "snowflake warehouse", "compute"],
		next: ["dbt", "tableau", "powerbi", "task"],
	},
	{
		id: "udf",
		label: "UDF",
		kind: "transform",
		icons: ["data:udf"],
		labels: ["user defined function", "function"],
		next: ["view", "table", "dbt"],
	},
	{
		id: "stored-procedure",
		label: "Stored Procedure",
		kind: "transform",
		icons: ["data:stored-procedure"],
		labels: ["procedure", "snowpark"],
		next: ["table", "task", "dbt"],
	},
	{
		id: "share",
		label: "Secure Share",
		kind: "serve",
		icons: ["data:secure-share"],
		labels: ["share", "data sharing", "marketplace"],
		next: ["powerbi", "tableau", "streamlit"],
	},

	// ------------------------------------------------------------------------------------------ transform and orchestrate
	{
		id: "dbt",
		label: "dbt",
		kind: "transform",
		icons: ["logos:dbt-icon"],
		labels: ["dbt model", "dbt project", "dbt core", "dbt cloud"],
		next: ["staging", "marts", "data-quality", "tableau", "powerbi", "airflow"],
	},
	{
		id: "transform",
		label: "Transform",
		kind: "transform",
		icons: ["data:transform"],
		labels: ["model", "sql model", "etl", "elt"],
		next: ["table", "data-quality", "tableau", "powerbi"],
	},
	{
		id: "staging",
		label: "STAGING",
		kind: "transform",
		icons: ["data:silver-layer"],
		labels: ["staging layer", "stg", "silver", "cleaned"],
		next: ["marts", "data-quality", "dbt"],
	},
	{
		id: "marts",
		label: "MARTS",
		kind: "serve",
		icons: ["data:gold-layer"],
		labels: ["mart", "data mart", "marts layer", "gold", "curated"],
		next: ["tableau", "powerbi", "streamlit", "looker", "reverse-etl", "ml-model"],
	},
	{
		id: "databricks",
		label: "Databricks",
		kind: "transform",
		icons: ["logos:databricks-icon"],
		labels: ["spark", "apache spark", "lakehouse"],
		next: ["snowflake", "ml-model", "powerbi", "tableau"],
	},
	{
		id: "airflow",
		label: "Airflow",
		kind: "orchestrate",
		icons: ["logos:airflow-icon", "aws:amazon-managed-workflows-for-apache-airflow"],
		labels: ["apache airflow", "airflow dag", "dag", "mwaa"],
		next: ["fivetran", "snowflake", "dbt", "data-quality"],
	},
	{
		id: "orchestrator",
		label: "Orchestrator",
		kind: "orchestrate",
		icons: ["data:orchestrator-dag", "vendors:dagster", "vendors:prefect"],
		labels: ["dagster", "prefect", "workflow", "orchestration"],
		next: ["dbt", "snowflake", "data-quality"],
	},
	{
		id: "scheduler",
		label: "Scheduler",
		kind: "orchestrate",
		icons: ["data:scheduler"],
		labels: ["cron", "schedule", "trigger"],
		next: ["task", "dbt", "airflow"],
	},

	// ------------------------------------------------------------------------------------------ quality and governance
	{
		id: "data-quality",
		label: "Data Quality Check",
		kind: "quality",
		icons: ["data:data-quality-check", "vendors:great-expectations"],
		labels: ["quality", "tests", "dbt test", "great expectations", "monte carlo", "soda", "observability"],
		next: ["marts", "tableau", "powerbi", "data-catalog"],
	},
	{
		id: "data-contract",
		label: "Data Contract",
		kind: "quality",
		icons: ["data:data-contract"],
		labels: ["contract", "odcs"],
		next: ["data-quality", "dbt", "data-catalog"],
	},
	{
		id: "data-catalog",
		label: "Data Catalog",
		kind: "quality",
		icons: ["data:data-catalog"],
		labels: ["catalog", "lineage", "metadata"],
		next: ["bi-dashboard", "data-contract"],
	},

	// ------------------------------------------------------------------------------------------ serving
	{ id: "tableau", label: "Tableau", kind: "serve", icons: ["logos:tableau-icon"], next: ["bi-dashboard", "share"] },
	{
		id: "powerbi",
		label: "Power BI",
		kind: "serve",
		icons: ["vendors:power-bi"],
		labels: ["powerbi", "pbi"],
		next: ["bi-dashboard", "share"],
	},
	{
		id: "looker",
		label: "Looker",
		kind: "serve",
		icons: ["logos:looker-icon"],
		labels: ["looker studio"],
		next: ["bi-dashboard", "share"],
	},
	{
		id: "streamlit",
		label: "Streamlit",
		kind: "serve",
		icons: ["logos:streamlit"],
		labels: ["streamlit in snowflake", "data app"],
		next: ["bi-dashboard", "ml-model"],
	},
	{
		id: "bi-dashboard",
		label: "BI Dashboard",
		kind: "serve",
		icons: ["data:bi-dashboard"],
		labels: ["dashboard", "report", "bi", "sigma", "sigma computing", "metabase", "superset"],
		next: ["reverse-etl", "share"],
	},
	{
		id: "reverse-etl",
		label: "Reverse ETL",
		kind: "serve",
		icons: ["data:reverse-etl"],
		labels: ["census", "hightouch", "activation", "data activation"],
		next: ["source-system", "api"],
	},
	{
		id: "ml-model",
		label: "ML Model",
		kind: "ml",
		icons: ["data:ml-model"],
		labels: ["machine learning", "model serving", "feature store"],
		next: ["api", "bi-dashboard", "table"],
	},
];

export function normalizeLabel(text: string): string {
	return words(text).join(" ");
}

/** Builds the lookup file; throws when an icon key is unknown, an id is reused, or a label/icon maps to two nodes. */
export function buildSuccessors(knownIconKeys: ReadonlySet<string>, specs: readonly NodeSpec[] = NODES): Successors {
	const ids = new Set(specs.map((s) => s.id));
	if (ids.size !== specs.length) throw new Error("successors: duplicate node id");
	const out: Successors = { version: 1, nodes: {}, next: {}, byIcon: {}, byLabel: {} };

	for (const spec of specs) {
		const preferred = spec.icons[0];
		if (preferred === undefined) throw new Error(`successors: node "${spec.id}" has no icon`);
		out.nodes[spec.id] = { label: spec.label, icon: preferred, kind: spec.kind };

		for (const key of spec.icons) {
			if (!knownIconKeys.has(key)) throw new Error(`successors: node "${spec.id}" names unknown icon "${key}"`);
			const owner = out.byIcon[key];
			if (owner !== undefined && owner !== spec.id)
				throw new Error(`successors: icon "${key}" belongs to both "${owner}" and "${spec.id}"`);
			out.byIcon[key] = spec.id;
		}
		for (const label of [spec.label, ...(spec.labels ?? [])]) {
			const norm = normalizeLabel(label);
			const owner = out.byLabel[norm];
			if (owner !== undefined && owner !== spec.id)
				throw new Error(`successors: label "${norm}" belongs to both "${owner}" and "${spec.id}"`);
			out.byLabel[norm] = spec.id;
		}

		for (const target of spec.next) {
			if (!ids.has(target)) throw new Error(`successors: node "${spec.id}" points at unknown node "${target}"`);
		}
		out.next[spec.id] = spec.next;
	}
	return out;
}
