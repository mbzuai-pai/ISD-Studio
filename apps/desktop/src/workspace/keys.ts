// The keys of the shell, registered once with the scope that docs/design/workspace-interaction.md, section 11, gives them. The
// command field of piece C lists the same entries, so that no action depends on a key.
//
// "Keys that always reach Studio, also from inside the terminal and the editors: F6, Shift+F6, and every combination of Mod
// with Shift in this table." Every other key reaches Studio too, except where a code or document editor binds it (Mod+B and
// Mod+I are bold and italic in a document: the editor names the keys it binds, `data-key-binds="Mod+B Mod+I"` beside its
// `data-key-scope="editor"`, and every other key reaches Studio from it), and in the terminal, where every other key goes to the shell, except that on
// macOS the Command combinations stay Studio's since a shell does not use them.
import type { Platform } from "@/design-system/shortcuts";

export type KeyScope = "always" | "studio";

/** What has focus, as far as a key is concerned: a view marks its editor or its terminal with `data-key-scope`. */
export type FocusKind = "editor" | "terminal" | "other";

export type ShellKeyId =
	| "region.next"
	| "region.previous"
	| "sidebar"
	| "dock"
	| "inspector"
	| "agent";

export type ShellKey = {
	id: ShellKeyId;
	/** As written in the table of section 11. */
	keys: string;
	scope: KeyScope;
};

export const SHELL_KEYS: readonly ShellKey[] = [
	{ id: "region.next", keys: "F6", scope: "always" },
	{ id: "region.previous", keys: "Shift+F6", scope: "always" },
	{ id: "sidebar", keys: "Mod+B", scope: "studio" },
	{ id: "dock", keys: "Mod+J", scope: "studio" },
	{ id: "inspector", keys: "Mod+I", scope: "studio" },
	{ id: "agent", keys: "Mod+Shift+A", scope: "always" },
];

/** The toggles' keys, by region. */
export const TOGGLE_KEYS = {
	sidebar: "Mod+B",
	dock: "Mod+J",
	inspector: "Mod+I",
	agent: "Mod+Shift+A",
} as const;

/**
 * Whether a key of this scope reaches Studio from where focus is. In an editor a key reaches Studio unless the editor binds it
 * (`boundByEditor`); in a terminal every other key goes to the shell, except the Command combinations on macOS.
 */
export function reachesStudio(
	scope: KeyScope,
	focus: FocusKind,
	platform: Platform,
	boundByEditor = false,
): boolean {
	if (scope === "always") return true;
	if (focus === "editor") return !boundByEditor;
	if (focus === "terminal") return platform === "mac";
	return true;
}

/**
 * The nearest ancestor of the element that has focus (or the element itself) that carries a key scope: a real editor's focus sits
 * inside a wrapper that has the mark, and not on the element that has it.
 */
const scopeOf = (target: EventTarget | null) =>
	target instanceof Element
		? target.closest<HTMLElement>("[data-key-scope]")
		: null;

/** What the element that has focus says it is: an editor, a terminal, or neither. */
export function focusKindOf(target: EventTarget | null): FocusKind {
	const scope = scopeOf(target)?.dataset.keyScope;
	return scope === "editor" || scope === "terminal" ? scope : "other";
}

/** The keys the editor that has focus binds, as the shortcuts of section 11 are written ("Mod+B Mod+I"); none for anything else. */
export function keysBoundBy(target: EventTarget | null): string[] {
	const mark = scopeOf(target);
	if (mark?.dataset.keyScope !== "editor") return [];
	return (mark.dataset.keyBinds ?? "").split(/[\s,]+/).filter(Boolean);
}
