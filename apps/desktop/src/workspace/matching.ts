// What the palette finds for what is typed. It goes by words and their beginnings, in any order: "job 14" finds "Why did job 14 fail?".
// Letters that only stand somewhere in a row find nothing, for in a long question almost any do.

/** As the service does it where it looks for a name: "GRÖSSE" and "grösse" find "Größe", however its letters are put together. */
const folded = (text: string) =>
	text.normalize("NFC").toUpperCase().toLowerCase();

const PUNCTUATION = /[^\p{L}\p{N}]+/gu;
/** "rna-7" is found as "rna-7", "rna7" and "7". */
const wordsOf = (text: string) =>
	folded(text)
		.split(/\s+/)
		.flatMap((word) => [
			word.replace(PUNCTUATION, ""),
			...word.split(PUNCTUATION),
		])
		.filter(Boolean);

/** A path that the service has found has each word of what was typed somewhere: here only until its next answer has come. */
export const hasWords = (path: string, typed: string) =>
	folded(typed)
		.split(/\s+/)
		.every((word) => folded(path).includes(word));

/** From 1, for what begins as it is typed, to 0, for what is left out. */
export function matchOf(text: string, typed: string): number {
	const search = folded(typed)
		.split(/\s+/)
		.map((word) => word.replace(PUNCTUATION, ""))
		.filter(Boolean);
	if (search.length === 0) return typed.trim() ? 0 : 1;
	const words = wordsOf(text);
	if (folded(text).startsWith(folded(typed.trim()))) return 1;
	if (search.every((part) => words.some((word) => word.startsWith(part))))
		return 0.8;
	return search.every((part) => words.some((word) => word.includes(part)))
		? 0.4
		: 0;
}
