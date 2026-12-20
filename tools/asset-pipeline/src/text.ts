import type { RawIcon } from "./types";

/** Words that carry no search value and are dropped from acronyms and tag lists. */
export const STOP_WORDS = new Set(["a", "an", "and", "at", "for", "in", "of", "on", "the", "to", "with"]);
/** Leading vendor words; acronyms are built from the product name that follows them. */
const VENDOR_WORDS = new Set(["amazon", "aws", "azure", "google", "microsoft"]);

/** Tokens that must keep a specific casing in display names derived from slugs. */
const DISPLAY_TOKENS: Record<string, string> = {
	ai: "AI",
	api: "API",
	aws: "AWS",
	cdn: "CDN",
	cli: "CLI",
	css: "CSS",
	db: "DB",
	dbt: "dbt",
	dns: "DNS",
	gcp: "GCP",
	github: "GitHub",
	gitlab: "GitLab",
	graphql: "GraphQL",
	html: "HTML",
	http: "HTTP",
	https: "HTTPS",
	iam: "IAM",
	io: "IO",
	iot: "IoT",
	javascript: "JavaScript",
	json: "JSON",
	k8s: "K8s",
	kafka: "Kafka",
	mariadb: "MariaDB",
	ml: "ML",
	mongodb: "MongoDB",
	mysql: "MySQL",
	nodejs: "Node.js",
	nosql: "NoSQL",
	oauth: "OAuth",
	postgresql: "PostgreSQL",
	rabbitmq: "RabbitMQ",
	redis: "Redis",
	rest: "REST",
	sdk: "SDK",
	sql: "SQL",
	ssh: "SSH",
	ssl: "SSL",
	tls: "TLS",
	typescript: "TypeScript",
	ui: "UI",
	url: "URL",
	vm: "VM",
	vpc: "VPC",
	vpn: "VPN",
	xml: "XML",
	yaml: "YAML",
};

export function words(text: string): string[] {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

/** Lowercase url-safe slug: "Amazon EC2 (Classic)" -> "amazon-ec2-classic". */
export function slugify(text: string): string {
	return words(text.replace(/&/g, " and ").replace(/\+/g, " plus ")).join("-");
}

/** Own-property lookup for tables keyed by upstream-derived strings ("constructor" must not hit Object.prototype). */
export function lookup<T>(table: Record<string, T>, key: string): T | undefined {
	return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** "github-actions" -> "GitHub Actions". Keeps well-known tokens correctly cased. */
export function titleFromSlug(slug: string): string {
	return slug
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((token) =>
			Object.hasOwn(DISPLAY_TOKENS, token.toLowerCase())
				? (DISPLAY_TOKENS[token.toLowerCase()] as string)
				: token.charAt(0).toUpperCase() + token.slice(1),
		)
		.join(" ");
}

/** "ClusterRole" -> ["cluster", "role"]; lets searches for "cluster role" find CamelCase names. */
export function camelWords(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

/**
 * Initialism of a long product name ("Elastic Kubernetes Service" -> "eks"), skipping the vendor prefix and
 * stop words. Only names of 3 to 5 significant words qualify; shorter ones are already easy to type.
 */
export function acronymTags(name: string): string[] {
	const significant = words(name).filter((w) => !STOP_WORDS.has(w));
	const core = significant[0] !== undefined && VENDOR_WORDS.has(significant[0]) ? significant.slice(1) : significant;
	if (core.length < 3 || core.length > 5) return [];
	return [core.map((w) => w.charAt(0)).join("")];
}

/** Merges icons that share a slug: the first one wins, later categories/tags are folded into its tags. */
export function dedupeBySlug(icons: RawIcon[]): { icons: RawIcon[]; dropped: number } {
	const bySlug = new Map<string, RawIcon>();
	let dropped = 0;
	for (const icon of icons) {
		const existing = bySlug.get(icon.slug);
		if (!existing) {
			bySlug.set(icon.slug, { ...icon, tags: [...icon.tags] });
			continue;
		}
		dropped++;
		existing.tags.push(...icon.tags);
		if (icon.category) existing.tags.push(...words(icon.category));
	}
	return { icons: [...bySlug.values()], dropped };
}
