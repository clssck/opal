import { currentDocument, makeElement } from "@opal/dom";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { brandHashes } from "./icons.generated";

// Only the matching probe gets the data. Never inherit a multi-MB catalog on every vault element.
export function getBrandChunk(key: string, doc: Document = currentDocument()): string {
	const probe = makeElement(doc, "span");
	probe.hidden = true;
	probe.dataset.opalBrand = key;
	doc.body.append(probe);
	try {
		const value = doc.defaultView!.getComputedStyle(probe).getPropertyValue("--opal-brand").trim();
		const data = value.slice(1, -1);
		// A user stylesheet can override a property. Never inflate or insert unverified data.
		if (!data || bytesToHex(sha256(new TextEncoder().encode(data))) !== brandHashes[key]) {
			throw new Error(`Missing or mismatched Opal icon pack: ${key}. Check that styles.css matches main.js.`);
		}
		return data;
	} finally {
		probe.remove();
	}
}
