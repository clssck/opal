import { CORE_SCHEMA, load, YAMLException } from "js-yaml";
import type { SpecError, ValidationResult } from "./types";
import { validateSpec } from "./validate";

/**
 * Parse spec text (YAML, or JSON which is a YAML subset) and validate it.
 *
 * Uses the YAML 1.2 core schema: `yes`/`no`/`on`/`off` stay strings and unquoted timestamps stay
 * strings, so `generated_at: 2026-11-21T08:05:37Z` is not turned into a Date. Duplicate keys are
 * errors. Syntax errors carry the line and column; structural errors carry document paths.
 */
export function parseSpecYaml(text: string): ValidationResult {
	if (text.trim() === "") return { ok: false, errors: [{ path: "", message: "the document is empty" }] };
	let doc: unknown;
	try {
		doc = load(text, { schema: CORE_SCHEMA });
	} catch (error) {
		return { ok: false, errors: [syntaxError(error)] };
	}
	return validateSpec(doc);
}

function syntaxError(error: unknown): SpecError {
	if (error instanceof YAMLException) {
		const where = error.mark ? ` at line ${error.mark.line + 1}, column ${error.mark.column + 1}` : "";
		return { path: "", message: `YAML syntax error${where}: ${error.reason}` };
	}
	return { path: "", message: `YAML syntax error: ${error instanceof Error ? error.message : String(error)}` };
}
