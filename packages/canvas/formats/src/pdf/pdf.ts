/**
 * Minimal PDF writer: one page per image, each page showing a single full-page raster. PNG data is embedded
 * as a Flate image XObject (opaque RGB/gray/indexed images pass the PNG's own zlib stream through untouched
 * with a PNG predictor; RGBA/gray+alpha are split into colour plus a soft mask) and JPEG data as a DCT image.
 * Output is PDF 1.5 with a classic cross-reference table, so any reader (including `pdfinfo`, Preview and
 * browsers) opens it.
 */
import { concatBytes, utf8Encode } from "../util/bytes";
import { isPng, readPngChunks } from "../util/png";
import { zlibCompress, zlibDecompress } from "../util/zlib";

export interface PdfPage {
	/** PNG or JPEG file bytes. */
	image: Uint8Array;
	/** Page size in PDF points (1/72 in). The image is stretched to fill it, so pass a matching aspect ratio. */
	width: number;
	height: number;
}

export interface PdfOptions {
	title?: string;
}

interface RasterImage {
	width: number;
	height: number;
	/** Entries of the image dictionary after the common ones, e.g. `/ColorSpace /DeviceRGB`. */
	dict: string;
	filter: string;
	data: Uint8Array;
	/** Soft mask; also a gray `RasterImage`. */
	mask?: RasterImage;
}

const be32 = (b: Uint8Array, o: number): number =>
	((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;

/** Undo PNG scanline filters. `raw` holds `height` rows of (1 filter byte + stride bytes). */
function unfilter(raw: Uint8Array, height: number, stride: number, bpp: number): Uint8Array {
	if (raw.length < height * (stride + 1)) throw new Error("writePdf: truncated PNG data");
	const out = new Uint8Array(height * stride);
	for (let y = 0; y < height; y++) {
		const type = raw[y * (stride + 1)]!;
		const src = y * (stride + 1) + 1;
		const row = y * stride;
		const up = row - stride;
		for (let i = 0; i < stride; i++) {
			const x = raw[src + i]!;
			const a = i >= bpp ? out[row + i - bpp]! : 0;
			const b = y > 0 ? out[up + i]! : 0;
			const c = y > 0 && i >= bpp ? out[up + i - bpp]! : 0;
			let v: number;
			switch (type) {
				case 0:
					v = x;
					break;
				case 1:
					v = x + a;
					break;
				case 2:
					v = x + b;
					break;
				case 3:
					v = x + ((a + b) >> 1);
					break;
				case 4: {
					const p = a + b - c;
					const pa = Math.abs(p - a);
					const pb = Math.abs(p - b);
					const pc = Math.abs(p - c);
					v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
					break;
				}
				default:
					throw new Error(`writePdf: bad PNG filter ${type}`);
			}
			out[row + i] = v & 0xff;
		}
	}
	return out;
}

function hex(bytes: Uint8Array): string {
	let out = "";
	for (const b of bytes) out += (b < 16 ? "0" : "") + b.toString(16);
	return out;
}

function pngImage(png: Uint8Array): RasterImage {
	const chunks = readPngChunks(png);
	const ihdr = chunks.find((c) => c.type === "IHDR");
	if (!ihdr || ihdr.data.length < 13) throw new Error("writePdf: PNG has no IHDR");
	const width = be32(ihdr.data, 0);
	const height = be32(ihdr.data, 4);
	const depth = ihdr.data[8]!;
	const colorType = ihdr.data[9]!;
	if (ihdr.data[12] !== 0) throw new Error("writePdf: interlaced PNG is not supported");
	const idat = concatBytes(chunks.filter((c) => c.type === "IDAT").map((c) => c.data));
	if (idat.length === 0) throw new Error("writePdf: PNG has no image data");

	if (colorType === 4 || colorType === 6) {
		if (depth !== 8) throw new Error("writePdf: only 8-bit PNGs with alpha are supported");
		const channels = colorType === 6 ? 4 : 2;
		const pixels = unfilter(zlibDecompress(idat), height, width * channels, channels);
		const colors = channels - 1;
		const color = new Uint8Array(width * height * colors);
		const alpha = new Uint8Array(width * height);
		let opaque = true;
		for (let p = 0, c = 0; p < alpha.length; p++) {
			const base = p * channels;
			for (let k = 0; k < colors; k++) color[c++] = pixels[base + k]!;
			const a = pixels[base + colors]!;
			alpha[p] = a;
			if (a !== 255) opaque = false;
		}
		return {
			width,
			height,
			dict: `/ColorSpace ${colors === 3 ? "/DeviceRGB" : "/DeviceGray"} /BitsPerComponent 8`,
			filter: "/FlateDecode",
			data: zlibCompress(color),
			mask: opaque
				? undefined
				: {
						width,
						height,
						dict: "/ColorSpace /DeviceGray /BitsPerComponent 8",
						filter: "/FlateDecode",
						data: zlibCompress(alpha),
					},
		};
	}

	let space: string;
	let colors: number;
	if (colorType === 0) {
		space = "/DeviceGray";
		colors = 1;
	} else if (colorType === 2) {
		space = "/DeviceRGB";
		colors = 3;
	} else if (colorType === 3) {
		const plte = chunks.find((c) => c.type === "PLTE");
		if (!plte || plte.data.length === 0 || plte.data.length % 3 !== 0)
			throw new Error("writePdf: indexed PNG without palette");
		space = `[/Indexed /DeviceRGB ${plte.data.length / 3 - 1} <${hex(plte.data)}>]`;
		colors = 1;
	} else {
		throw new Error(`writePdf: unsupported PNG colour type ${colorType}`);
	}
	return {
		width,
		height,
		dict: `/ColorSpace ${space} /BitsPerComponent ${depth} /DecodeParms << /Predictor 15 /Colors ${colors} /BitsPerComponent ${depth} /Columns ${width} >>`,
		filter: "/FlateDecode",
		data: idat,
	};
}

function jpegImage(jpeg: Uint8Array): RasterImage {
	let i = 2;
	while (i + 9 < jpeg.length) {
		if (jpeg[i] !== 0xff) {
			i++;
			continue;
		}
		const marker = jpeg[i + 1]!;
		if (marker === 0xff) {
			i++;
			continue;
		}
		const length = (jpeg[i + 2]! << 8) | jpeg[i + 3]!;
		const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (isFrame) {
			if (marker !== 0xc0 && marker !== 0xc1 && marker !== 0xc2) throw new Error("writePdf: unsupported JPEG encoding");
			if (jpeg[i + 4] !== 8) throw new Error("writePdf: only 8-bit JPEG is supported");
			const height = (jpeg[i + 5]! << 8) | jpeg[i + 6]!;
			const width = (jpeg[i + 7]! << 8) | jpeg[i + 8]!;
			const components = jpeg[i + 9]!;
			if (components !== 1 && components !== 3) throw new Error("writePdf: only gray and RGB JPEG are supported");
			return {
				width,
				height,
				dict: `/ColorSpace ${components === 1 ? "/DeviceGray" : "/DeviceRGB"} /BitsPerComponent 8`,
				filter: "/DCTDecode",
				data: jpeg,
			};
		}
		i += 2 + length;
	}
	throw new Error("writePdf: JPEG has no frame header");
}

function decodeImage(bytes: Uint8Array): RasterImage {
	if (isPng(bytes)) return pngImage(bytes);
	if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegImage(bytes);
	throw new Error("writePdf: images must be PNG or JPEG");
}

const num = (value: number): string => String(Math.round(value * 1000) / 1000);

/** UTF-16BE hex string, valid for any Unicode title. */
function pdfText(text: string): string {
	let out = "FEFF";
	for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(4, "0");
	return `<${out}>`;
}

export function writePdf(pages: readonly PdfPage[], opts: PdfOptions = {}): Uint8Array {
	if (pages.length === 0) throw new Error("writePdf: need at least one page");
	/** objects[n - 1] is the body of object n. */
	const objects: Uint8Array[] = [];
	const reserve = (): number => objects.push(new Uint8Array(0));
	const text = (body: string): Uint8Array => utf8Encode(body);
	const stream = (dict: string, data: Uint8Array): Uint8Array =>
		concatBytes([text(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, text("\nendstream")]);

	const catalog = reserve();
	const tree = reserve();
	const info = reserve();
	const kids: number[] = [];

	for (const [index, page] of pages.entries()) {
		const image = decodeImage(page.image);
		const pageObj = reserve();
		const contents = reserve();
		const imageObj = reserve();
		const maskObj = image.mask ? reserve() : 0;
		const name = `Im${index}`;
		objects[pageObj - 1] = text(
			`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] ` +
				`/Resources << /ProcSet [/PDF /ImageC] /XObject << /${name} ${imageObj} 0 R >> >> /Contents ${contents} 0 R >>`,
		);
		objects[contents - 1] = stream("", text(`q ${num(page.width)} 0 0 ${num(page.height)} 0 0 cm /${name} Do Q`));
		const smask = maskObj ? ` /SMask ${maskObj} 0 R` : "";
		objects[imageObj - 1] = stream(
			`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ${image.dict} /Filter ${image.filter}${smask}`,
			image.data,
		);
		if (image.mask)
			objects[maskObj - 1] = stream(
				`/Type /XObject /Subtype /Image /Width ${image.mask.width} /Height ${image.mask.height} ${image.mask.dict} /Filter ${image.mask.filter}`,
				image.mask.data,
			);
		kids.push(pageObj);
	}

	objects[catalog - 1] = text(`<< /Type /Catalog /Pages ${tree} 0 R >>`);
	objects[tree - 1] = text(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`);
	objects[info - 1] = text(`<< /Producer (Opal Canvas) ${opts.title ? `/Title ${pdfText(opts.title)}` : ""} >>`);

	const parts: Uint8Array[] = [
		Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x35, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a),
	];
	let offset = parts[0]!.length;
	const offsets: number[] = [];
	for (const [i, body] of objects.entries()) {
		offsets.push(offset);
		const wrapped = concatBytes([text(`${i + 1} 0 obj\n`), body, text("\nendobj\n")]);
		parts.push(wrapped);
		offset += wrapped.length;
	}
	let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const at of offsets) xref += `${String(at).padStart(10, "0")} 00000 n \n`;
	xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
	parts.push(text(xref));
	return concatBytes(parts);
}
