/**
 * One icon per product. Several upstream packs draw the same product (a full logo, a symbol, a mono glyph, a cloud
 * architecture icon); the library ships only the version that reads best on a labelled node and drops the rest, so
 * a search for "snowflake" finds Snowflake once. Each entry maps a dropped key to the icon that stands for the product.
 *
 * The build fails when a dropped key no longer exists upstream or its winner is not built, so an upstream update that
 * renames an icon cannot silently bring a duplicate back or leave a product without an icon.
 */
export const DROPPED_ICONS: Record<string, string> = {
	"logos:snowflake": "vendors:snowflake",
	"logos:snowflake-icon": "vendors:snowflake",
	"simple-icons:snowflake": "vendors:snowflake",
	"logos:dbt": "logos:dbt-icon",
	"logos:airflow": "logos:airflow-icon",
	"simple-icons:apacheairflow": "logos:airflow-icon",
	"logos:databricks": "logos:databricks-icon",
	"simple-icons:databricks": "logos:databricks-icon",
	"azure:azure-databricks": "logos:databricks-icon",
	"logos:kafka": "logos:kafka-icon",
	"simple-icons:apachekafka": "logos:kafka-icon",
	"logos:airbyte": "logos:airbyte-icon",
	"simple-icons:airbyte": "logos:airbyte-icon",
	"logos:aws-s3": "aws:amazon-simple-storage-service",
	"simple-icons:googlebigquery": "gcp:bigquery",
	"logos:aws-redshift": "aws:amazon-redshift",
	"simple-icons:postgresql": "logos:postgresql",
	"logos:tableau": "logos:tableau-icon",
	"logos:microsoft-power-bi": "vendors:power-bi",
	"azure:power-bi-embedded": "vendors:power-bi",
	"logos:looker": "logos:looker-icon",
	"simple-icons:looker": "logos:looker-icon",
	"gcp:looker": "logos:looker-icon",
	"simple-icons:streamlit": "logos:streamlit",
	"logos:apache-spark": "simple-icons:apachespark",
	"simple-icons:apacheparquet": "vendors:parquet",
	"simple-icons:prefect": "vendors:prefect",
};

/** Display names of winners whose upstream name carries an "Icon" suffix or lacks the brand word people type. */
export const CONCEPT_NAMES: Record<string, string> = {
	"logos:dbt-icon": "dbt",
	"logos:airflow-icon": "Apache Airflow",
	"logos:databricks-icon": "Databricks",
	"logos:kafka-icon": "Apache Kafka",
	"logos:airbyte-icon": "Airbyte",
	"logos:tableau-icon": "Tableau",
	"logos:looker-icon": "Looker",
	"logos:postgresql": "PostgreSQL",
};
