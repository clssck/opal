import { describe, expect, test } from "bun:test";
import {
	embedInSvg,
	importAny,
	toDrawio,
	toExcalidraw,
	toMewdraw,
	writePdf,
	writePptx,
	unzipStore,
	zipStore,
} from "../src";
import { richScene } from "./helpers";
import { PNG_SIGNATURE, crc32, writePngChunks } from "../src/util/png";
import { zlibCompress, zlibDecompress } from "../src/util/zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const text = (bytes: Uint8Array): string => new TextDecoder("latin1").decode(bytes);

/** Encode raw pixels as PNG, cycling through all five scanline filters so the PDF writer's unfilter is exercised. */
function makePng(
	width: number,
	height: number,
	colorType: 0 | 2 | 4 | 6,
	pixel: (x: number, y: number) => number[],
): Uint8Array {
	const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
	const stride = width * channels;
	const rows: Uint8Array[] = [];
	for (let y = 0; y < height; y++) {
		const cur = new Uint8Array(stride);
		for (let x = 0; x < width; x++) cur.set(pixel(x, y), x * channels);
		rows.push(cur);
	}
	const out = new Uint8Array(height * (stride + 1));
	for (let y = 0; y < height; y++) {
		const filter = y % 5;
		out[y * (stride + 1)] = filter;
		for (let i = 0; i < stride; i++) {
			const a = i >= channels ? rows[y]![i - channels]! : 0;
			const b = y > 0 ? rows[y - 1]![i]! : 0;
			const c = y > 0 && i >= channels ? rows[y - 1]![i - channels]! : 0;
			let predicted = 0;
			if (filter === 1) predicted = a;
			else if (filter === 2) predicted = b;
			else if (filter === 3) predicted = (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			out[y * (stride + 1) + 1 + i] = (rows[y]![i]! - predicted) & 0xff;
		}
	}
	const ihdr = new Uint8Array(13);
	const view = new DataView(ihdr.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	ihdr[8] = 8;
	ihdr[9] = colorType;
	return writePngChunks([
		{ type: "IHDR", data: ihdr },
		{ type: "IDAT", data: zlibCompress(out) },
		{ type: "IEND", data: new Uint8Array(0) },
	]);
}

interface PdfObject {
	dict: string;
	stream: Uint8Array | null;
}

/** Structural PDF reader: follows startxref -> xref table -> trailer and checks every offset lands on its object header. */
function readPdf(pdf: Uint8Array) {
	const tail = text(pdf.subarray(Math.max(0, pdf.length - 64)));
	expect(tail.trimEnd().endsWith("%%EOF")).toBe(true);
	const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(tail)![1]);
	const whole = text(pdf);
	expect(whole.startsWith("%PDF-1.")).toBe(true);
	expect(whole.slice(startxref, startxref + 4)).toBe("xref");
	const header = /xref\n0 (\d+)\n/.exec(whole.slice(startxref))!;
	const count = Number(header[1]);
	const tableStart = startxref + header[0].length;
	const entries: number[] = [];
	for (let i = 0; i < count; i++) {
		const line = whole.slice(tableStart + i * 20, tableStart + i * 20 + 20);
		expect(line).toMatch(/^\d{10} \d{5} [nf] \n$/);
		entries.push(Number(line.slice(0, 10)));
	}
	const trailer = whole.slice(tableStart + count * 20).match(/trailer\n<< (.*?) >>\nstartxref/s)![1]!;
	expect(Number(/\/Size (\d+)/.exec(trailer)![1])).toBe(count);
	const objects = new Map<number, PdfObject>();
	for (let n = 1; n < count; n++) {
		const at = entries[n]!;
		const head = `${n} 0 obj\n`;
		expect(whole.slice(at, at + head.length)).toBe(head);
		const bodyStart = at + head.length;
		const end = whole.indexOf("\nendobj\n", bodyStart);
		const body = whole.slice(bodyStart, end);
		const marker = body.indexOf("stream\n");
		if (marker < 0) {
			objects.set(n, { dict: body, stream: null });
			continue;
		}
		const dict = body.slice(0, marker);
		const length = Number(/\/Length (\d+)/.exec(dict)![1]);
		const dataStart = bodyStart + marker + "stream\n".length;
		expect(whole.slice(dataStart + length, dataStart + length + 10)).toBe("\nendstream");
		objects.set(n, { dict, stream: pdf.slice(dataStart, dataStart + length) });
	}
	const ref = (key: string, dict: string): number => Number(new RegExp(`/${key} (\\d+) 0 R`).exec(dict)![1]);
	const catalog = objects.get(ref("Root", trailer))!;
	expect(catalog.dict).toContain("/Type /Catalog");
	const tree = objects.get(ref("Pages", catalog.dict))!;
	const kids = [...tree.dict.matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
	expect(Number(/\/Count (\d+)/.exec(tree.dict)![1])).toBe(kids.length);
	return { objects, kids, ref, trailer };
}

describe("zipStore", () => {
	test("round-trips entries through the central directory with valid CRCs and unicode names", () => {
		const entries = [
			{ name: "[Content_Types].xml", data: new TextEncoder().encode("<a/>") },
			{ name: "dir/ünï.bin", data: Uint8Array.from({ length: 1000 }, (_, i) => (i * 7) & 0xff) },
			{ name: "empty", data: new Uint8Array(0) },
		];
		const back = unzipStore(zipStore(entries));
		expect(back.map((e) => e.name)).toEqual(entries.map((e) => e.name));
		for (const [i, e] of back.entries()) expect(Buffer.compare(e.data, entries[i]!.data)).toBe(0);
	});

	test("unzipStore rejects a flipped data byte", () => {
		const zip = zipStore([{ name: "a.txt", data: new TextEncoder().encode("hello world") }]);
		zip[40]! ^= 0xff;
		expect(() => unzipStore(zip)).toThrow(/CRC/);
	});

	test("matches the CRC-32 of the standard check string", () => {
		expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
	});

	test("system unzip accepts the archive", async () => {
		const dir = mkdtempSync(join(tmpdir(), "zip-"));
		const file = join(dir, "t.zip");
		writeFileSync(file, zipStore([{ name: "x/y.txt", data: new TextEncoder().encode("hi") }]));
		const proc = Bun.spawn(["unzip", "-t", file], { stdout: "pipe", stderr: "pipe" });
		expect(await proc.exited).toBe(0);
	});
});

describe("writePdf", () => {
	const rgba = makePng(6, 5, 6, (x, y) => [x * 40, y * 50, 200, x === 0 ? 0 : 255 - y * 10]);
	const rgb = makePng(4, 3, 2, (x, y) => [x * 60, y * 80, 17]);
	const gray = makePng(3, 3, 0, (x, y) => [x * 100 + y]);

	test("one page per image with a valid xref table, trailer and page tree", () => {
		const pdf = writePdf(
			[
				{ image: rgba, width: 960, height: 540 },
				{ image: rgb, width: 960, height: 540 },
				{ image: gray, width: 960, height: 540 },
			],
			{ title: "Déck" },
		);
		const { objects, kids } = readPdf(pdf);
		expect(kids.length).toBe(3);
		for (const kid of kids) {
			const page = objects.get(kid)!;
			expect(page.dict).toContain("/MediaBox [0 0 960 540]");
			const contents = objects.get(Number(/\/Contents (\d+) 0 R/.exec(page.dict)![1]))!;
			expect(text(contents.stream!)).toMatch(/^q 960 0 0 540 0 0 cm \/Im\d+ Do Q$/);
			const image = objects.get(Number(/\/Im\d+ (\d+) 0 R/.exec(page.dict)![1]))!;
			expect(image.dict).toContain("/Subtype /Image");
		}
	});

	test("RGBA PNG becomes an RGB image plus a soft mask holding exactly the original pixels", () => {
		const { objects, kids, ref } = readPdf(writePdf([{ image: rgba, width: 960, height: 540 }]));
		const page = objects.get(kids[0]!)!;
		const image = objects.get(Number(/\/Im0 (\d+) 0 R/.exec(page.dict)![1]))!;
		expect(image.dict).toContain("/ColorSpace /DeviceRGB");
		const color = zlibDecompress(image.stream!);
		const mask = zlibDecompress(objects.get(ref("SMask", image.dict))!.stream!);
		expect(color.length).toBe(6 * 5 * 3);
		expect(mask.length).toBe(6 * 5);
		for (let y = 0; y < 5; y++) {
			for (let x = 0; x < 6; x++) {
				const p = y * 6 + x;
				expect([...color.subarray(p * 3, p * 3 + 3)]).toEqual([x * 40, y * 50, 200]);
				expect(mask[p]).toBe(x === 0 ? 0 : 255 - y * 10);
			}
		}
	});

	test("opaque PNGs pass their zlib stream through with a PNG predictor and no mask", () => {
		const { objects, kids } = readPdf(writePdf([{ image: rgb, width: 960, height: 540 }]));
		const image = objects.get(Number(/\/Im0 (\d+) 0 R/.exec(objects.get(kids[0]!)!.dict)![1]))!;
		expect(image.dict).toContain("/Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 4");
		expect(image.dict).not.toContain("/SMask");
		expect(zlibDecompress(image.stream!).length).toBe(3 * (4 * 3 + 1));
	});

	test("fully opaque RGBA drops the mask", () => {
		const opaque = makePng(2, 2, 6, () => [1, 2, 3, 255]);
		const { objects } = readPdf(writePdf([{ image: opaque, width: 100, height: 100 }]));
		expect([...objects.values()].some((o) => o.dict.includes("/SMask"))).toBe(false);
	});

	test("JPEG data is embedded untouched as DCT with its own dimensions", () => {
		// SOI, APP0-less minimal frame header (SOF0 16x8, 3 components), EOI. Enough for the writer's header scan.
		const jpeg = Uint8Array.from([
			0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x08, 0x00, 0x10, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff,
			0xd9,
		]);
		const { objects, kids } = readPdf(writePdf([{ image: jpeg, width: 300, height: 150 }]));
		const image = objects.get(Number(/\/Im0 (\d+) 0 R/.exec(objects.get(kids[0]!)!.dict)![1]))!;
		expect(image.dict).toContain("/Filter /DCTDecode");
		expect(image.dict).toContain("/Width 16 /Height 8");
		expect(Buffer.compare(image.stream!, jpeg)).toBe(0);
	});

	test("rejects empty decks and non-image data", () => {
		expect(() => writePdf([])).toThrow();
		expect(() => writePdf([{ image: new Uint8Array([1, 2, 3]), width: 1, height: 1 }])).toThrow(/PNG or JPEG/);
	});

	test("qpdf accepts the file when installed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pdf-"));
		const file = join(dir, "t.pdf");
		writeFileSync(
			file,
			writePdf([
				{ image: rgba, width: 960, height: 540 },
				{ image: rgb, width: 960, height: 540 },
			]),
		);
		let proc;
		try {
			proc = Bun.spawn(["qpdf", "--check", file], { stdout: "pipe", stderr: "pipe" });
		} catch {
			return; // qpdf not installed: the structural checks above still ran
		}
		expect(await proc.exited).toBe(0);
	});
});

/** Well-formedness: tags balance, attributes quoted. Enough to catch broken string assembly. */
function assertWellFormed(name: string, xml: string): void {
	const stack: string[] = [];
	for (const m of xml.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g)) {
		if (m[1]) expect(stack.pop(), `${name}: closing ${m[2]}`).toBe(m[2]);
		else if (!m[4]) stack.push(m[2]!);
	}
	expect(stack, `${name}: unclosed tags`).toEqual([]);
	const stripped = xml
		.replace(/<\?xml[^>]*\?>/, "")
		.replace(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g, "");
	expect(stripped.includes("<"), `${name}: stray <`).toBe(false);
}

describe("writePptx", () => {
	const png = makePng(16, 9, 2, (x, y) => [x * 10, y * 10, 99]);
	const deck = () =>
		writePptx(
			[
				{ image: png, notes: "Intro & <welcome>\n\nSecond paragraph", title: 'Slide "one"' },
				{ image: png },
				{ image: png, notes: "Last notes" },
			],
			{ title: "Q&A" },
		);

	test("contains every required part, every relationship target exists and every part is declared", () => {
		const files = new Map(unzipStore(deck()).map((e) => [e.name, text(e.data)]));
		expect([...files.keys()][0]).toBe("[Content_Types].xml");
		for (const required of [
			"_rels/.rels",
			"ppt/presentation.xml",
			"ppt/_rels/presentation.xml.rels",
			"ppt/slideMasters/slideMaster1.xml",
			"ppt/slideLayouts/slideLayout1.xml",
			"ppt/theme/theme1.xml",
			"ppt/notesMasters/notesMaster1.xml",
			"ppt/slides/slide1.xml",
			"ppt/slides/slide3.xml",
			"ppt/media/image2.png",
		]) {
			expect(files.has(required), required).toBe(true);
		}
		for (const [name, xml] of files) if (name.endsWith(".xml") || name.endsWith(".rels")) assertWellFormed(name, xml);

		// Every relationship resolves to an existing part.
		for (const [name, xml] of files) {
			if (!name.endsWith(".rels")) continue;
			const base = name.replace(/_rels\/[^/]*\.rels$/, "");
			for (const m of xml.matchAll(/Target="([^"]+)"/g)) {
				const parts = (m[1]!.startsWith("/") ? m[1]!.slice(1) : base + m[1]!).split("/");
				const resolved: string[] = [];
				for (const p of parts) {
					if (p === "..") resolved.pop();
					else resolved.push(p);
				}
				expect(files.has(resolved.join("/")), `${name} -> ${m[1]}`).toBe(true);
			}
		}
		// Every XML part is declared as Override or covered by the default for its extension.
		const types = files.get("[Content_Types].xml")!;
		for (const name of files.keys()) {
			if (name === "[Content_Types].xml") continue;
			const ext = name.split(".").pop()!;
			expect(types.includes(`PartName="/${name}"`) || types.includes(`Extension="${ext}"`), name).toBe(true);
		}
		for (const m of types.matchAll(/PartName="\/([^"]+)"/g)) expect(files.has(m[1]!), `override ${m[1]}`).toBe(true);
	});

	test("slide list, 16:9 size and notes text are stored; slides without notes get no notes part", () => {
		const files = new Map(unzipStore(deck()).map((e) => [e.name, text(e.data)]));
		const pres = files.get("ppt/presentation.xml")!;
		expect([...pres.matchAll(/<p:sldId /g)].length).toBe(3);
		expect(pres).toContain('<p:sldSz cx="12192000" cy="6858000"/>');
		const notes = files.get("ppt/notesSlides/notesSlide1.xml")!;
		expect(notes).toContain("Intro &#38; &#60;welcome&#62;");
		expect(notes).toContain("Second paragraph");
		expect([...notes.matchAll(/<a:p>/g)].length).toBe(3);
		expect(files.has("ppt/notesSlides/notesSlide2.xml")).toBe(false);
		expect(files.get("ppt/slides/_rels/slide2.xml.rels")).not.toContain("notesSlide");
		expect(files.get("ppt/slides/_rels/slide3.xml.rels")).toContain("../notesSlides/notesSlide3.xml");
		expect(files.get("ppt/slides/slide1.xml")).toContain('descr="Slide &#34;one&#34;"');
		expect(files.get("docProps/core.xml")).toContain("<dc:title>Q&#38;A</dc:title>");
	});

	test("embedded pictures are byte-identical to the input and the system unzip accepts the package", async () => {
		const entries = unzipStore(deck());
		expect(Buffer.compare(entries.find((e) => e.name === "ppt/media/image1.png")!.data, png)).toBe(0);
		const dir = mkdtempSync(join(tmpdir(), "pptx-"));
		const file = join(dir, "t.pptx");
		writeFileSync(file, deck());
		const proc = Bun.spawn(["unzip", "-t", file], { stdout: "pipe", stderr: "pipe" });
		expect(await proc.exited).toBe(0);
	});

	test("rejects empty decks and non-image data", () => {
		expect(() => writePptx([])).toThrow();
		expect(() => writePptx([{ image: PNG_SIGNATURE.slice(0, 4) }])).toThrow(/PNG or JPEG/);
	});
});

describe("presentation in scenes", () => {
	const deck = {
		slides: [{ frameId: "fr-1", notes: "say hi", steps: [{ ids: ["s-in-frame", "tb-1"], effect: "appear" as const }] }],
	};
	const scene = { ...richScene(), presentation: deck };
	const SVG =
		'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30" viewBox="0 0 40 30"><rect width="40" height="30"/></svg>';

	test("the deck survives a .mewdraw file and the universal SVG", async () => {
		expect((await importAny(toMewdraw(scene))).presentation).toEqual(deck);
		const svg = embedInSvg(SVG, { mewdraw: scene });
		expect((await importAny(svg)).presentation).toEqual(deck);
	});

	test("a hostile deck is cut down to the limits; a deck pointing at nothing is an error", async () => {
		const file = toMewdraw(richScene());
		const frame = file.match(/- id: (group-a-[a-z0-9]+)/)![1]!;
		const hostile = `${file}slides:\n  - {frame: ${frame}, notes: "${"x".repeat(20_000)}", steps: [{show: [], effect: appear}, {show: [${frame}], effect: fade}]}\n  - {frame: ${frame}}\n`;
		const back = (await importAny(hostile)).presentation;
		expect(back?.slides.length).toBe(1);
		expect(back?.slides[0]?.notes?.length).toBe(10_000);
		expect(back?.slides[0]?.steps).toEqual([{ ids: ["fr-1"], effect: "fade" }]);
		await expect(importAny(`${file}slides:\n  - {frame: nowhere}\n`)).rejects.toThrow(/slides\[0\]\.frame/);
	});

	test("Excalidraw and draw.io exports are identical with or without a deck", () => {
		const plain = richScene();
		expect(JSON.stringify(toExcalidraw(scene))).toBe(JSON.stringify(toExcalidraw(plain)));
		expect(toDrawio(scene)).toBe(toDrawio(plain));
	});
});
