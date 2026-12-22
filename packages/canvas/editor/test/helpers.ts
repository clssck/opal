import type { Defaults } from "../src/store";
import { defaultDefaults } from "../src/store";

export { createConnector, createImage, createShape } from "../src/ops";

/** Defaults with clean (non-sketchy) styling so geometry assertions are exact. */
export function defaultsForTest(): Defaults {
	return defaultDefaults();
}
