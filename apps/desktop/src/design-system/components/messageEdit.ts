/** What the person did to the text, for whoever has to know which part of it is still what it was. */
export type MessageEdit = {
	by: "typing" | "undo" | "paste";
	/** Where what was selected before it began, and where the caret is after it. */
	from: number;
	to: number;
};

/**
 * What kind of change an input event tells of (Input Events, `inputType`); undefined where only the text can say: a word that the
 * spelling check put right. WebKit ends what an input method writes with `insertFromComposition`, which is writing and no paste.
 */
export function kindOfEdit(
	inputType: string | undefined,
): MessageEdit["by"] | undefined {
	if (!inputType || inputType === "insertReplacementText") return undefined;
	if (inputType.startsWith("history")) return "undo";
	return /^insertFrom(Paste|Drop|Yank)/.test(inputType) ? "paste" : "typing";
}
