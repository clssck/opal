import { ARCHIVES, K8S_COMMIT } from "../sources";
import { loadArchive, readZipText } from "../fetch";
import {
	AWS_CURATED,
	AZURE_CURATED,
	CATEGORY_SYNONYMS,
	GCP_CATEGORY_NAMES,
	GCP_CATEGORY_PRODUCTS,
	GCP_CORE_CURATED,
	K8S_NAMES,
} from "../curated";
import { acronymTags, camelWords, dedupeBySlug, lookup, slugify, titleFromSlug, words } from "../text";
import type { RawIcon } from "../types";

const isUsableSvg = (path: string): boolean =>
	path.endsWith(".svg") && !path.startsWith("__MACOSX") && !path.includes("/._");

function synonymTags(category: string): string[] {
	return [...words(category), ...(lookup(CATEGORY_SYNONYMS, category.toLowerCase()) ?? [])];
}

/** Collapses immediate repeats so "AWS Lambda" + "Lambda Function" reads "AWS Lambda Function". */
function joinWithoutRepeats(parts: string[]): string {
	const out: string[] = [];
	for (const word of parts.join(" ").split(/\s+/)) {
		if (out.length === 0 || (out[out.length - 1] as string).toLowerCase() !== word.toLowerCase()) out.push(word);
	}
	return out.join(" ");
}

// ---------------------------------------------------------------------------
// AWS
// ---------------------------------------------------------------------------

/** Only the 64px service icons and the 48px resource icons are used: one size per icon, no Dark/Light twins. */
const AWS_SERVICE_PATH = /^Architecture-Service-Icons_[^/]+\/Arch_([^/]+)\/64\/Arch_(.+)_64\.svg$/;
const AWS_RESOURCE_PATH = /^Resource-Icons_[^/]+\/Res_([^/]+)\/Res_(.+)_48\.svg$/;

const AWS_CATEGORY_NAMES: Record<string, string> = {
	"Networking-Content-Delivery": "Networking & Content Delivery",
	"Security-Identity": "Security, Identity & Compliance",
	"Front-End-Web-Mobile": "Front-End Web & Mobile",
	"Management-Tools": "Management & Governance",
	"Management-Governance": "Management & Governance",
	"Migration-Modernization": "Migration & Modernization",
	"Internet-of-Things": "Internet of Things",
	IoT: "Internet of Things",
};

export async function loadAws(): Promise<RawIcon[]> {
	const files = readZipText(
		await loadArchive(ARCHIVES.aws),
		(p) => isUsableSvg(p) && (AWS_SERVICE_PATH.test(p) || AWS_RESOURCE_PATH.test(p)),
	);
	const icons: RawIcon[] = [];

	for (const [path, svg] of files) {
		const service = AWS_SERVICE_PATH.exec(path);
		const resource = service ? null : AWS_RESOURCE_PATH.exec(path);
		const match = service ?? resource;
		if (!match) continue;

		const folder = match[1] as string;
		const stem = match[2] as string;
		const categoryName = lookup(AWS_CATEGORY_NAMES, folder) ?? folder.replace(/-/g, " ");
		const spaced = (text: string): string => text.replace(/[-_]/g, " ");

		if (service) {
			const officialName = spaced(stem);
			const slug = slugify(officialName);
			const curated = lookup(AWS_CURATED, slug);
			const name = curated?.name ?? officialName;
			icons.push({
				slug,
				name,
				tags: [...synonymTags(categoryName), ...acronymTags(officialName), ...(curated?.tags ?? [])],
				category: categoryName,
				svg,
			});
		} else {
			const name = joinWithoutRepeats(stem.split("_").map((part) => part.replace(/-/g, " ")));
			icons.push({
				slug: `res-${slugify(name)}`,
				name,
				tags: ["resource", ...synonymTags(categoryName)],
				category: `${categoryName} (Resources)`,
				svg,
			});
		}
	}
	return dedupeBySlug(icons).icons;
}

// ---------------------------------------------------------------------------
// Azure
// ---------------------------------------------------------------------------

/** Some filenames have a stray space before "-icon-service-"; the numeric prefix is only an upstream id. */
const AZURE_PATH = /^Azure_Public_Service_Icons\/Icons\/([^/]+)\/\d+\s*-icon-service-(.+)\.svg$/;
/** The same icon is filed under several folders; these folders are the least specific, so they lose ties. */
const AZURE_GENERIC_FOLDERS = ["new icons", "other", "general", "menu"];

export async function loadAzure(): Promise<RawIcon[]> {
	const files = readZipText(await loadArchive(ARCHIVES.azure), (p) => isUsableSvg(p) && AZURE_PATH.test(p));
	const entries = files.flatMap(([path, svg]) => {
		const match = AZURE_PATH.exec(path);
		if (!match) return [];
		const folder = match[1] as string;
		return [
			{ folder, name: (match[2] as string).replace(/-/g, " "), svg, generic: AZURE_GENERIC_FOLDERS.includes(folder) },
		];
	});
	// Stable sort: specific folders first so they become the primary category when an icon is filed in several.
	entries.sort((a, b) => Number(a.generic) - Number(b.generic));

	const icons: RawIcon[] = entries.map(({ folder, name, svg }) => {
		const slug = slugify(name);
		const category = titleFromSlug(folder);
		const curated = lookup(AZURE_CURATED, slug);
		return {
			slug,
			name: curated?.name ?? name,
			tags: [...synonymTags(category), ...acronymTags(name), ...(curated?.tags ?? [])],
			category,
			svg,
		};
	});
	return dedupeBySlug(icons).icons;
}

// ---------------------------------------------------------------------------
// Google Cloud
// ---------------------------------------------------------------------------

const GCP_CORE_PATH = /^Unique Icons\/([^/]+)\/SVG\/[^/]+\.svg$/;
const GCP_CATEGORY_PATH = /^Category Icons\/([^/]+)\/SVG\/[^/]+\.svg$/;

export async function loadGcp(): Promise<RawIcon[]> {
	const icons: RawIcon[] = [];

	for (const [path, svg] of readZipText(
		await loadArchive(ARCHIVES.gcpCore),
		(p) => isUsableSvg(p) && GCP_CORE_PATH.test(p),
	)) {
		const product = (GCP_CORE_PATH.exec(path) as RegExpExecArray)[1] as string;
		const curated = lookup(GCP_CORE_CURATED, product);
		const name = curated?.name ?? product;
		icons.push({
			slug: slugify(name),
			name,
			tags: ["google cloud", ...(curated?.tags ?? [])],
			category: "Core products",
			svg,
		});
	}

	for (const [path, svg] of readZipText(
		await loadArchive(ARCHIVES.gcpCategory),
		(p) => isUsableSvg(p) && GCP_CATEGORY_PATH.test(p),
	)) {
		const folder = (GCP_CATEGORY_PATH.exec(path) as RegExpExecArray)[1] as string;
		const name = lookup(GCP_CATEGORY_NAMES, folder) ?? folder;
		icons.push({
			slug: `category-${slugify(name)}`,
			name,
			tags: ["google cloud", "category", ...(lookup(GCP_CATEGORY_PRODUCTS, folder) ?? [])],
			category: "Product categories",
			svg,
		});
	}
	return dedupeBySlug(icons).icons;
}

// ---------------------------------------------------------------------------
// Kubernetes
// ---------------------------------------------------------------------------

/** Labeled variants only: the abbreviation baked into the artwork (svc, pvc, hpa...) disambiguates similar shapes. */
const K8S_PATH = new RegExp(`^community-${K8S_COMMIT}/icons/svg/([^/]+)/labeled/([^/]+)\\.svg$`);

export async function loadKubernetes(): Promise<RawIcon[]> {
	const icons: RawIcon[] = [];
	for (const [path, svg] of readZipText(await loadArchive(ARCHIVES.kubernetes), (p) => K8S_PATH.test(p))) {
		const match = K8S_PATH.exec(path) as RegExpExecArray;
		const group = match[1] as string;
		const stem = match[2] as string;
		const known = lookup(K8S_NAMES, stem);
		if (!known) console.warn(`kubernetes: no curated name for icon "${stem}", deriving one from the file name`);
		const name = known?.name ?? titleFromSlug(stem);
		icons.push({
			slug: slugify(name),
			name,
			tags: ["kubernetes", "k8s", stem, ...(known ? words(known.kind) : []), ...camelWords(name)],
			category: titleFromSlug(group.replace(/_/g, "-")),
			svg,
		});
	}
	return dedupeBySlug(icons).icons;
}
