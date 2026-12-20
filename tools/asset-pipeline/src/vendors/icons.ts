/**
 * Official artwork of data-platform products, vendored unmodified from the projects' and vendors' own releases at pinned
 * commits or archives. Every file is hash-checked on build; every icon carries its own terms (`source`), because each
 * project or vendor publishes under its own licence and brand policy. Marks are never recoloured, so a vendor's
 * full-colour mark is used wherever one reads on both light and dark canvases; vendor-supplied light/dark variants are
 * not swapped per theme.
 * Products whose brand terms do not allow redistribution (Fivetran) and projects whose logo policy forbids altering or
 * cropping the mark (Delta Lake) are covered by original icons of the `data` pack. Cropping a logo is only done where the
 * project's terms allow derivatives, and the attribution says so: the Apache Iceberg emblem is cut from the full logo (the
 * wordmark is dropped so the symbol stays legible on a node), and the Prefect logomark is its favicon without the dark app
 * tile.
 */
import type { IconSource } from "@opal/canvas-assets";

export interface VendorIcon {
	slug: string;
	name: string;
	tags: string[];
	/** Path below `src/`. */
	file: string;
	sha256: string;
	source: IconSource;
}

const trademark =
	"The mark is a trademark of its owner; use here only identifies the product and implies no affiliation or endorsement.";
const identification = "Used here only to identify the product; it implies no affiliation or endorsement.";

function apache(repo: string, commit: string, path: string, licensePath: string, holder: string): IconSource {
	return {
		license: "Apache-2.0",
		licenseUrl: `https://github.com/${repo}/blob/${commit}/${licensePath}`,
		sourceUrl: `https://github.com/${repo}/blob/${commit}/${path}`,
		attribution: `${holder}, from the ${repo} repository, licensed under Apache-2.0. ${trademark}`,
	};
}

export const VENDOR_ICONS: VendorIcon[] = [
	{
		slug: "dagster",
		name: "Dagster",
		tags: ["orchestration", "orchestrator", "workflow", "assets", "data orchestrator", "pipeline"],
		file: "vendors/dagster.svg",
		sha256: "05589d3f734525ec17680e75c5edc766ed4cd6bbef2975a230d2d65592ec83bb",
		source: apache(
			"dagster-io/dagster",
			"939bd1ea940e326044090aa4f25b79962c9c3fd4",
			"docs/static/images/dagster-primary-mark.svg",
			"LICENSE",
			"Dagster mark, © Dagster Labs",
		),
	},
	{
		slug: "parquet",
		name: "Apache Parquet",
		tags: ["parquet", "columnar", "file format", "data lake", "file"],
		file: "vendors/parquet.svg",
		sha256: "eb226a99f788cdc117d173a9d9bb0aa214352af0c01ea4ed29506481996ab1b0",
		source: apache(
			"apache/parquet-format",
			"f78561ef92fbb727e03724a7fac5dec4bc5d9849",
			"logo/parquet-logos_1.svg",
			"LICENSE",
			"Apache Parquet logo, © The Apache Software Foundation",
		),
	},
	{
		slug: "iceberg",
		name: "Apache Iceberg",
		tags: ["iceberg", "table format", "open table format", "lakehouse", "data lake"],
		file: "vendors/iceberg.svg",
		sha256: "20b9a2be72c45c9bf6302b4728a0287a7c0483ab4b4d0a3d5613d73e1ccfc39c",
		source: apache(
			"apache/iceberg",
			"44b107ba52cf64e14cfd1f24926a20c51e61de5d",
			"site/docs/assets/images/Iceberg-logo.svg",
			"LICENSE",
			"Apache Iceberg emblem, cropped from Iceberg-logo.svg (wordmark removed), © The Apache Software Foundation",
		),
	},
	{
		slug: "great-expectations",
		name: "Great Expectations",
		tags: ["gx", "data quality", "expectations", "validation", "data testing", "observability"],
		file: "vendors/great-expectations.svg",
		sha256: "88cb594d069b13befba32adb492f8f473d252265aaf63ed13d6bf1432f78eb66",
		source: apache(
			"fivetran/great_expectations",
			"e08d1a800c8b759c84b820e420f5699392c53a98",
			"docs/docusaurus/static/img/gx-mark.svg",
			"LICENSE",
			"Great Expectations (GX) mark, © the Great Expectations authors",
		),
	},
	{
		slug: "prefect",
		name: "Prefect",
		tags: ["orchestration", "orchestrator", "workflow", "flows", "dag", "scheduler", "pipeline"],
		file: "vendors/prefect.svg",
		sha256: "d07a7f3b064adf0a682cb4ea44f487a0e51b30bf81bf5eeab45cc699067a67b4",
		source: apache(
			"PrefectHQ/prefect",
			"b055980caf24955eebcb51fe6c9088522f48208a",
			"docs/logos/favicon.svg",
			"LICENSE",
			"Prefect logomark, cropped from favicon.svg (app tile removed, mark in the #06000E of docs/logos/logo-wordmark-dark.svg), © Prefect Technologies, Inc.",
		),
	},
	{
		slug: "snowflake",
		name: "Snowflake",
		tags: ["data warehouse", "warehouse", "data cloud", "snowflake account", "cloud data platform"],
		file: "vendors/snowflake.svg",
		sha256: "08eb48481059083e81844567b33e7c3266659d1bc06fa8df76c649b155a7dff3",
		source: {
			license: "Snowflake brand guidelines: official logo package, used unmodified to identify the product",
			licenseUrl: "https://www.snowflake.com/brand-guidelines/",
			sourceUrl: "https://www.snowflake.com/wp-content/uploads/2021/04/Snowflake-Logo-Package.zip",
			attribution: `Snowflake® bug in Snowflake Blue with the ® registration mark, unmodified, from "Snowflake Logo/Digital/SVG/snowflake-bug-color-rgb.svg" in Snowflake-Logo-Package.zip (archive sha256 95bd008419d3b82a87f7474c82c85b60ea92e1a17387888b7d0266f30bdc03c4). The Snowflake brand guidelines require the bug to be used with the registration mark and recommend the Snowflake Blue logo on white backgrounds; the white variant (snowflake-bug-reverse-rgb.svg) is not used because Mewdraw never recolours or swaps a logo per theme, and the Snowflake Blue mark reads on light and dark canvases alike. Snowflake and the Snowflake logo are trademarks of Snowflake Inc. ${identification}`,
		},
	},
	{
		slug: "power-bi",
		name: "Power BI",
		tags: ["powerbi", "pbi", "dashboard", "bi", "report", "business intelligence", "analytics", "microsoft"],
		file: "vendors/power-bi.svg",
		sha256: "264abad01f50acaffb697b3ede22215b7d87f387c1af92f0a0b14117d2c2e4f1",
		source: {
			license: "Microsoft terms: use in architectural diagrams, training materials or documentation",
			licenseUrl: "https://learn.microsoft.com/en-us/fabric/fundamentals/icons",
			sourceUrl:
				"https://github.com/microsoft/fabric-samples/raw/564ec4139742b838468fcf8aa44dac4afe02ce92/docs-samples/Icons.zip",
			attribution: `Power BI product icon, unmodified, from "v6.1.0/package/dist/svg/power_bi_48_color.svg" in Microsoft's official Microsoft Fabric icon collection (Icons.zip at microsoft/fabric-samples commit 564ec4139742b838468fcf8aa44dac4afe02ce92, archive sha256 fc22e71b0545ed15e22c53f16bf4fb06ffe72daabd3c90a947a6e481c9675e6b). The Microsoft Power Platform icon download (Power-Platform-icons-scalable.zip, sha256 d5abafebbce553690caf7b42dd14b8335bf2c0dfc09f46bd9ac8041187da2c3a) lists Power BI on its page but ships no Power BI file, so the icon comes from the Fabric collection, which carries the same terms. Terms (https://learn.microsoft.com/en-us/fabric/fundamentals/icons and https://learn.microsoft.com/en-us/power-platform/guidance/icons): "Microsoft permits the use of these icons in architectural diagrams, training materials, or documentation. You may copy, distribute, and display the icons only for the permitted use unless granted explicit permission by Microsoft. Microsoft reserves all other rights." The icon is not cropped, flipped, rotated or distorted. Microsoft and Power BI are trademarks of the Microsoft group of companies. ${identification}`,
		},
	},
	{
		slug: "purview",
		name: "Microsoft Purview",
		tags: [
			"purview",
			"data governance",
			"governance",
			"data catalog",
			"catalog",
			"data map",
			"compliance",
			"lineage",
			"microsoft",
			"azure",
		],
		file: "vendors/purview.svg",
		sha256: "770db45103ee13f59e6dbd9152188c090ea6e91639c87efa1cd0c2d8e40d53da",
		source: {
			license: "Microsoft terms: use in architectural diagrams, training materials or documentation",
			licenseUrl: "https://learn.microsoft.com/en-us/fabric/fundamentals/icons",
			sourceUrl:
				"https://github.com/microsoft/fabric-samples/raw/564ec4139742b838468fcf8aa44dac4afe02ce92/docs-samples/Icons.zip",
			attribution: `Microsoft Purview product icon, unmodified, from "v6.1.0/package/dist/svg/purview_48_color.svg" in Microsoft's official Microsoft Fabric icon collection (Icons.zip at microsoft/fabric-samples commit 564ec4139742b838468fcf8aa44dac4afe02ce92, archive sha256 fc22e71b0545ed15e22c53f16bf4fb06ffe72daabd3c90a947a6e481c9675e6b). The Azure architecture icon set (Azure_Public_Service_Icons_V25.zip) has no Purview file, so the icon comes from the Fabric collection, which carries the same terms. Terms (https://learn.microsoft.com/en-us/fabric/fundamentals/icons): "Microsoft permits the use of these icons in architectural diagrams, training materials, or documentation. You can copy, distribute, and display the icons only for the permitted use unless granted explicit permission by Microsoft. Microsoft reserves all other rights." The icon is not cropped, flipped, rotated or distorted. Microsoft and Microsoft Purview are trademarks of the Microsoft group of companies. ${identification}`,
		},
	},
];
