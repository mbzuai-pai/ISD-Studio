// Shortcut helpers (docs/design/workspace-interaction.md, section 11). The shell's registry and the command field come
// with B03; this is the part every component shares: how a shortcut is written, matched, shown and read out.
//
// A shortcut is written as in the document's table: `Mod+Shift+A`, `Ctrl+Tab`, `F6`, `Mod+=`, `Alt++`. `Mod` is Command on
// macOS and Control elsewhere; `Ctrl` is Control everywhere.

export type Platform = "mac" | "other";

export type Shortcut = {
	/** `KeyboardEvent.key`, with single letters in lower case. */
	key: string;
	/** Command on macOS, Control elsewhere. */
	mod: boolean;
	/** Control on every platform, for `Ctrl+Tab`. */
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
};

export function detectPlatform(): Platform {
	return typeof navigator !== "undefined" &&
		/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
		? "mac"
		: "other";
}

const names: Record<string, string> = {
	space: " ",
	esc: "Escape",
	up: "ArrowUp",
	down: "ArrowDown",
	left: "ArrowLeft",
	right: "ArrowRight",
};

/**
 * Read a shortcut. Throws on a shortcut that uses Control and Alt together: "which is how some keyboard layouts type
 * brackets", so no shortcut may (section 11). `Mod` counts as Control for this, since it is Control on two of the three
 * platforms.
 */
export function parseShortcut(text: string): Shortcut {
	const match = /^((?:(?:Mod|Ctrl|Alt|Shift)\+)*)(.+)$/.exec(text);
	if (!match) throw new Error(`Not a shortcut: "${text}"`);
	const modifiers = match[1].split("+").filter(Boolean);
	if (new Set(modifiers).size !== modifiers.length)
		throw new Error(`A modifier is repeated in "${text}"`);
	const raw = match[2];
	const key =
		names[raw.toLowerCase()] ?? (raw.length === 1 ? raw.toLowerCase() : raw);
	const shortcut: Shortcut = {
		key,
		mod: modifiers.includes("Mod"),
		ctrl: modifiers.includes("Ctrl"),
		alt: modifiers.includes("Alt"),
		shift: modifiers.includes("Shift"),
	};
	if (shortcut.mod && shortcut.ctrl)
		throw new Error(
			`"${text}" uses Mod and Ctrl, which are one key on two of three platforms`,
		);
	if ((shortcut.mod || shortcut.ctrl) && shortcut.alt)
		throw new Error(
			`"${text}" uses Control and Alt together; no shortcut does`,
		);
	return shortcut;
}

type KeyEventLike = Pick<
	KeyboardEvent,
	"key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"
> &
	Partial<Pick<KeyboardEvent, "isComposing">>;

/**
 * Whether a key event is this shortcut. The modifiers match exactly: `Mod+Shift+A` is never also `Mod+A`, and `Mod+A` is
 * not `Mod+Shift+A`. Nothing matches while text is being composed with an input method.
 */
export function matchesShortcut(
	event: KeyEventLike,
	shortcut: Shortcut | string,
	platform: Platform = detectPlatform(),
): boolean {
	if (event.isComposing) return false;
	const s = typeof shortcut === "string" ? parseShortcut(shortcut) : shortcut;
	const mac = platform === "mac";
	const wantCtrl = s.ctrl || (s.mod && !mac);
	const wantMeta = s.mod && mac;
	const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
	return (
		key === s.key &&
		event.ctrlKey === wantCtrl &&
		event.metaKey === wantMeta &&
		event.altKey === s.alt &&
		event.shiftKey === s.shift
	);
}

// Modifiers in the order each platform writes them: macOS Control, Option, Shift, Command; elsewhere Ctrl, Alt, Shift.
function modifiers(s: Shortcut, platform: Platform) {
	const mac = platform === "mac";
	return {
		control: s.ctrl || (s.mod && !mac),
		alt: s.alt,
		shift: s.shift,
		command: s.mod && mac,
	};
}

const symbols: Record<string, string> = {
	Enter: "↵",
	Escape: "Esc",
	ArrowUp: "↑",
	ArrowDown: "↓",
	ArrowLeft: "←",
	ArrowRight: "→",
	" ": "Space",
};

/** How a shortcut is shown on a key cap or in a menu: `⌘⇧A` on macOS, `Ctrl+Shift+A` elsewhere. */
export function formatShortcut(
	shortcut: Shortcut | string,
	platform: Platform = detectPlatform(),
): string {
	const s = typeof shortcut === "string" ? parseShortcut(shortcut) : shortcut;
	const m = modifiers(s, platform);
	const key =
		symbols[s.key] ?? (s.key.length === 1 ? s.key.toUpperCase() : s.key);
	if (platform === "mac")
		return `${m.control ? "⌃" : ""}${m.alt ? "⌥" : ""}${m.shift ? "⇧" : ""}${m.command ? "⌘" : ""}${key}`;
	return [m.control && "Ctrl", m.alt && "Alt", m.shift && "Shift", key]
		.filter(Boolean)
		.join("+");
}

const spokenKeys: Record<string, string> = {
	" ": "Space",
	".": "period",
	",": "comma",
	"=": "equals",
	"-": "minus",
	"+": "plus",
	"\\": "backslash",
};

/** How an announcement spells a shortcut: "keys are spelled in words" ("Shift Command R"). */
export function spokenShortcut(
	shortcut: Shortcut | string,
	platform: Platform = detectPlatform(),
): string {
	const s = typeof shortcut === "string" ? parseShortcut(shortcut) : shortcut;
	const m = modifiers(s, platform);
	const key =
		spokenKeys[s.key] ?? (s.key.length === 1 ? s.key.toUpperCase() : s.key);
	return [
		m.control && "Control",
		m.alt && (platform === "mac" ? "Option" : "Alt"),
		m.shift && "Shift",
		m.command && "Command",
		key,
	]
		.filter(Boolean)
		.join(" ");
}
