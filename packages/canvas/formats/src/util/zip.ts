/**
 * Minimal ZIP writer: every entry is stored (method 0), which is all OOXML containers need and keeps the
 * writer to ~60 lines. Names are UTF-8 (general-purpose flag bit 11). No ZIP64, so the archive must stay
 * under 4 GiB and 65 535 entries; the writer throws otherwise.
 */
import { crc32 } from "./png";
import { concatBytes, utf8Encode } from "./bytes";

export interface ZipEntry {
	/** Path inside the archive, forward slashes, no leading slash. */
	name: string;
	data: Uint8Array;
}

/** 1980-01-01 00:00, the DOS epoch, so output is byte-for-byte reproducible. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

function u16(view: DataView, offset: number, value: number): void {
	view.setUint16(offset, value, true);
}
function u32(view: DataView, offset: number, value: number): void {
	view.setUint32(offset, value >>> 0, true);
}

export function zipStore(entries: readonly ZipEntry[]): Uint8Array {
	if (entries.length > 0xffff) throw new Error("zipStore: too many entries");
	const parts: Uint8Array[] = [];
	const central: Uint8Array[] = [];
	let offset = 0;
	for (const entry of entries) {
		const name = utf8Encode(entry.name);
		const crc = crc32(entry.data);
		const size = entry.data.length;
		if (size > 0xffffffff || offset > 0xffffffff) throw new Error("zipStore: archive too large");

		const local = new Uint8Array(30 + name.length);
		const lv = new DataView(local.buffer);
		u32(lv, 0, 0x04034b50);
		u16(lv, 4, 20); // version needed
		u16(lv, 6, 0x0800); // UTF-8 names
		u16(lv, 8, 0); // stored
		u16(lv, 10, DOS_TIME);
		u16(lv, 12, DOS_DATE);
		u32(lv, 14, crc);
		u32(lv, 18, size);
		u32(lv, 22, size);
		u16(lv, 26, name.length);
		u16(lv, 28, 0);
		local.set(name, 30);

		const head = new Uint8Array(46 + name.length);
		const cv = new DataView(head.buffer);
		u32(cv, 0, 0x02014b50);
		u16(cv, 4, 20); // version made by
		u16(cv, 6, 20); // version needed
		u16(cv, 8, 0x0800);
		u16(cv, 10, 0);
		u16(cv, 12, DOS_TIME);
		u16(cv, 14, DOS_DATE);
		u32(cv, 16, crc);
		u32(cv, 20, size);
		u32(cv, 24, size);
		u16(cv, 28, name.length);
		// extra, comment, disk, internal/external attributes stay 0
		u32(cv, 42, offset);
		head.set(name, 46);

		parts.push(local, entry.data);
		central.push(head);
		offset += local.length + size;
	}
	const directory = concatBytes(central);
	const end = new Uint8Array(22);
	const ev = new DataView(end.buffer);
	u32(ev, 0, 0x06054b50);
	u16(ev, 8, entries.length);
	u16(ev, 10, entries.length);
	u32(ev, 12, directory.length);
	u32(ev, 16, offset);
	return concatBytes([...parts, directory, end]);
}

/** Read the entries of a stored (method 0) archive through its central directory; for tests and round-trips. */
export function unzipStore(zip: Uint8Array): ZipEntry[] {
	const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
	let end = zip.length - 22;
	while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new Error("unzipStore: no end-of-central-directory record");
	const count = view.getUint16(end + 10, true);
	let cursor = view.getUint32(end + 16, true);
	const out: ZipEntry[] = [];
	const decoder = new TextDecoder();
	for (let i = 0; i < count; i++) {
		if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error("unzipStore: bad central directory");
		const method = view.getUint16(cursor + 10, true);
		const crc = view.getUint32(cursor + 16, true);
		const size = view.getUint32(cursor + 24, true);
		const nameLength = view.getUint16(cursor + 28, true);
		const extraLength = view.getUint16(cursor + 30, true);
		const commentLength = view.getUint16(cursor + 32, true);
		const local = view.getUint32(cursor + 42, true);
		const name = decoder.decode(zip.subarray(cursor + 46, cursor + 46 + nameLength));
		if (method !== 0) throw new Error(`unzipStore: ${name} is compressed`);
		const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
		const data = zip.slice(dataStart, dataStart + size);
		if (crc32(data) !== crc) throw new Error(`unzipStore: CRC mismatch in ${name}`);
		out.push({ name, data });
		cursor += 46 + nameLength + extraLength + commentLength;
	}
	return out;
}
