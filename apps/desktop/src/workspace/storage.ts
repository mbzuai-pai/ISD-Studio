// Where the layout is kept: the web view's own storage, behind this module, which nothing else bypasses (the shell's
// decision 3). One key for each project, `isd.layout.v2:<project key>`; the project key is an opaque string (today version
// 1's project ID, later the project's UUID). Nothing is written to the project folder.
//
// What is stored is `StoredLayout`, with a `version`. A value that does not parse, or is of another version, is ignored and
// the defaults are used; a sizes out of its range is brought into it when it is read.
import { DEFAULT_LAYOUT, normalized, type StoredLayout } from "./layout";

/** The storage format's version. Bump it when a stored value can no longer be read as it is. */
export const LAYOUT_VERSION = 1;

/** The part of the web view's storage this module needs; a test passes a plain object that has it. */
export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export const layoutKey = (projectKey: string) => `isd.layout.v2:${projectKey}`;

function webStorage(): StorageLike | null {
	try {
		return typeof localStorage === "undefined" ? null : localStorage;
	} catch {
		// Storage can be blocked.
		return null;
	}
}

/** The layout of one project: what it had when it was last written, else the defaults. Never throws. */
export function readLayout(
	projectKey: string,
	storage: StorageLike | null = webStorage(),
): StoredLayout {
	if (!storage) return { ...DEFAULT_LAYOUT };
	let raw: string | null;
	try {
		raw = storage.getItem(layoutKey(projectKey));
	} catch {
		return { ...DEFAULT_LAYOUT };
	}
	if (raw === null) return { ...DEFAULT_LAYOUT };
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return { ...DEFAULT_LAYOUT };
	}
	if (
		typeof value !== "object" ||
		value === null ||
		(value as { version?: unknown }).version !== LAYOUT_VERSION
	)
		return { ...DEFAULT_LAYOUT };
	return normalized(value);
}

/** Keep the layout of one project. A write that fails (storage full or blocked) is lost: the layout is not worth an error. */
export function writeLayout(
	projectKey: string,
	layout: StoredLayout,
	storage: StorageLike | null = webStorage(),
): void {
	if (!storage) return;
	try {
		storage.setItem(
			layoutKey(projectKey),
			JSON.stringify({ ...normalized(layout), version: LAYOUT_VERSION }),
		);
	} catch {
		// Not kept.
	}
}

/** `Reset layout`: forget what the person set for this project; the defaults apply from the next read. */
export function resetLayout(
	projectKey: string,
	storage: StorageLike | null = webStorage(),
): StoredLayout {
	try {
		storage?.removeItem(layoutKey(projectKey));
	} catch {
		// Nothing to forget.
	}
	return { ...DEFAULT_LAYOUT };
}
