/**
 * Original artwork of the `data` pack (MIT, drawn for Mewdraw): Snowflake objects, generic data pipeline concepts
 * and medallion layer badges.
 *
 * Style rules, so the set reads as one family at 32 px on light and dark boards:
 * - 24 x 24 grid, 1.75 stroke, round caps and joins, `currentColor` lines (the canvas renders them near-black and
 *   its dark theme filter turns them light).
 * - Snowflake objects add one translucent cyan tint shape; generic pipeline icons are line-only (and therefore
 *   tintable); medallion badges are filled in their metal colour and carry 1, 2 or 3 bars for bronze, silver, gold.
 * - No vendor artwork: product names appear only as search words.
 */

export interface DataIcon {
	slug: string;
	name: string;
	category: string;
	tags: string[];
	/** Inner SVG markup on the 24 x 24 grid; the adapter wraps it in the shared root element. */
	body: string;
	/** Whole-icon shift on the 24 grid, so the ink is centred on (12, 12) like its neighbours. Never scales: the stroke stays 1.75. */
	nudge?: [dx: number, dy: number];
}

const SNOWFLAKE = "Snowflake objects";
const PIPELINE = "Pipeline";
const MEDALLION = "Medallion layers";

/** Translucent cyan fill shared by every Snowflake object. */
const TINT = 'fill="#29B5E8" fill-opacity=".22" stroke="none"';

const TABLE_FRAME = '<rect x="3" y="4" width="18" height="16" rx="2"/>';

function medal(fill: string, line: string, bars: number): string {
	const ys = bars === 1 ? [9.5] : bars === 2 ? [8, 11] : [6.5, 9.5, 12.5];
	return [
		`<path d="M8.5 14.5 7 22l5-2.5 5 2.5-1.5-7.5" fill="${fill}" stroke="${line}"/>`,
		`<circle cx="12" cy="9.5" r="7" fill="${fill}" stroke="${line}"/>`,
		...ys.map((y) => `<path d="M9 ${y}h6" stroke="#fff" stroke-width="2"/>`),
	].join("");
}

export const DATA_ICONS: DataIcon[] = [
	// ------------------------------------------------------------------------------------------ Snowflake objects
	{
		slug: "database",
		name: "Database",
		category: SNOWFLAKE,
		tags: ["snowflake", "db", "catalog", "warehouse database", "raw", "analytics"],
		body: `<path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13z" ${TINT}/><ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13"/><path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/>`,
	},
	{
		slug: "schema",
		name: "Schema",
		category: SNOWFLAKE,
		tags: ["snowflake", "namespace", "staging", "marts", "raw", "layer"],
		body: `<rect x="3" y="4" width="18" height="5" rx="2" ${TINT}/><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><rect x="6" y="12" width="4.5" height="5" rx=".75"/><rect x="13.5" y="12" width="4.5" height="5" rx=".75"/>`,
	},
	{
		slug: "table",
		name: "Table",
		category: SNOWFLAKE,
		tags: ["snowflake", "sql", "relation", "rows", "columns", "entity"],
		body: `<path d="M5 4h14a2 2 0 0 1 2 2v3.5H3V6a2 2 0 0 1 2-2z" ${TINT}/>${TABLE_FRAME}<path d="M3 9.5h18M3 14.75h18M9.5 9.5V20"/>`,
	},
	{
		slug: "view",
		name: "View",
		category: SNOWFLAKE,
		tags: ["snowflake", "sql", "virtual table", "secure view", "query"],
		body: `<path d="M6 13.5s2.2-3.75 6-3.75 6 3.75 6 3.75-2.2 3.75-6 3.75-6-3.75-6-3.75z" ${TINT}/><rect x="3" y="4" width="18" height="16" rx="2" stroke-dasharray="3 2.5"/><path d="M6 13.5s2.2-3.75 6-3.75 6 3.75 6 3.75-2.2 3.75-6 3.75-6-3.75-6-3.75z"/><circle cx="12" cy="13.5" r="1.4"/>`,
	},
	{
		slug: "materialized-view",
		name: "Materialized View",
		category: SNOWFLAKE,
		tags: ["snowflake", "sql", "mv", "precomputed", "cached view"],
		body: `<path d="M5 4h14a2 2 0 0 1 2 2v3H3V6a2 2 0 0 1 2-2z" ${TINT}/>${TABLE_FRAME}<path d="M3 9h18"/><path d="M6.5 14.5s2-3.25 5.5-3.25 5.5 3.25 5.5 3.25-2 3.25-5.5 3.25-5.5-3.25-5.5-3.25z"/><circle cx="12" cy="14.5" r="1.2"/>`,
	},
	{
		slug: "dynamic-table",
		name: "Dynamic Table",
		category: SNOWFLAKE,
		tags: ["snowflake", "declarative", "refresh", "incremental", "streaming", "pipeline"],
		body: `<path d="M5 4h14a2 2 0 0 1 2 2v3H3V6a2 2 0 0 1 2-2z" ${TINT}/><path d="M12 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5"/><path d="M3 9h18M9 9v11"/><path d="M21.5 17.5a3.5 3.5 0 1 1-1.1-2.55"/><path d="M20.75 12.75v2.5h-2.5"/>`,
		nudge: [-0.25, -0.5],
	},
	{
		slug: "external-table",
		name: "External Table",
		category: SNOWFLAKE,
		tags: ["snowflake", "data lake", "iceberg", "external", "files", "s3"],
		body: `<path d="M5 4h14a2 2 0 0 1 2 2v3H3V6a2 2 0 0 1 2-2z" ${TINT}/><path d="M12 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5"/><path d="M3 9h18M9 9v11"/><path d="M15.5 20.5l5.5-5.5M17 15h4v4"/>`,
	},
	{
		slug: "internal-stage",
		name: "Stage (Internal)",
		category: SNOWFLAKE,
		tags: ["snowflake", "stage", "landing", "files", "put", "copy into", "user stage", "table stage"],
		body: `<path d="M3 14h5l1.5 2.5h5L16 14h5v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" ${TINT}/><path d="M3 14l2.5-6H8M16 8h2.5L21 14v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 14h5l1.5 2.5h5L16 14h5"/><path d="M12 3v8M9 8.25 12 11l3-2.75"/>`,
		nudge: [0, 0.5],
	},
	{
		slug: "external-stage",
		name: "Stage (External)",
		category: SNOWFLAKE,
		tags: ["snowflake", "stage", "s3", "blob", "adls", "gcs", "storage integration", "landing", "files"],
		body: `<path d="M3 15h5l1.5 2.5h5L16 15h5v3.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" ${TINT}/><path d="M3 15l2-4.5M21 15l-2-4.5M3 15v3.5A1.5 1.5 0 0 0 4.5 20h15a1.5 1.5 0 0 0 1.5-1.5V15"/><path d="M3 15h5l1.5 2.5h5L16 15h5"/><path d="M8.5 9.5a2.75 2.75 0 0 1 .3-5.5 3.75 3.75 0 0 1 7 1.1A2.25 2.25 0 0 1 15.5 9.5z"/><path d="M12 9.5v4.5"/>`,
		nudge: [0, 1],
	},
	{
		slug: "snowpipe",
		name: "Snowpipe",
		category: SNOWFLAKE,
		tags: [
			"snowflake",
			"pipe",
			"ingest",
			"ingestion",
			"auto ingest",
			"continuous",
			"copy into",
			"streaming",
			"snowpipe streaming",
		],
		body: `<path d="M3 7h9a7 7 0 0 1 7 7v7h-6v-7a1 1 0 0 0-1-1H3z" ${TINT}/><path d="M3 7h9a7 7 0 0 1 7 7v7"/><path d="M3 13h9a1 1 0 0 1 1 1v7"/><path d="M3 5v10M11 21h10"/><path d="M6 10h3"/>`,
		nudge: [0, -1],
	},
	{
		slug: "stream",
		name: "Stream",
		category: SNOWFLAKE,
		tags: ["snowflake", "cdc", "change data capture", "changes", "delta", "offset"],
		body: `<rect x="2.5" y="3.5" width="19" height="17" rx="3" ${TINT}/><path d="M5 8c1.75-1.25 3.5-1.25 5.25 0s3.5 1.25 5.25 0"/><path d="M5 12c1.75-1.25 3.5-1.25 5.25 0s3.5 1.25 5.25 0"/><path d="M5 16c1.75-1.25 3.5-1.25 5.25 0s3.5 1.25 5.25 0"/><path d="M17.5 9.5 20 12l-2.5 2.5"/>`,
	},
	{
		slug: "task",
		name: "Task",
		category: SNOWFLAKE,
		tags: ["snowflake", "scheduled", "sql", "job", "cron", "dag", "run"],
		body: `<rect x="3" y="3" width="18" height="18" rx="3" ${TINT}/><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M10 8.25v7.5L16 12z"/>`,
	},
	{
		slug: "warehouse",
		name: "Warehouse",
		category: SNOWFLAKE,
		tags: ["snowflake", "warehouse", "compute", "cluster", "wh", "credits"],
		body: `<path d="M3 20.5V8.75L12 3.5l9 5.25v11.75z" ${TINT}/><path d="M3 20.5V8.75L12 3.5l9 5.25v11.75z"/><path d="M13 9 10 14.5h4l-3 5"/>`,
	},
	{
		slug: "udf",
		name: "UDF",
		category: SNOWFLAKE,
		tags: ["snowflake", "user defined function", "function", "udtf", "external function", "snowpark"],
		body: `<rect x="2.5" y="3.5" width="19" height="17" rx="3" ${TINT}/><path d="M7 18c1.25 0 1.75-.75 2-2.5l1.2-8C10.45 5.75 11 5 12.25 5"/><path d="M7 10.5h5"/><path d="M15 9.5c-1.25 1.75-1.25 4.25 0 6M19 9.5c1.25 1.75 1.25 4.25 0 6"/>`,
	},
	{
		slug: "stored-procedure",
		name: "Stored Procedure",
		category: SNOWFLAKE,
		tags: ["snowflake", "procedure", "proc", "sproc", "sql", "script", "snowpark"],
		body: `<rect x="8" y="6" width="8" height="12" rx="1" ${TINT}/><path d="M8 4H7a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h1"/><path d="M16 4h1a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-1"/><path d="M10 9h4M10 12h4M10 15h2.5"/>`,
	},
	{
		slug: "secure-share",
		name: "Secure Share",
		category: SNOWFLAKE,
		tags: ["snowflake", "share", "data sharing", "marketplace", "listing", "reader account"],
		body: `<circle cx="6" cy="12" r="3" ${TINT}/><circle cx="18" cy="6" r="3" ${TINT}/><circle cx="18" cy="18" r="3" ${TINT}/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.7 10.7l6.6-3.4M8.7 13.3l6.6 3.4"/>`,
	},
	{
		slug: "file-format",
		name: "File Format",
		category: SNOWFLAKE,
		tags: ["snowflake", "file format", "csv", "json", "parquet", "copy into", "format options", "stage"],
		body: `<path d="M5 6a2 2 0 0 1 2-2h7l5 5v1H5z" ${TINT}/><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 13h7M8.5 16.5h4"/>`,
	},
	{
		slug: "masking-policy",
		name: "Masking Policy",
		category: SNOWFLAKE,
		tags: [
			"snowflake",
			"masking",
			"mask",
			"dynamic data masking",
			"pii",
			"column security",
			"row access policy",
			"privacy",
			"policy",
		],
		body: `<rect x="3" y="7" width="18" height="10" rx="2" ${TINT}/><rect x="3" y="7" width="18" height="10" rx="2"/><circle cx="8" cy="12" r="1.25" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none"/><circle cx="16" cy="12" r="1.25" fill="currentColor" stroke="none"/>`,
	},
	{
		slug: "resource-monitor",
		name: "Resource Monitor",
		category: SNOWFLAKE,
		tags: ["snowflake", "resource monitor", "credits", "quota", "cost", "budget", "spend", "usage", "gauge"],
		body: `<circle cx="12" cy="12" r="9" ${TINT}/><path d="M7.5 19.8A9 9 0 1 1 16.5 19.8"/><path d="M12 12l3.5-3.5"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>`,
		nudge: [0, 0.4],
	},
	{
		slug: "role",
		name: "Role",
		category: SNOWFLAKE,
		tags: [
			"snowflake",
			"role",
			"user",
			"grant",
			"rbac",
			"privilege",
			"permission",
			"access control",
			"accountadmin",
			"sysadmin",
		],
		body: `<circle cx="12" cy="7.5" r="3.5" ${TINT}/><circle cx="12" cy="7.5" r="3.5"/><path d="M3.5 20v-.5a5 5 0 0 1 5-5h7a5 5 0 0 1 5 5v.5z"/>`,
	},
	{
		slug: "account",
		name: "Account",
		category: SNOWFLAKE,
		tags: ["snowflake", "account", "organization", "org", "tenant", "region", "cloud account", "reader account"],
		body: `<rect x="5" y="3" width="10" height="18" rx="2" ${TINT}/><path d="M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M15 10h2a2 2 0 0 1 2 2v9M3 21h18"/><path d="M9 7.5h2M9 11.5h2M9 15.5h2"/>`,
	},

	// ------------------------------------------------------------------------------------------ Pipeline
	{
		slug: "source-system",
		name: "Source System",
		category: PIPELINE,
		tags: ["source", "application", "app", "erp", "crm", "oltp", "server", "upstream"],
		body: `<rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><path d="M7 7h.01M7 17h.01M11 7h6M11 17h6"/>`,
	},
	{
		slug: "api",
		name: "API",
		category: PIPELINE,
		tags: ["endpoint", "rest", "http", "webhook", "saas", "source"],
		body: `<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M3 12h4M17 12h4M12 3v4M12 17v4"/><circle cx="12" cy="12" r="1.5"/>`,
	},
	{
		slug: "file",
		name: "File",
		category: PIPELINE,
		tags: ["document", "export", "extract", "flat file", "json", "source"],
		body: `<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>`,
	},
	{
		slug: "csv-file",
		name: "CSV File",
		category: PIPELINE,
		tags: ["csv", "comma separated", "spreadsheet", "flat file", "file"],
		body: `<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8 12h8M8 15.5h8M11.5 10.5v8"/>`,
	},
	{
		slug: "parquet-file",
		name: "Parquet File",
		category: PIPELINE,
		tags: ["parquet", "columnar", "avro", "orc", "iceberg", "file"],
		body: `<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 11v7M12 11v7M15.5 11v7"/>`,
	},
	{
		slug: "object-storage",
		name: "Object Storage",
		category: PIPELINE,
		tags: ["bucket", "s3", "blob", "adls", "gcs", "data lake", "landing zone", "storage"],
		body: `<ellipse cx="12" cy="6" rx="8" ry="2.5"/><path d="M4 6l1.8 13.2c.2 1 2.9 1.8 6.2 1.8s6-.8 6.2-1.8L20 6"/><path d="M5 12.5c1.5.9 4 1.5 7 1.5s5.5-.6 7-1.5"/>`,
	},
	{
		slug: "queue-topic",
		name: "Queue / Topic",
		category: PIPELINE,
		tags: ["queue", "topic", "kafka", "event hub", "kinesis", "pubsub", "messaging", "events", "streaming"],
		body: `<rect x="3" y="7" width="13" height="10" rx="2"/><path d="M6.25 7v10M9.5 7v10M12.75 7v10"/><path d="M16 12h5M19 10l2 2-2 2"/>`,
	},
	{
		slug: "elt-connector",
		name: "ELT Connector",
		category: PIPELINE,
		tags: [
			"connector",
			"ingestion",
			"extract",
			"load",
			"replication",
			"managed",
			"fivetran",
			"airbyte",
			"stitch",
			"sync",
		],
		body: `<path d="M9 3v4M15 3v4"/><path d="M6 7h12v4a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>`,
	},
	{
		slug: "scheduler",
		name: "Scheduler",
		category: PIPELINE,
		tags: ["schedule", "cron", "trigger", "timer", "batch", "dag", "airflow dag"],
		body: `<circle cx="12" cy="13.25" r="7.25"/><path d="M12 9.5v3.75l2.5 2.5"/><path d="M5.5 3.5 3.5 5.5M18.5 3.5l2 2"/>`,
	},
	{
		slug: "orchestrator-dag",
		name: "Orchestrator DAG",
		category: PIPELINE,
		tags: ["orchestration", "workflow", "dag", "airflow", "dagster", "prefect", "pipeline", "jobs"],
		body: `<rect x="3" y="3" width="6" height="5" rx="1"/><rect x="15" y="3" width="6" height="5" rx="1"/><rect x="9" y="16" width="6" height="5" rx="1"/><path d="M6 8v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8M12 12v4"/>`,
	},
	{
		slug: "transform",
		name: "Transform",
		category: PIPELINE,
		tags: ["transformation", "model", "dbt model", "sql model", "etl", "elt", "clean", "join"],
		body: `<rect x="2.5" y="3.5" width="7" height="7" rx="1.5"/><circle cx="17" cy="17" r="3.75"/><path d="M12.5 7h3a2 2 0 0 1 2 2v2.5"/><path d="M15 9.25l2.5 2.5 2.5-2.5"/><path d="M11.5 17h-3a2 2 0 0 1-2-2v-1.5"/>`,
		nudge: [0.35, 0],
	},
	{
		slug: "data-quality-check",
		name: "Data Quality Check",
		category: PIPELINE,
		tags: [
			"quality",
			"test",
			"tests",
			"validation",
			"expectations",
			"great expectations",
			"observability",
			"monte carlo",
			"assert",
		],
		body: `<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>`,
	},
	{
		slug: "data-contract",
		name: "Data Contract",
		category: PIPELINE,
		tags: ["contract", "schema", "sla", "odcs", "agreement", "interface"],
		body: `<path d="M11 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9l5 5v3"/><path d="M15 3v5h5"/><path d="M8 9h4M8 13h6"/><circle cx="17" cy="16" r="3"/><path d="M15.5 18.5 15 21l2-1 2 1-.5-2.5"/>`,
	},
	{
		slug: "data-catalog",
		name: "Data Catalog",
		category: PIPELINE,
		tags: ["catalog", "metadata", "lineage", "glossary", "discovery", "governance"],
		body: `<path d="M3 5h6a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H3z"/><path d="M21 5h-6a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h7z"/>`,
		nudge: [0, -0.5],
	},
	{
		slug: "bi-dashboard",
		name: "BI Dashboard",
		category: PIPELINE,
		tags: [
			"dashboard",
			"report",
			"reporting",
			"bi",
			"business intelligence",
			"charts",
			"tableau",
			"power bi",
			"looker",
			"sigma",
			"streamlit",
			"analytics",
		],
		body: `<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7.5 17v-4M12 17V7.5M16.5 17v-7"/>`,
	},
	{
		slug: "ml-model",
		name: "ML Model",
		category: PIPELINE,
		tags: ["machine learning", "model", "ai", "prediction", "feature store", "training", "inference"],
		body: `<circle cx="5" cy="7" r="2"/><circle cx="5" cy="17" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="7" r="2"/><circle cx="19" cy="17" r="2"/><path d="M6.7 8.2 10.3 10.8M6.7 15.8l3.6-2.6M13.7 10.8l3.6-2.6M13.7 13.2l3.6 2.6"/>`,
	},
	{
		slug: "reverse-etl",
		name: "Reverse ETL",
		category: PIPELINE,
		tags: ["activation", "sync", "census", "hightouch", "operational analytics", "crm sync"],
		body: `<ellipse cx="7" cy="6" rx="4" ry="2"/><path d="M3 6v10c0 1.1 1.8 2 4 2s4-.9 4-2V6"/><rect x="15" y="13" width="6" height="8" rx="1"/><path d="M11 9h5a2 2 0 0 1 2 2v2"/><path d="M16 11l2 2 2-2"/>`,
		nudge: [0, -0.5],
	},
	{
		slug: "open-table-format",
		name: "Open Table Format",
		category: PIPELINE,
		tags: [
			"iceberg",
			"apache iceberg",
			"delta lake",
			"delta",
			"hudi",
			"lakehouse",
			"table format",
			"snapshots",
			"time travel",
			"acid",
		],
		body: `<rect x="3" y="8" width="14" height="12" rx="2"/><path d="M3 12.5h14M8 12.5V20"/><path d="M7 8V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2"/>`,
	},
	{
		slug: "cdc",
		name: "CDC (Change Data Capture)",
		category: PIPELINE,
		tags: ["cdc", "change data capture", "debezium", "binlog", "wal", "replication", "delta", "changes", "log based"],
		body: `<ellipse cx="6.5" cy="6" rx="3.5" ry="1.75"/><path d="M3 6v12c0 1 1.6 1.75 3.5 1.75S10 19 10 18V6"/><path d="M12.5 9.5l2.5 2.5-2.5 2.5"/><path d="M18.5 8 21 16h-5z"/>`,
	},
	{
		slug: "api-gateway",
		name: "API Gateway",
		category: PIPELINE,
		tags: ["api gateway", "gateway", "kong", "apigee", "rate limit", "routing", "endpoint", "ingress", "rest"],
		body: `<rect x="8" y="6" width="8" height="12" rx="2"/><path d="M3 12h5M16 12h1.5M17.5 12 21 7M17.5 12h3.5M17.5 12 21 17"/>`,
	},
	{
		slug: "notebook",
		name: "Notebook",
		category: PIPELINE,
		tags: ["notebook", "jupyter", "databricks notebook", "colab", "python", "exploration", "data science", "code"],
		body: `<rect x="5" y="3" width="16" height="18" rx="2"/><path d="M3 7.5h4M3 12h4M3 16.5h4"/><path d="M11 10.5l2.5 2.5-2.5 2.5M15.5 16h2.5"/>`,
	},
	{
		slug: "feature-store",
		name: "Feature Store",
		category: PIPELINE,
		tags: [
			"feature store",
			"features",
			"feast",
			"tecton",
			"ml features",
			"embeddings store",
			"training data",
			"online store",
		],
		body: `<ellipse cx="9" cy="6" rx="6" ry="2.25"/><path d="M3 6v12c0 1.25 2.7 2.25 6 2.25s6-1 6-2.25V6"/><path d="M3 12c0 1.25 2.7 2.25 6 2.25s6-1 6-2.25"/><circle cx="20" cy="7" r="1.25" fill="currentColor" stroke="none"/><circle cx="20" cy="12" r="1.25" fill="currentColor" stroke="none"/><circle cx="20" cy="17" r="1.25" fill="currentColor" stroke="none"/>`,
		nudge: [0.4, 0],
	},
	{
		slug: "vector-database",
		name: "Vector Database",
		category: PIPELINE,
		tags: [
			"vector database",
			"vector db",
			"embeddings",
			"pinecone",
			"pgvector",
			"weaviate",
			"qdrant",
			"milvus",
			"similarity search",
			"rag",
		],
		body: `<ellipse cx="12" cy="5.5" rx="8" ry="2.5"/><path d="M4 5.5v13c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-13"/><path d="M9 13.5l6-1.5M9 13.5l3 3.5M15 12l-3 5"/><circle cx="9" cy="13.5" r=".5"/><circle cx="15" cy="12" r=".5"/><circle cx="12" cy="17" r=".5"/>`,
	},
	{
		slug: "data-lake",
		name: "Data Lake",
		category: PIPELINE,
		tags: ["data lake", "lake", "raw storage", "adls", "s3", "gcs", "landing", "unstructured"],
		body: `<ellipse cx="12" cy="8" rx="9" ry="3"/><path d="M3 8v5c0 4 4 7 9 7s9-3 9-7V8"/><path d="M7 14c1.7-1.2 3.3-1.2 5 0s3.3 1.2 5 0"/>`,
		nudge: [0, -0.5],
	},
	{
		slug: "lakehouse",
		name: "Lakehouse",
		category: PIPELINE,
		tags: ["lakehouse", "data lakehouse", "databricks", "delta", "iceberg", "open table format", "unified analytics"],
		body: `<path d="M3 11l9-7 9 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M8.5 14c1.2-1 2.3-1 3.5 0s2.3 1 3.5 0M8.5 17.5c1.2-1 2.3-1 3.5 0s2.3 1 3.5 0"/>`,
	},
	{
		slug: "reverse-proxy",
		name: "Reverse Proxy",
		category: PIPELINE,
		tags: [
			"reverse proxy",
			"proxy",
			"nginx",
			"envoy",
			"haproxy",
			"traefik",
			"load balancer",
			"ingress",
			"tls termination",
		],
		body: `<rect x="8" y="5" width="8" height="14" rx="1.5"/><path d="M11 9h2M11 12h2"/><path d="M3 9h3m-1-1.5L6.5 9 5 10.5M3 15h3m1.5-1.5L6 15l1.5 1.5"/><path d="M18 9h3m-1.5-1.5L21 9l-1.5 1.5M18 15h3"/>`,
	},
	{
		slug: "alerting",
		name: "Alerting",
		category: PIPELINE,
		tags: ["alert", "alerting", "notification", "pager", "pagerduty", "incident", "on call", "bell", "slack alert"],
		body: `<path d="M12 3v2"/><path d="M6.5 16v-5.5a5.5 5.5 0 0 1 11 0V16l2 2h-15z"/><path d="M10.5 21h3"/>`,
	},
	{
		slug: "monitoring",
		name: "Monitoring",
		category: PIPELINE,
		tags: ["monitoring", "observability", "metrics", "datadog", "grafana", "prometheus", "health", "pulse", "uptime"],
		body: `<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/><path d="M6 10h3l1.5-3 3 6 1.5-3h3"/>`,
	},
	{
		slug: "secrets",
		name: "Secrets",
		category: PIPELINE,
		tags: [
			"secret",
			"secrets",
			"key",
			"api key",
			"credentials",
			"vault",
			"key vault",
			"secrets manager",
			"password",
			"token",
		],
		body: `<circle cx="7" cy="12" r="4"/><circle cx="7" cy="12" r=".5"/><path d="M11 12h10M18 12v4M15 12v3"/>`,
	},
	{
		slug: "data-lineage",
		name: "Data Lineage",
		category: PIPELINE,
		tags: [
			"lineage",
			"data lineage",
			"column lineage",
			"provenance",
			"upstream",
			"downstream",
			"impact analysis",
			"openlineage",
		],
		body: `<rect x="3" y="9" width="5" height="6" rx="1"/><rect x="16" y="4" width="5" height="5" rx="1"/><rect x="16" y="15" width="5" height="5" rx="1"/><path d="M8 12h2.5c2 0 2.5-5.5 5.5-5.5M8 12h2.5c2 0 2.5 5.5 5.5 5.5"/>`,
	},
	{
		slug: "fivetran-connector",
		name: "Fivetran (connector)",
		category: PIPELINE,
		tags: ["fivetran", "connector", "managed connector", "elt", "sync", "replication", "saas ingestion", "ingestion"],
		body: `<path d="M4.5 11a7.5 7.5 0 0 1 13.5-3.5M18.5 3.5V8H14"/><path d="M19.5 13a7.5 7.5 0 0 1-13.5 3.5M5.5 20.5V16H10"/><path d="M10.5 8.5v2.5M13.5 8.5v2.5M9 11h6v1.5a3 3 0 0 1-6 0zM12 15.5V17"/>`,
	},
	{
		slug: "delta-lake",
		name: "Delta Lake",
		category: PIPELINE,
		tags: [
			"delta lake",
			"delta",
			"delta table",
			"databricks",
			"lakehouse",
			"open table format",
			"time travel",
			"acid",
			"transaction log",
		],
		body: `<path d="M12 3 21 16H3z"/><path d="M3 20q2.25-2 4.5 0t4.5 0 4.5 0 4.5 0"/>`,
	},

	// ------------------------------------------------------------------------------------------ Medallion layers
	{
		slug: "bronze-layer",
		name: "Bronze Layer",
		category: MEDALLION,
		tags: ["medallion", "bronze", "raw", "landing", "ingest", "layer", "lakehouse"],
		body: medal("#CD7F32", "#8A5A2B", 1),
	},
	{
		slug: "silver-layer",
		name: "Silver Layer",
		category: MEDALLION,
		tags: ["medallion", "silver", "cleaned", "conformed", "staging", "layer", "lakehouse"],
		body: medal("#C3CAD1", "#6E7781", 2),
	},
	{
		slug: "gold-layer",
		name: "Gold Layer",
		category: MEDALLION,
		tags: ["medallion", "gold", "curated", "marts", "business", "layer", "lakehouse"],
		body: medal("#F2C230", "#A67C00", 3),
	},
];

/** Attributes of every icon's root element: a 24 x 24 line-art grid drawn in `currentColor`. */
export const SVG_ROOT =
	'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';
