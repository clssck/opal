import type { Asset, Element, Id, Presentation, SceneSettings } from "@opal/canvas-model";
import {
	LIMITS,
	canEdit,
	type ClientMsg,
	type ClientSettingsMsg,
	type ErrorMsg,
	type ErrorCode,
	type PeerRole,
	type ServerMsg,
	type Vec2,
	type ViewState,
} from "./protocol";

type Obj = Record<string, unknown>;

export type Parsed<T> = { ok: true; msg: T } | { ok: false; code: ErrorCode; message: string };

const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const COLOR = /^#[0-9a-fA-F]{6}$/;
const CLIENT_ID = /^[A-Za-z0-9_-]+$/;
const MAX_ID = 64;
const MAX_VERSION = 2 ** 31;
const MAX_COORD = 1e9;

const fail = (message: string, code: ErrorCode = "bad_message"): { ok: false; code: ErrorCode; message: string } => ({
	ok: false,
	code,
	message,
});

const isId = (value: unknown): value is Id => typeof value === "string" && value.length > 0 && value.length <= MAX_ID;

function ids(value: unknown, max: number, what: string): Id[] | string {
	if (!Array.isArray(value)) return `${what} must be an array`;
	if (value.length > max) return `${what} has more than ${max} entries`;
	for (const id of value) if (!isId(id)) return `${what} must hold ids of 1 to ${MAX_ID} characters`;
	return value as Id[];
}

function vec(value: unknown): Vec2 | null {
	if (!Array.isArray(value) || value.length !== 2) return null;
	const x: unknown = value[0];
	const y: unknown = value[1];
	if (!finite(x) || !finite(y) || Math.abs(x) > MAX_COORD || Math.abs(y) > MAX_COORD) return null;
	return [x, y];
}

function view(value: unknown): ViewState | null {
	if (!isObj(value)) return null;
	const { x, y, zoom } = value;
	if (
		!finite(x) ||
		!finite(y) ||
		!finite(zoom) ||
		Math.abs(x) > MAX_COORD ||
		Math.abs(y) > MAX_COORD ||
		zoom <= 0 ||
		zoom > 1000
	)
		return null;
	return { x, y, zoom };
}

/** Structural check of an element in an `ops` message; the server adds the scene validator on top. */
function element(value: unknown): value is Element {
	return (
		isObj(value) &&
		isId(value.id) &&
		finite(value.version) &&
		Number.isInteger(value.version) &&
		value.version >= 0 &&
		value.version <= MAX_VERSION &&
		typeof value.type === "string"
	);
}

/** Presence fields shared by both directions, cleaned to bounded plain values. */
export function parsePresence(
	raw: Obj,
): Parsed<{ cursor: Vec2 | null; selection: Id[]; viewport: ViewState; laser?: Vec2[]; following?: string | null }> {
	let cursor: Vec2 | null = null;
	if (raw.cursor !== null && raw.cursor !== undefined) {
		cursor = vec(raw.cursor);
		if (!cursor) return fail("presence.cursor must be [x, y] or null");
	}
	const selection = raw.selection === undefined ? [] : ids(raw.selection, LIMITS.selection, "presence.selection");
	if (typeof selection === "string") return fail(selection);
	const viewport = view(raw.viewport);
	if (!viewport) return fail("presence.viewport must be {x, y, zoom}");
	const out: { cursor: Vec2 | null; selection: Id[]; viewport: ViewState; laser?: Vec2[]; following?: string | null } =
		{ cursor, selection, viewport };
	if (raw.laser !== undefined) {
		if (!Array.isArray(raw.laser) || raw.laser.length > LIMITS.laserPoints)
			return fail(`presence.laser must be at most ${LIMITS.laserPoints} points`);
		const laser: Vec2[] = [];
		for (const p of raw.laser) {
			const v = vec(p);
			if (!v) return fail("presence.laser must hold [x, y] pairs");
			laser.push(v);
		}
		out.laser = laser;
	}
	if (raw.following !== undefined) {
		if (raw.following !== null && !isId(raw.following)) return fail("presence.following must be a client id or null");
		out.following = raw.following;
	}
	return { ok: true, msg: out };
}

function settings(value: unknown): SceneSettings | null {
	if (!isObj(value)) return null;
	const { background, grid } = value;
	if (typeof background !== "string" || background.length > 64) return null;
	if (grid !== null && (!finite(grid) || grid < 1 || grid > 10_000)) return null;
	return { background, grid };
}

/**
 * Parse one client message. Checks shape and bounds only (types, counts, id lengths, finite numbers); element
 * geometry and asset contents are validated by the server with the scene validator.
 */
export function parseClientMsg(data: unknown): Parsed<ClientMsg> {
	if (!isObj(data) || typeof data.t !== "string") return fail("message must be an object with a string `t`");
	switch (data.t) {
		case "hello": {
			const { v, clientId, share, guestName, color } = data;
			if (v !== undefined && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 1_000_000))
				return fail("hello.v must be a positive integer");
			if (
				typeof clientId !== "string" ||
				clientId.length === 0 ||
				clientId.length > LIMITS.clientId ||
				!CLIENT_ID.test(clientId)
			)
				return fail("hello.clientId must be 1-64 URL-safe characters");
			if (typeof color !== "string" || !COLOR.test(color)) return fail("hello.color must be #rrggbb");
			if (share !== undefined && (typeof share !== "string" || share.length > 256))
				return fail("hello.share must be a string");
			if (guestName !== undefined && typeof guestName !== "string") return fail("hello.guestName must be a string");
			const msg: ClientMsg = { t: "hello", clientId, color };
			if (v !== undefined) msg.v = v;
			if (share !== undefined) msg.share = share;
			if (guestName !== undefined) msg.guestName = guestName.trim().slice(0, LIMITS.nameLength);
			// `have` only saves bytes; one this server cannot read is ignored rather than refusing the join.
			const { have } = data;
			if (
				isObj(have) &&
				typeof have.rev === "number" &&
				Number.isInteger(have.rev) &&
				have.rev >= 1 &&
				have.rev <= Number.MAX_SAFE_INTEGER
			)
				msg.have = { rev: have.rev };
			return { ok: true, msg };
		}
		case "ops": {
			const { elements, removed, order } = data;
			if (!Array.isArray(elements) || elements.length > LIMITS.opsElements)
				return fail(`ops.elements must be an array of at most ${LIMITS.opsElements} elements`, "too_large");
			for (const el of elements)
				if (!element(el)) return fail("ops.elements must hold objects with an id, a type and an integer version");
			const gone = ids(removed ?? [], LIMITS.sceneElements, "ops.removed");
			if (typeof gone === "string") return fail(gone, "too_large");
			const msg: ClientMsg = { t: "ops", elements: elements as Element[], removed: gone };
			if (order !== undefined) {
				const list = ids(order, LIMITS.order, "ops.order");
				if (typeof list === "string") return fail(list, "too_large");
				msg.order = list;
			}
			return { ok: true, msg };
		}
		case "presence": {
			const p = parsePresence(data);
			return p.ok ? { ok: true, msg: { t: "presence", ...p.msg } } : p;
		}
		case "settings": {
			const msg: ClientSettingsMsg = { t: "settings" };
			if (data.settings !== undefined) {
				const s = settings(data.settings);
				if (!s) return fail("settings must be {background: string, grid: number | null}");
				msg.settings = s;
			}
			if (data.presentation !== undefined) {
				if (data.presentation !== null && !isObj(data.presentation))
					return fail("presentation must be an object or null");
				msg.presentation = data.presentation as Presentation | null;
			}
			if (msg.settings === undefined && msg.presentation === undefined)
				return fail("settings message needs settings or presentation");
			return { ok: true, msg };
		}
		case "assets": {
			if (!isObj(data.assets)) return fail("assets must be an object");
			return { ok: true, msg: { t: "assets", assets: data.assets as Record<Id, Asset> } };
		}
		case "present": {
			if (data.frameId !== null && !isId(data.frameId)) return fail("present.frameId must be an id or null");
			if (!finite(data.step) || !Number.isInteger(data.step) || data.step < 0 || data.step > 1000)
				return fail("present.step must be an integer from 0 to 1000");
			return { ok: true, msg: { t: "present", frameId: data.frameId, step: data.step } };
		}
		case "spotlight":
			if (typeof data.on !== "boolean") return fail("spotlight.on must be a boolean");
			return { ok: true, msg: { t: "spotlight", on: data.on } };
		default:
			return fail(`unknown message type "${data.t}"`);
	}
}

/** The error for a message the role may not send (viewers read and show presence only), or null when allowed. */
export function denied(role: PeerRole, msg: ClientMsg): ErrorMsg | null {
	if (msg.t === "presence" || msg.t === "hello" || canEdit(role)) return null;
	return { t: "error", code: "forbidden", message: `Viewers cannot send ${msg.t}.` };
}

const SERVER_TYPES: Record<string, true> = {
	welcome: true,
	ops: true,
	peer: true,
	presence: true,
	settings: true,
	assets: true,
	comments: true,
	spotlight: true,
	present: true,
	role: true,
	error: true,
};

const isScene = (value: unknown): boolean => isObj(value) && Array.isArray(value.elements);
const isDelta = (value: unknown): boolean =>
	isObj(value) &&
	typeof value.since === "number" &&
	Number.isInteger(value.since) &&
	Array.isArray(value.elements) &&
	Array.isArray(value.removed);

/** Light check of a server frame on the client: known type and the arrays the handlers iterate. */
export function parseServerMsg(data: unknown): ServerMsg | null {
	if (!isObj(data) || typeof data.t !== "string" || !Object.hasOwn(SERVER_TYPES, data.t)) return null;
	switch (data.t) {
		case "welcome":
			return (isScene(data.scene) || isDelta(data.delta)) &&
				Array.isArray(data.peers) &&
				typeof data.clientId === "string"
				? (data as unknown as ServerMsg)
				: null;
		case "ops":
			return Array.isArray(data.elements) && Array.isArray(data.removed) ? (data as unknown as ServerMsg) : null;
		case "peer":
			return isObj(data.peer) && typeof data.peer.clientId === "string" ? (data as unknown as ServerMsg) : null;
		case "presence":
			return typeof data.clientId === "string" ? (data as unknown as ServerMsg) : null;
		case "comments":
			return Array.isArray(data.changed) && Array.isArray(data.deleted) ? (data as unknown as ServerMsg) : null;
		default:
			return data as unknown as ServerMsg;
	}
}
