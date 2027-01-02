// Where a selection begins or ends in a block that is drawn, by its letters: the same block can be drawn by other elements later.

/** How many letters of the block stand before this. */
export function lettersTo(block: Element, node: Node, offset: number) {
	const until = document.createRange();
	until.setStart(block, 0);
	until.setEnd(node, offset);
	return String(until).length;
}
/** What stands behind so many letters of it. Between two pieces of the text one that begins there begins with the second. */
export function letterIn(
	block: Element,
	letters: number,
	isEnd: boolean,
): [Node, number] | undefined {
	const walks = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
	let left = letters;
	while (walks.nextNode()) {
		const { length } = walks.currentNode as Text;
		if (isEnd ? left <= length : left < length)
			return [walks.currentNode, left];
		left -= length;
	}
	return undefined;
}
