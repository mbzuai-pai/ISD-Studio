/**
 * CodeBlock wraps with `break-all`, which suits sequences. Commands wrap at their spaces instead, and break a long
 * token only when it does not fit on a line. Pass as a CodeBlock's className.
 */
export const commandWrap =
	"[&_pre]:[word-break:normal] [&_pre]:[overflow-wrap:anywhere]";
