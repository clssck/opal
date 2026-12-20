import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { unzipSync } from "fflate";
import type { ArchiveSource, LocalDataSource } from "./sources";

/** Repository root: this file lives in tools/asset-pipeline/src. */
export const REPO_ROOT = join(import.meta.dir, "..", "..", "..");
export const PACKAGE_ROOT = join(import.meta.dir, "..");
const CACHE_DIR = join(REPO_ROOT, ".cache", "asset-sources");

function sha256(bytes: Uint8Array): string {
	return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/**
 * Returns the archive bytes, using the cache when its hash still matches the pin and downloading otherwise.
 * A hash mismatch after a fresh download is fatal: the upstream file changed and the pin must be reviewed.
 */
export async function loadArchive(source: ArchiveSource): Promise<Uint8Array> {
	const path = join(CACHE_DIR, source.file);
	const cached = Bun.file(path);
	if (await cached.exists()) {
		const bytes = new Uint8Array(await cached.arrayBuffer());
		if (sha256(bytes) === source.sha256) return bytes;
		console.warn(`cache for ${source.file} does not match its pinned sha256; re-downloading`);
	}

	console.log(`downloading ${source.url}`);
	const response = await fetch(source.url, { headers: { "user-agent": "mewdraw-asset-pipeline" } });
	if (!response.ok) throw new Error(`Download of ${source.url} failed: HTTP ${response.status}`);
	const bytes = new Uint8Array(await response.arrayBuffer());
	const actual = sha256(bytes);
	if (actual !== source.sha256) {
		throw new Error(
			`sha256 mismatch for ${source.url}\n  pinned: ${source.sha256}\n  actual: ${actual}\nReview the upstream change, then update src/sources.ts.`,
		);
	}

	await mkdir(dirname(path), { recursive: true });
	const temp = `${path}.part`;
	await Bun.write(temp, bytes);
	await rename(temp, path);
	return bytes;
}

/** Reads an npm-provided data file, verifying its pinned hash. */
export async function loadLocalJson<T>(source: LocalDataSource): Promise<T> {
	// Bun can install these data files next to the pipeline or hoist them to the workspace root.
	const local = join(PACKAGE_ROOT, "node_modules", source.path);
	const path = (await Bun.file(local).exists()) ? local : join(REPO_ROOT, "node_modules", source.path);
	const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
	const actual = sha256(bytes);
	if (actual !== source.sha256) {
		throw new Error(
			`sha256 mismatch for ${source.path}\n  pinned: ${source.sha256}\n  actual: ${actual}\nThe npm package version changed; review it, then update src/sources.ts.`,
		);
	}
	return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

/** Reads a vendored upstream file kept in this package, verifying its pinned hash. */
export async function loadVendoredText(relativePath: string, expectedSha256: string): Promise<string> {
	const bytes = new Uint8Array(await Bun.file(join(PACKAGE_ROOT, "src", relativePath)).arrayBuffer());
	const actual = sha256(bytes);
	if (actual !== expectedSha256) {
		throw new Error(
			`sha256 mismatch for ${relativePath}\n  pinned: ${expectedSha256}\n  actual: ${actual}\nThe vendored file changed; re-check its upstream terms, then update src/vendors/icons.ts.`,
		);
	}
	return new TextDecoder().decode(bytes);
}

/**
 * Extracts matching text files from a zip. Only entries accepted by `filter` are inflated, which keeps
 * the 46 MB kubernetes/community archive cheap. Result is sorted by path so downstream order is stable.
 */
export function readZipText(
	archive: Uint8Array,
	filter: (path: string) => boolean,
): Array<[path: string, text: string]> {
	const entries = unzipSync(archive, { filter: (file) => filter(file.name) });
	const decoder = new TextDecoder();
	return Object.keys(entries)
		.sort()
		.map((path) => [path, decoder.decode(entries[path])]);
}

export async function resetDirectory(path: string): Promise<void> {
	await rm(path, { recursive: true, force: true });
	await mkdir(path, { recursive: true });
}
