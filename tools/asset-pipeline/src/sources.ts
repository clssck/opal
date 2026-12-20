/**
 * Every upstream input of the pipeline, pinned.
 *
 * Archives are downloaded once into `.cache/asset-sources/` (gitignored) and verified against the sha256
 * recorded here, so a build is reproducible and an upstream swap-out is detected instead of silently shipped.
 * To update a source: change the URL, run the build, copy the sha256 it reports into this file.
 *
 * Iconify/npm inputs are pinned by exact versions in package.json (and bun.lock); their data files are
 * additionally hash-checked here.
 */

export interface ArchiveSource {
	/** File name inside `.cache/asset-sources/`. */
	file: string;
	url: string;
	sha256: string;
}

export interface LocalDataSource {
	/** Package-relative data file under node_modules. */
	path: string;
	sha256: string;
}

export interface PackMeta {
	id: string;
	name: string;
	/** SPDX id when one exists, otherwise a short description of the published terms. */
	license: string;
	licenseUrl: string;
	sourceUrl: string;
	attribution?: string;
}

export const ARCHIVES = {
	aws: {
		file: "aws-architecture-icons-2026-07-31.zip",
		url: "https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip",
		sha256: "d2d166c453526471749d520e0db022c459abef759d2946cf2dd1d1c992dc6526",
	},
	azure: {
		file: "azure-public-service-icons-v25.zip",
		url: "https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip",
		sha256: "f293d99252b3638557dd08ccbff9f2529083473d39b373fb2af29a7200351339",
	},
	gcpCore: {
		file: "gcp-core-products-icons.zip",
		url: "https://services.google.com/fh/files/misc/core-products-icons.zip",
		sha256: "6531a10f58bc599c24d9a455d81dd757c1a03c3c43da9cddf639b859c1c1eece",
	},
	gcpCategory: {
		file: "gcp-category-icons.zip",
		url: "https://services.google.com/fh/files/misc/category-icons.zip",
		sha256: "e5bc3abd3527dc2500e9bff7f15870783e2c764129c49b7cd4c1b4e105345002",
	},
	/** Whole kubernetes/community repo at a pinned commit; only `icons/svg/` is read from it. */
	kubernetes: {
		file: "kubernetes-community-a620d469.zip",
		url: "https://codeload.github.com/kubernetes/community/zip/a620d469b204a55912856084eae1f92a299b4852",
		sha256: "72acad7d3c0860f6bd0024b1537a50b5907b2152d51d94fd2d8381e668077f9c",
	},
} satisfies Record<string, ArchiveSource>;

export const K8S_COMMIT = "a620d469b204a55912856084eae1f92a299b4852";

export const LOCAL_DATA = {
	logos: {
		path: "@iconify-json/logos/icons.json",
		sha256: "f156f038114fe631ace10ec94f512dbd73436c24a18a7291ebdd9f0cfafc525c",
	},
	simpleIcons: {
		path: "@iconify-json/simple-icons/icons.json",
		sha256: "fa72c7e8a048358e9fbce6776b28ea34b9fe881c20e0ea0cfe671b7b9348f891",
	},
	/** Brand titles and aliases; the iconify set only carries slugs. */
	simpleIconsData: {
		path: "simple-icons/data/simple-icons.json",
		sha256: "08af143da2bfad7dd666211c66b8771e911f6162dc92e055f1a7fee15dcdd5ed",
	},
	lucide: {
		path: "@iconify-json/lucide/icons.json",
		sha256: "10bbef59c523e1d0c1f4fd7b1ceada26159b2ee2e5e59e011c3f10455efff0ff",
	},
	/** Search keywords per Lucide icon; the iconify set carries none. */
	lucideTags: {
		path: "lucide-static/tags.json",
		sha256: "913360311c78aceafbda4e19d763291ed2c2b10df749ca86d0ad27a47666e04c",
	},
} satisfies Record<string, LocalDataSource>;

/**
 * Pack metadata, in the priority order used for search tie-breaking and in index.json:
 * official cloud sets first, then brand logos, then generic UI icons.
 */
export const PACKS: PackMeta[] = [
	{
		id: "data",
		name: "Data Pipeline",
		license: "MIT",
		licenseUrl: "https://github.com/clssck/mewdraw/blob/main/tools/asset-pipeline/src/data-pack/LICENSE",
		sourceUrl: "https://github.com/clssck/mewdraw/blob/main/tools/asset-pipeline/src/data-pack/icons.ts",
		attribution:
			"Original Mewdraw artwork for data pipelines (Snowflake object types, pipeline concepts, medallion layers), © Mewdraw contributors, MIT License. Snowflake is a trademark of Snowflake Inc.; the icons are not affiliated with or endorsed by any vendor.",
	},
	{
		id: "vendors",
		name: "Data Platform Marks",
		license:
			"Per icon: Apache-2.0 for open-source tools; vendor brand terms for Snowflake, Power BI and Microsoft Purview (see the icon source)",
		licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0",
		sourceUrl: "https://github.com/clssck/mewdraw/blob/main/tools/asset-pipeline/src/vendors/icons.ts",
		attribution:
			"Official marks of data-platform products, copied from each project’s or vendor’s own release at a pinned commit or archive (a crop is stated on the icon); licence, source and attribution are recorded per icon. All marks are trademarks of their owners and appear only to identify the product; they imply no affiliation or endorsement.",
	},
	{
		id: "aws",
		name: "AWS Architecture Icons",
		license: "AWS Architecture Icons terms: use in architecture diagrams permitted",
		licenseUrl: "https://aws.amazon.com/architecture/icons/",
		sourceUrl: "https://aws.amazon.com/architecture/icons/",
		attribution:
			"AWS Architecture Icons, © Amazon Web Services, Inc. or its affiliates. AWS and the AWS logo are trademarks of Amazon.com, Inc. or its affiliates. AWS permits customers and partners to use the icons to create architecture diagrams.",
	},
	{
		id: "azure",
		name: "Azure Architecture Icons",
		license: "Microsoft terms: use in architectural diagrams, training materials or documentation",
		licenseUrl: "https://learn.microsoft.com/azure/architecture/icons/",
		sourceUrl: "https://learn.microsoft.com/azure/architecture/icons/",
		attribution:
			"Azure architecture icons, © Microsoft Corporation. Microsoft permits their use in architectural diagrams, training materials or documentation; all other rights reserved. Do not crop, flip, rotate or distort them.",
	},
	{
		id: "gcp",
		name: "Google Cloud Icons",
		license: "Google Cloud icon library terms: official icons for architecture diagrams",
		licenseUrl: "https://cloud.google.com/icons",
		sourceUrl: "https://cloud.google.com/icons",
		attribution:
			"Google Cloud product icons, © Google LLC. Google Cloud and the Google Cloud logo are trademarks of Google LLC.",
	},
	{
		id: "k8s",
		name: "Kubernetes Community Icons",
		license: "Apache-2.0",
		licenseUrl: `https://github.com/kubernetes/community/blob/${K8S_COMMIT}/LICENSE`,
		sourceUrl: `https://github.com/kubernetes/community/tree/${K8S_COMMIT}/icons`,
		attribution:
			"Kubernetes community icons, © The Kubernetes Authors, licensed under Apache-2.0. Kubernetes is a trademark of The Linux Foundation.",
	},
	{
		id: "logos",
		name: "SVG Logos",
		license: "CC0-1.0",
		licenseUrl: "https://raw.githubusercontent.com/gilbarbara/logos/master/LICENSE.txt",
		sourceUrl: "https://github.com/gilbarbara/logos",
		attribution:
			"SVG Logos by Gil Barbara (CC0-1.0, via @iconify-json/logos). Logos remain trademarks of their respective owners and appear only to identify the product in a diagram; they imply no affiliation or endorsement. Do not recolour or distort them.",
	},
	{
		id: "simple-icons",
		name: "Simple Icons",
		license: "CC0-1.0",
		licenseUrl: "https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md",
		sourceUrl: "https://github.com/simple-icons/simple-icons",
		attribution:
			"Simple Icons by the Simple Icons Collaborators (CC0-1.0, via @iconify-json/simple-icons). CC0 covers the files, not the brands: marks remain trademarks of their respective owners and appear only to identify the product; they imply no affiliation or endorsement. Icons that Simple Icons has removed are not included.",
	},
	{
		id: "lucide",
		name: "Lucide",
		license: "ISC",
		licenseUrl: "https://github.com/lucide-icons/lucide/blob/main/LICENSE",
		sourceUrl: "https://github.com/lucide-icons/lucide",
		attribution: "Lucide icons, © Lucide Contributors, licensed under the ISC License (via @iconify-json/lucide).",
	},
];
