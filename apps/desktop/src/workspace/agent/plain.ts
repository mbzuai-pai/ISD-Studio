// What a runtime sends in a form that the window does not know, as lines that a person can read. Nothing in it is left out.

/** Anything as text, without what is empty in it. */
export function textOf(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	return JSON.stringify(value, null, 2);
}

/**
 * What a tool is given, a line for each: "collection: Riboswitches". It is read faster than code and says no less: a value that
 * could pass for a line of its own, or for another kind of value, stays as code has it.
 */
export function linesOf(value: unknown, before = ""): string {
	if (typeof value !== "object" || value === null)
		return typeof value === "string" ? plainly(value) : (textOf(value) ?? "");
	const list = Array.isArray(value);
	return Object.entries(value)
		.map(([name, one]) => {
			const key = `${before}${list ? "-" : `${plainly(name)}:`}`;
			if (typeof one !== "object" || one === null)
				return `${key} ${one === null ? "null" : linesOf(one)}`;
			if (Object.keys(one).length === 0) return `${key} ${JSON.stringify(one)}`;
			return `${key}\n${linesOf(one, `${before}  `)}`;
		})
		.join("\n");
}
/** Words as they are, and in quotes what is no plain word: with a line's end, a space at an end, a quote, or a number in letters. */
const plainly = (text: string) =>
	/[\p{Cc}\u2028\u2029]|^\s|\s$|^["-]|: |^(?:true|false|null|-?\d+(?:\.\d+)?)?$/u.test(
		text,
	)
		? JSON.stringify(text)
		: text;
