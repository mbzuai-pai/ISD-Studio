// Characters that are not seen and change what is: what shows words that somebody decides on, or a file, draws them as their number.

/**
 * Control characters, and everything Unicode says has no look of its own: the marks that set the direction, spaces of no width,
 * the soft hyphen, tags, fillers, selectors. Line and paragraph separators end a line in some places and not in others. The blank
 * of braille and the place of an object that is not there have a look, and it is nothing.
 */
export const HIDDEN =
	/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800\ufffc]/u;
/** Looks like the space between two words, and is none: of no break, of another width. */
export const LIKE_A_SPACE = /(?! )\p{Zs}/u;
export const PICTURE = /(?:\p{Extended_Pictographic}|[\d#*]\u20e3)$/u;
/** What a tab and the end of a line do is seen. */
export const SEEN = new Set(["\n", "\t"]);

export const nameOf = (character: string) =>
	`U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
