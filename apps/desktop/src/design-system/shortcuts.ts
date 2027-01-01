// Shortcut helpers (docs/design/workspace-interaction.md, section 11). The shell's registry and the command field come
// with B03; this is the part every component shares: how a shortcut is written, matched, shown and read out.
//
// A shortcut is written as in the document's table: `Mod+Shift+A`, `Ctrl+Tab`, `F6`, `Mod+=`, `Alt++`. `Mod` is Command on
// macOS and Control elsewhere; `Ctrl` is Control everywhere. Shift is written only with a letter or a named key
// (`Mod+Shift+A`, `Shift+F6`): a character such as `+` already says by itself that Shift was held.

export type Platform = "mac" | "other";

/** Leads to the request that waits, from anywhere: the shell has it in its registry, and what shows a request names it. */
export const REQUEST_KEY = "Mod+Shift+R";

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

/** ⌘ on a Mac and Ctrl elsewhere. */
export const isMod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
	detectPlatform() === "mac" ? event.metaKey : event.ctrlKey;

/** A key that types one printable character that is not a letter or a space: `+`, `=`, `0`, `,`. */
function isCharacterKey(key: string): boolean {
	return [...key].length === 1 && key !== " " && !/\p{L}/u.test(key);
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
	// `Cmd+B`, `mod+b`, `Mod-b` and `B,` name no key: they would match nothing, without a word.
	if ([...key].length !== 1 && !/^[A-Z][A-Za-z0-9]+$/.test(key))
		throw new Error(`"${raw}" in "${text}" is not the name of a key`);
	const shortcut: Shortcut = {
		key,
		mod: modifiers.includes("Mod"),
		ctrl: modifiers.includes("Ctrl"),
		alt: modifiers.includes("Alt"),
		shift: modifiers.includes("Shift"),
	};
	if (shortcut.shift && isCharacterKey(key))
		throw new Error(
			`"${text}" writes Shift with a character key; leave Shift out, the character already says it was held`,
		);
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
	Partial<Pick<KeyboardEvent, "isComposing" | "keyCode" | "code">>;

/**
 * Where the key that types a character sits on a US keyboard: its `KeyboardEvent.code`, and whether Shift is held to type
 * it (`undefined`: either, as on the keypad). A letter follows the shortcut's own Shift. Used on macOS only while Option
 * is held, because Option changes the character the key types (Option+`-` types `–`, Option+`0` types `º`) and
 * `event.key` then no longer names the key the shortcut means.
 */
function physicalKeys(
	key: string,
	shift: boolean,
): { code: string; shift: boolean | undefined }[] {
	if (/^[a-z]$/.test(key)) return [{ code: `Key${key.toUpperCase()}`, shift }];
	if (/^[0-9]$/.test(key))
		return [
			{ code: `Digit${key}`, shift: false },
			{ code: `Numpad${key}`, shift: undefined },
		];
	switch (key) {
		case "-":
			return [
				{ code: "Minus", shift: false },
				{ code: "NumpadSubtract", shift: undefined },
			];
		case "=":
			return [{ code: "Equal", shift: false }];
		case "+":
			return [
				{ code: "Equal", shift: true },
				{ code: "NumpadAdd", shift: undefined },
			];
		case ",":
			return [{ code: "Comma", shift: false }];
		case ".":
			return [{ code: "Period", shift: false }];
		case "/":
			return [{ code: "Slash", shift: false }];
		case "\\":
			return [{ code: "Backslash", shift: false }];
		case ";":
			return [{ code: "Semicolon", shift: false }];
		case "'":
			return [{ code: "Quote", shift: false }];
		case "[":
			return [{ code: "BracketLeft", shift: false }];
		case "]":
			return [{ code: "BracketRight", shift: false }];
		case "`":
			return [{ code: "Backquote", shift: false }];
		default:
			return [];
	}
}

/**
 * Whether a key event is this shortcut. The modifiers match exactly: `Mod+Shift+A` is never also `Mod+A`, and `Mod+A` is
 * not `Mod+Shift+A`. Shift is the exception for a character key: `+` is typed with Shift on a US keyboard and without it
 * on the keypad, and the character says which, so `Alt++` matches both. On macOS, with Option held, the physical key is
 * compared instead of the character. Nothing matches while text is being composed with an input method: WebKit sends
 * the Enter that commits the text after `compositionend`, with `isComposing` false and `keyCode` 229.
 */
export function matchesShortcut(
	event: KeyEventLike,
	shortcut: Shortcut | string,
	platform: Platform = detectPlatform(),
): boolean {
	if (event.isComposing || event.keyCode === 229) return false;
	const s = typeof shortcut === "string" ? parseShortcut(shortcut) : shortcut;
	const mac = platform === "mac";
	const wantCtrl = s.ctrl || (s.mod && !mac);
	const wantMeta = s.mod && mac;
	if (
		event.ctrlKey !== wantCtrl ||
		event.metaKey !== wantMeta ||
		event.altKey !== s.alt
	)
		return false;
	const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
	if (key === s.key) return isCharacterKey(s.key) || event.shiftKey === s.shift;
	if (mac && s.alt && event.code)
		return physicalKeys(s.key, s.shift).some(
			(k) =>
				k.code === event.code &&
				(k.shift === undefined || k.shift === event.shiftKey),
		);
	return false;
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
	ArrowLeft: "Left Arrow",
	ArrowRight: "Right Arrow",
	ArrowUp: "Up Arrow",
	ArrowDown: "Down Arrow",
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

/**
 * Whether a key event removes the focused row of a list: Delete on every system, and Command+Backspace on macOS, as the Finder
 * and editors do (the key labelled "delete" on a Mac sends `Backspace`, and Delete itself needs the fn key). A tab closes by
 * Delete alone: Mod+W is the shell's (docs/design/workspace-interaction.md, section 11).
 */
export function removeKey(
	event: KeyEventLike,
	platform: Platform = detectPlatform(),
): boolean {
	return (
		matchesShortcut(event, "Delete", platform) ||
		(platform === "mac" && matchesShortcut(event, "Mod+Backspace", platform))
	);
}
