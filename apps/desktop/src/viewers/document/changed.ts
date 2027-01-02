// What has come into a document since it was drawn last. Pure.

/** More steps than this are not gone through: what stands between the same beginning and the same end is then all of it new. */
const STEPS = 250_000;

/** A stretch of the older ones, and what stands in its place now: from one up to, and without, another. */
export type Change = { was: [number, number]; now: [number, number] };
/** Where two lists differ: what is the same in both, in the same order, stands between these. */
export function changesIn<T>(was: readonly T[], now: readonly T[]): Change[] {
	let from = 0;
	while (from < was.length && from < now.length && was[from] === now[from])
		from++;
	let [a, b] = [was.length, now.length];
	while (a > from && b > from && was[a - 1] === now[b - 1]) {
		a--;
		b--;
	}
	if (a === from && b === from) return [];
	const [rows, columns] = [a - from, b - from];
	if (rows === 0 || columns === 0) return [{ was: [from, a], now: [from, b] }];
	if (rows * columns > STEPS)
		return betweenFixed(was, now, [from, a], [from, b]);
	/** How many are the same in the same order from here on, in both. */
	const same = Array.from(
		{ length: rows + 1 },
		() => new Uint32Array(columns + 1),
	);
	for (let i = rows - 1; i >= 0; i--)
		for (let j = columns - 1; j >= 0; j--)
			same[i][j] =
				was[from + i] === now[from + j]
					? same[i + 1][j + 1] + 1
					: Math.max(same[i + 1][j], same[i][j + 1]);
	const changes: Change[] = [];
	let [i, j] = [0, 0];
	while (i < rows || j < columns) {
		if (i < rows && j < columns && was[from + i] === now[from + j]) {
			i++;
			j++;
			continue;
		}
		const begun: [number, number] = [i, j];
		while (
			(i < rows || j < columns) &&
			!(i < rows && j < columns && was[from + i] === now[from + j])
		)
			if (j < columns && (i === rows || same[i][j + 1] >= same[i + 1][j])) j++;
			else i++;
		changes.push({
			was: [from + begun[0], from + i],
			now: [from + begun[1], from + j],
		});
	}
	return changes;
}

/** In a long list: what stands once in both, and in the same order, is the same one, and only what is between is gone through. */
function betweenFixed<T>(
	was: readonly T[],
	now: readonly T[],
	[from, a]: [number, number],
	[begins, b]: [number, number],
): Change[] {
	const onceIn = (all: readonly T[], from: number, to: number) => {
		const at = new Map<T, number>();
		for (let i = from; i < to; i++) at.set(all[i], at.has(all[i]) ? -1 : i);
		return at;
	};
	const [older, newer] = [onceIn(was, from, a), onceIn(now, begins, b)];
	const pairs = [...older].flatMap(([one, i]) => {
		const j = newer.get(one) ?? -1;
		return i >= 0 && j >= 0 ? [[i, j] as const] : [];
	});
	/** The longest of them that go up in both: for each length the pair that ends it lowest, and the one before each pair. */
	const ends: number[] = [];
	const before: (number | undefined)[] = [];
	for (const [n, [, j]] of pairs.entries()) {
		let [low, high] = [0, ends.length];
		while (low < high) {
			const middle = (low + high) >> 1;
			if (pairs[ends[middle]][1] < j) low = middle + 1;
			else high = middle;
		}
		before[n] = low > 0 ? ends[low - 1] : undefined;
		ends[low] = n;
	}
	const fixed: (readonly [number, number])[] = [];
	for (let n = ends.at(-1); n !== undefined; n = before[n])
		fixed.push(pairs[n]);
	fixed.reverse();
	if (fixed.length === 0) return [{ was: [from, a], now: [begins, b] }];
	const changes: Change[] = [];
	let [i, j] = [from, begins];
	for (const [nextI, nextJ] of [...fixed, [a, b] as const]) {
		for (const one of changesIn(was.slice(i, nextI), now.slice(j, nextJ))) {
			changes.push({
				was: [one.was[0] + i, one.was[1] + i],
				now: [one.now[0] + j, one.now[1] + j],
			});
		}
		[i, j] = [nextI + 1, nextJ + 1];
	}
	return changes;
}

/** Where one of them is now, by its number: undefined where it is another one now. */
export function nowAt(changes: readonly Change[], at: number) {
	const before = changes.filter(({ was }) => was[0] <= at);
	const last = before[before.length - 1];
	if (!last) return at;
	return at < last.was[1] ? undefined : at - last.was[1] + last.now[1];
}
/** The same, and where it is another one now, what stands in its place. */
export const nearAt = (changes: readonly Change[], at: number) =>
	nowAt(changes, at) ??
	changes.find(({ was: [from, to] }) => from <= at && at < to)?.now[0] ??
	at;

/**
 * What each is drawn by now: one that is there as it was keeps its own, and so do those in whose place as many others stand. What is
 * new has one that none had.
 */
export function keysAfter(
	changes: readonly Change[],
	keys: readonly number[],
): number[] {
	let next = keys.reduce((most, one) => Math.max(most, one), -1) + 1;
	let at = 0;
	const now = changes.flatMap(({ was: [from, to], now: [begins, ends] }) => {
		const before = keys.slice(at, from);
		at = to;
		const isForEach = to - from === ends - begins;
		const others = Array.from({ length: ends - begins }, (_, i) =>
			isForEach ? keys[from + i] : next++,
		);
		return [...before, ...others];
	});
	return [...now, ...keys.slice(at)];
}

/** Words that stand in a text, each with where it does. */
export const wordsIn = (text: string) =>
	[...text.matchAll(/\S+/g)].map((found) => ({
		word: found[0],
		from: found.index,
		to: found.index + found[0].length,
	}));
/**
 * Which of these words are new: first and last of each stretch. And before which of them some are gone, with nothing in their place:
 * before the one behind the last, where they stood at the end.
 */
export function newIn(was: readonly string[], now: readonly string[]) {
	const changes = changesIn(was, now).map(({ now }) => now);
	return {
		spans: changes.flatMap(([from, to]): [number, number][] =>
			to > from ? [[from, to - 1]] : [],
		),
		gaps: changes.flatMap(([from, to]) => (to > from ? [] : [from])),
	};
}
