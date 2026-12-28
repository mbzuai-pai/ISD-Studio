// What the palette finds for what is typed. It goes by words and their beginnings, in any order: "job 14" finds "Why did job 14 fail?".
// Letters that only stand somewhere in a row find nothing, for in a long question almost any do.

const PUNCTUATION = /[^\p{L}\p{N}]+/gu;
/** "rna-7" is found as "rna-7", "rna7" and "7". */
const wordsOf = (text: string) =>
	text
		.toLowerCase()
		.split(/\s+/)
		.flatMap((word) => [
			word.replace(PUNCTUATION, ""),
			...word.split(PUNCTUATION),
		])
		.filter(Boolean);

/** From 1, for what begins as it is typed, to 0, for what is left out. */
export function matchOf(text: string, typed: string): number {
	const search = typed
		.toLowerCase()
		.split(/\s+/)
		.map((word) => word.replace(PUNCTUATION, ""))
		.filter(Boolean);
	if (search.length === 0) return typed.trim() ? 0 : 1;
	const words = wordsOf(text);
	if (text.toLowerCase().startsWith(typed.trim().toLowerCase())) return 1;
	if (search.every((part) => words.some((word) => word.startsWith(part))))
		return 0.8;
	return search.every((part) => words.some((word) => word.includes(part)))
		? 0.4
		: 0;
}
