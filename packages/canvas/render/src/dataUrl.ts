/** Inline assets must also work under connect-src 'none', which blocks fetch(data:...). */
export function inlineBytes(url: string): ArrayBuffer {
	const comma = url.indexOf(",");
	if (comma < 0 || !url.startsWith("data:") || !url.slice(0, comma).endsWith(";base64"))
		throw new Error("Expected a base64 data URL");
	const binary = atob(url.slice(comma + 1));
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes.buffer;
}
