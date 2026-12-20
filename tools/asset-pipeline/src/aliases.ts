/**
 * Search aliases for data engineering vocabulary.
 *
 * Why: people type what they call the thing ("adf", "azure data factory", "blob", "adls", "power bi", "dbt model"),
 * while official icons carry long or differently spelled product names ("Data Factories", "Powerbi"). Aliases are
 * extra tag words written into `search.json` at build time. Server and browser both rank over that one file, so
 * they resolve every alias identically and no query-time expansion exists to drift apart.
 *
 * Each rule names icon keys (`<pack>:<slug>`); `applyAliases` fails on a key that does not exist, so a pack
 * update that renames or drops an icon is caught by the build instead of silently losing its aliases.
 * Aliases only add search words; they never change artwork or display names.
 */
import type { SearchRow } from "@opal/canvas-assets";
import { STOP_WORDS, words } from "./text";

export interface AliasRule {
	keys: string[];
	/** Phrases a user may type for these icons; every word becomes a tag token. */
	aliases: string[];
}

export const ALIAS_RULES: AliasRule[] = [
	// Azure data platform
	{
		keys: ["azure:data-factories"],
		aliases: ["azure data factory", "data factory", "adf", "data pipeline", "copy activity", "orchestration"],
	},
	{
		keys: ["azure:storage-accounts"],
		aliases: ["blob storage", "azure blob", "azure storage", "adls", "adls gen2", "data lake", "storage container"],
	},
	{
		keys: ["azure:data-lake-storage-gen1", "azure:data-lake-store-gen1"],
		aliases: ["adls", "azure data lake storage", "data lake", "blob"],
	},
	{
		keys: ["azure:event-hubs", "azure:event-hub-clusters"],
		aliases: ["event hub", "eventhub", "azure event hubs", "kafka", "streaming", "queue"],
	},
	{ keys: ["azure:azure-synapse-analytics"], aliases: ["synapse", "data warehouse", "dedicated sql pool"] },
	{ keys: ["vendors:power-bi"], aliases: ["power bi", "powerbi", "pbi", "dashboard", "bi", "report"] },
	// AWS data platform
	{
		keys: ["aws:amazon-simple-storage-service"],
		aliases: ["amazon s3", "s3 bucket", "object storage", "data lake", "landing zone", "blob"],
	},
	{
		keys: ["aws:amazon-kinesis", "aws:amazon-kinesis-data-streams", "aws:amazon-data-firehose"],
		aliases: ["kinesis", "streaming", "event stream", "queue"],
	},
	{ keys: ["aws:aws-glue"], aliases: ["glue", "glue job", "glue crawler", "etl", "data catalog"] },
	{
		keys: ["aws:amazon-managed-workflows-for-apache-airflow"],
		aliases: ["mwaa", "airflow", "airflow dag", "dag", "orchestration"],
	},
	{ keys: ["aws:amazon-redshift"], aliases: ["redshift", "data warehouse", "warehouse"] },
	// Brands people already know from pipelines
	{
		keys: ["logos:dbt-icon"],
		aliases: ["dbt model", "dbt project", "dbt core", "dbt cloud", "model", "transform", "transformation"],
	},
	{ keys: ["logos:airflow-icon"], aliases: ["airflow dag", "apache airflow", "dag", "orchestration", "scheduler"] },
	{ keys: ["logos:airbyte-icon"], aliases: ["elt", "connector", "ingestion", "replication"] },
	{ keys: ["simple-icons:matillion"], aliases: ["elt", "etl", "ingestion", "transformation"] },
	{
		keys: ["logos:kafka-icon"],
		aliases: ["topic", "queue", "streaming", "event stream", "confluent", "redpanda", "msk"],
	},
	{ keys: ["vendors:snowflake"], aliases: ["data warehouse", "warehouse", "data cloud", "snowflake account"] },
	{ keys: ["logos:databricks-icon"], aliases: ["lakehouse", "spark", "delta lake", "unity catalog"] },
	{
		keys: ["logos:tableau-icon", "logos:looker-icon", "logos:streamlit"],
		aliases: ["bi", "dashboard", "report", "analytics"],
	},
	{ keys: ["simple-icons:apachespark"], aliases: ["pyspark", "batch", "processing"] },
	{ keys: ["gcp:bigquery"], aliases: ["bq", "data warehouse", "warehouse"] },
	{ keys: ["logos:redis", "simple-icons:redis"], aliases: ["cache", "in memory cache", "key value"] },
	// A brand named like a common word: tags say which brand it is, so "Task" in a to-do list is not taken for it
	{ keys: ["simple-icons:task"], aliases: ["taskfile", "task runner", "build tool"] },
	// Generic to-do icons, so a "Task" box in a to-do list gets a checklist rather than a brand
	{ keys: ["lucide:list-todo", "lucide:list-checks"], aliases: ["task", "todo", "to do", "checklist", "task list"] },

	// Generic icons of the data pack stand in for vendors that have no free logo
	{
		keys: ["data:fivetran-connector"],
		aliases: ["fivetran", "managed connector", "saas connector", "elt", "ingestion", "replication"],
	},
	{
		keys: ["data:elt-connector"],
		aliases: ["stitch", "airbyte connector", "ingestion connector", "managed connector", "saas connector"],
	},
	{
		keys: ["data:orchestrator-dag"],
		aliases: ["dagster", "prefect", "airflow dag", "apache airflow", "workflow", "job graph"],
	},
	{ keys: ["data:scheduler"], aliases: ["cron job", "schedule", "airflow schedule", "trigger"] },
	{ keys: ["data:transform"], aliases: ["dbt model", "dbt", "sql model", "model", "matillion", "dataform", "sqlmesh"] },
	{
		keys: ["data:data-quality-check"],
		aliases: [
			"great expectations",
			"monte carlo",
			"soda",
			"dbt test",
			"data test",
			"data observability",
			"expectation suite",
		],
	},
	{
		keys: ["data:reverse-etl"],
		aliases: ["census", "hightouch", "data activation", "sync to crm", "operational analytics"],
	},
	{
		keys: ["data:bi-dashboard"],
		aliases: [
			"sigma computing",
			"sigma",
			"power bi",
			"tableau",
			"looker",
			"looker studio",
			"streamlit",
			"metabase",
			"superset",
			"report",
		],
	},
	{
		keys: ["data:object-storage"],
		aliases: ["s3", "amazon s3", "blob", "azure blob", "adls", "gcs", "cloud storage", "s3 bucket"],
	},
	{
		keys: ["data:queue-topic"],
		aliases: ["event hub", "event hubs", "kinesis", "kafka topic", "pub sub", "sqs", "service bus"],
	},
	{ keys: ["data:source-system"], aliases: ["oltp", "operational database", "erp", "crm", "sap", "salesforce"] },
	{ keys: ["data:file", "data:csv-file", "data:parquet-file"], aliases: ["flat file", "extract", "export"] },
	{
		keys: ["data:internal-stage", "data:external-stage"],
		aliases: ["snowflake stage", "copy into", "put get", "landing area"],
	},
	{ keys: ["data:snowpipe"], aliases: ["snowpipe streaming", "auto ingest", "pipe", "copy into", "continuous load"] },
	{
		keys: ["data:warehouse"],
		aliases: ["snowflake warehouse", "virtual warehouse", "compute cluster", "wh", "xs warehouse"],
	},
	{ keys: ["data:dynamic-table"], aliases: ["dt", "incremental model", "declarative pipeline"] },
	{ keys: ["data:task"], aliases: ["snowflake task", "scheduled task", "task graph"] },
	{ keys: ["data:stream"], aliases: ["snowflake stream", "change tracking", "append only stream"] },
];

/**
 * Appends each rule's alias words (stop words dropped) to the tags of its icons. Words the row already carries
 * (name, key, tags) are skipped so the file does not grow with repetition. Throws on an unknown icon key.
 */
export function applyAliases(rows: readonly SearchRow[], rules: readonly AliasRule[] = ALIAS_RULES): SearchRow[] {
	const extra = new Map<string, string[]>();
	for (const rule of rules) {
		for (const key of rule.keys) {
			const list = extra.get(key) ?? [];
			list.push(...rule.aliases.flatMap(words).filter((word) => !STOP_WORDS.has(word)));
			extra.set(key, list);
		}
	}
	const known = new Set(rows.map((row) => row[0]));
	const missing = [...extra.keys()].filter((key) => !known.has(key));
	if (missing.length > 0) throw new Error(`Alias rules name unknown icons: ${missing.join(", ")}`);

	return rows.map((row): SearchRow => {
		const added = extra.get(row[0]);
		if (!added) return row;
		const [key, name, tags, packId, chunkId] = row;
		const seen = new Set([...words(name), ...words(key.slice(key.indexOf(":") + 1)), ...words(packId), ...words(tags)]);
		const merged = tags === "" ? [] : [tags];
		for (const word of added) {
			if (seen.has(word)) continue;
			seen.add(word);
			merged.push(word);
		}
		return [key, name, merged.join(" "), packId, chunkId];
	});
}
