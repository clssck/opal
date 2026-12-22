import { describe, expect, test } from "bun:test";
import { boardLinkId, isSafeLink, normalizeLink } from "../src";

describe("isSafeLink", () => {
	test("allows web, mail, in-page and relative links", () => {
		for (const ok of [
			"https://example.com/a?b=c",
			"http://localhost:3000",
			"mailto:a@b.co",
			"#section",
			"/b/AAAAAAAAAAAAAAAA",
			" https://padded.example ",
		])
			expect(isSafeLink(ok)).toBe(true);
	});

	test("refuses script-bearing and unknown schemes, and overlong links", () => {
		for (const bad of [
			"javascript:alert(1)",
			" JavaScript:alert(1)",
			"data:text/html,<script>",
			"vbscript:x",
			"ftp://example.com",
			"example.com",
			"",
		])
			expect(isSafeLink(bad)).toBe(false);
		expect(isSafeLink(`https://example.com/${"a".repeat(2100)}`)).toBe(false);
	});
});

describe("normalizeLink", () => {
	test("turns a typed address into an https link and keeps valid links as typed", () => {
		expect(normalizeLink("example.com/docs?x=1")).toBe("https://example.com/docs?x=1");
		expect(normalizeLink("  https://a.example/b  ")).toBe("https://a.example/b");
		expect(normalizeLink("/b/AAAAAAAAAAAAAAAA")).toBe("/b/AAAAAAAAAAAAAAAA");
	});

	test("rejects text that is not a link", () => {
		for (const bad of ["", "   ", "hello world", "javascript:alert(1)", "not a link.", "a@b"])
			expect(normalizeLink(bad)).toBeNull();
	});
});

describe("boardLinkId", () => {
	const id = "AbCdEfGhIjKlMnOp";

	test("finds the board of a relative or same-origin link and ignores query and hash", () => {
		expect(boardLinkId(`/b/${id}`)).toBe(id);
		expect(boardLinkId(`/b/${id}/`)).toBe(id);
		expect(boardLinkId(`/b/${id}?x=1#share=tok`)).toBe(id);
		expect(boardLinkId(`https://mewdraw.uk/b/${id}`, "https://mewdraw.uk")).toBe(id);
	});

	test("does not treat other origins, other paths or malformed ids as board links", () => {
		expect(boardLinkId(`https://evil.example/b/${id}`, "https://mewdraw.uk")).toBeNull();
		expect(boardLinkId(`https://mewdraw.uk.evil.example/b/${id}`, "https://mewdraw.uk")).toBeNull();
		expect(boardLinkId(`https://mewdraw.uk/b/${id}`)).toBeNull();
		expect(boardLinkId(`/embed/${id}`)).toBeNull();
		expect(boardLinkId("/b/short")).toBeNull();
		expect(boardLinkId(`/b/${id}/extra`)).toBeNull();
	});
});
