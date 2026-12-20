import type { Asset, Element, Id, Presentation, Scene, SceneSettings } from "@opal/canvas-model";

/**
 * Realtime protocol shared by the server (`apps/server/src/live.ts`) and the web client. Every message is one JSON
 * object with a `t` discriminator. The server is authoritative: elements converge by per-element last-writer-wins
 * on `version` (see `RoomState.applyOps`).
 */

export type Vec2 = readonly [x: number, y: number];

export interface ViewState {
	x: number;
	y: number;
	zoom: number;
}

export type PeerRole = "owner" | "editor" | "viewer";

export interface Peer {
	clientId: string;
	name: string;
	/** `#rrggbb`. */
	color: string;
	userId?: string;
	picture?: string;
	/** An anonymous guest: shown as "(guest)". Absent for members and for Google accounts that joined from a link. */
	guest?: true;
	role: PeerRole;
}

/** What a peer shows to the others; relayed at up to 20 Hz and never persisted. */
export interface Presence {
	cursor: Vec2 | null;
	selection: Id[];
	viewport: ViewState;
	/** Recent laser trail, oldest first, in scene units. Absent when the laser is off. */
	laser?: Vec2[];
	/** `clientId` of the peer being followed. */
	following?: string | null;
}

export interface Comment {
	id: string;
	threadId: string;
	boardId: string;
	author: { userId?: string; name: string; picture?: string; guest: boolean };
	body: string;
	anchor: { x: number; y: number } | { elementId: Id; dx: number; dy: number } | null;
	resolvedAt: number | null;
	createdAt: number;
	editedAt: number | null;
}

// ----------------------------------------------------------------------------- client -> server

/**
 * Version of this protocol. Bump it when a message changes in a way an older peer cannot follow. A `hello` without `v`
 * comes from a client that predates versions and speaks version 1.
 */
export const PROTOCOL_VERSION = 1;

/** The copy of the scene a client already holds, named by the stored revision it was loaded at (`GET /api/boards/:id` returns it as `rev`). */
export interface SceneHave {
	rev: number;
}

export interface HelloMsg {
	t: "hello";
	/** The sender's `PROTOCOL_VERSION`; the server closes with `CLOSE.protocol` when it differs from its own. */
	v?: number;
	clientId: string;
	share?: string;
	guestName?: string;
	/** `#rrggbb` */
	color: string;
	/**
	 * The scene copy this tab loaded over REST. When the server can say exactly what changed since that revision it
	 * answers with `welcome.delta` instead of the whole scene; otherwise (unknown or too old revision, no `have`) it
	 * sends the whole scene. A `have` the server cannot parse is ignored. Only the first connection of a tab sends it: a
	 * reconnect holds edits the REST copy does not, so it always gets the whole scene.
	 */
	have?: SceneHave;
}

export interface ClientOpsMsg {
	t: "ops";
	elements: Element[];
	removed: Id[];
	/** Full z-order; only when the order changed in a way appending cannot express. */
	order?: Id[];
}

export interface PresenceMsg extends Presence {
	t: "presence";
}

/** Settings and the slide deck are replaced whole (last writer wins). `presentation: null` clears the deck; absent leaves it. */
export interface ClientSettingsMsg {
	t: "settings";
	settings?: SceneSettings;
	presentation?: Presentation | null;
}

export interface ClientAssetsMsg {
	t: "assets";
	assets: Record<Id, Asset>;
}

export interface SpotlightMsg {
	t: "spotlight";
	on: boolean;
}

/** The presenter's current slide; relayed to everyone else. `frameId: null` ends the presentation. */
export interface ClientPresentMsg {
	t: "present";
	frameId: Id | null;
	step: number;
}

export type ClientMsg =
	HelloMsg | ClientOpsMsg | PresenceMsg | ClientSettingsMsg | ClientAssetsMsg | SpotlightMsg | ClientPresentMsg;

// ----------------------------------------------------------------------------- server -> client

/**
 * What changed in a room since the stored revision `since`, relative to the scene that revision held. Applying it to
 * that scene (`applyDelta`) gives the room's current scene. `elements` hold the current version of every element
 * changed or added; `removed` the ids that are gone now; `order` the full z-order, present only when an element was
 * added or moved; `settings`, `presentation` and `assets` only when they changed (`assets` holds the changed ones only).
 */
export interface SceneDelta {
	since: number;
	elements: Element[];
	removed: Id[];
	order?: Id[];
	settings?: SceneSettings;
	presentation?: Presentation | null;
	assets?: Record<Id, Asset>;
}

export interface WelcomeMsg {
	t: "welcome";
	clientId: string;
	role: PeerRole;
	/** The whole scene. Present exactly when `delta` is absent. */
	scene?: Scene;
	/** Answer to `hello.have`: the changes since that revision, instead of `scene`. */
	delta?: SceneDelta;
	/** Stored revision of the room's last save. The live scene can be ahead of it by edits not saved yet. */
	rev: number;
	/** Everyone else in the room. */
	peers: Peer[];
	/** `clientId` of the peer running a spotlight ("everyone follow me"), if any. */
	spotlight: string | null;
}

export interface ServerOpsMsg {
	t: "ops";
	elements: Element[];
	removed: Id[];
	order?: Id[];
	/** For elements the room created in this message: the element they were appended after (null: first). */
	after?: Record<Id, Id | null>;
	/** `clientId` of the author; `null` for server-side writes (REST, restore). */
	by: string | null;
	/** Sent only to the author, replacing edits the server refused (stale, invalid, already removed). */
	correction?: true;
}

export interface PeerMsg {
	t: "peer";
	event: "join" | "leave";
	peer: Peer;
}

export interface ServerPresenceMsg extends Presence {
	t: "presence";
	clientId: string;
}

export interface ServerSettingsMsg {
	t: "settings";
	settings?: SceneSettings;
	presentation?: Presentation | null;
}

export interface ServerAssetsMsg {
	t: "assets";
	/** Assets the room added or upgraded. */
	assets: Record<Id, Asset>;
	/** Ids the room dropped from its asset table (a server-side write left them out). */
	removed?: Id[];
}

export interface CommentsMsg {
	t: "comments";
	changed: Comment[];
	deleted: Id[];
}

export interface ServerSpotlightMsg {
	t: "spotlight";
	clientId: string;
	on: boolean;
}

export interface ServerPresentMsg {
	t: "present";
	clientId: string;
	frameId: Id | null;
	step: number;
}

/** The sender's role changed (access edited while connected). */
export interface RoleMsg {
	t: "role";
	role: PeerRole;
}

export type ErrorCode = "bad_message" | "forbidden" | "invalid" | "too_large" | "rate_limited";

export interface ErrorMsg {
	t: "error";
	code: ErrorCode;
	message: string;
}

export type ServerMsg =
	| WelcomeMsg
	| ServerOpsMsg
	| PeerMsg
	| ServerPresenceMsg
	| ServerSettingsMsg
	| ServerAssetsMsg
	| CommentsMsg
	| ServerSpotlightMsg
	| ServerPresentMsg
	| RoleMsg
	| ErrorMsg;

/** WebSocket close codes the server uses; the client reconnects on everything except the terminal ones. */
export const CLOSE = {
	replaced: 4000,
	unauthorized: 4401,
	forbidden: 4403,
	notFound: 4404,
	duplicate: 4409,
	rateLimited: 4429,
	/** The client and the server speak different protocol versions; the client's code is out of date (or ahead). */
	protocol: 4426,
	/** The owner (or an admin) removed this person from the board. */
	removed: 4410,
	/** The owner stopped sharing the board, or reset the link this guest came in with. */
	stopped: 4411,
} as const;

/** Closes that must not be retried: the user has no access, the board is gone, the person was removed, or the client must be reloaded first. */
export const TERMINAL_CLOSE: ReadonlySet<number> = new Set([
	CLOSE.unauthorized,
	CLOSE.forbidden,
	CLOSE.notFound,
	CLOSE.duplicate,
	CLOSE.protocol,
	CLOSE.removed,
	CLOSE.stopped,
]);

export const LIMITS = {
	/** Elements (and, separately, removed ids) in one `ops` message; clients split larger diffs. */
	opsElements: 2000,
	order: 50_000,
	selection: 500,
	laserPoints: 64,
	nameLength: 40,
	clientId: 64,
	/** Presence updates the server relays per second per peer. */
	presenceHz: 20,
	/** Scene element cap, same as the scene validator. */
	sceneElements: 50_000,
} as const;

export const PRESENCE_INTERVAL_MS = 1000 / LIMITS.presenceHz;

export function canEdit(role: PeerRole): boolean {
	return role === "owner" || role === "editor";
}
