// The keys that move the position cursor and select, the same in every view of a record (docs/design/workspace-interaction.md,
// section 1). What a view alone does with a key, such as panning a drawing, is its own.
import type { Range } from "./elements";
import {
	cleared,
	countOf,
	isSame,
	joined,
	movedTo,
	type Picked,
	picked,
	positionsIn,
	stretchedTo,
	taken,
	toggled,
	toggledParts,
} from "./selection";

/** What the keys need to know of the record. */
export type RecordFacts = {
	sequence: string;
	/** The base that this one is paired with. */
	partnerOf: (position: number) => number | undefined;
	/** The bases of the stem or loop that this one is in. */
	partOf: (position: number) => readonly Range[] | undefined;
	/** Nobody has given the record a secondary structure: there are no partners, stems and loops to go to. */
	whyUnknown?: string;
};
/** They go by the pairs. */
const BY_PAIRS = ["ArrowUp", "ArrowDown", "s", "S", "n", "N", "p", "P"];

/** What a key does: what is picked then, or why nothing is, in words. None where the key means nothing here. */
export type Pressed = { now: Picked } | { why: string } | undefined;

export function pressed(
	now: Picked,
	{ key, shiftKey }: { key: string; shiftKey: boolean },
	{ sequence, partnerOf, partOf, whyUnknown }: RecordFacts,
): Pressed {
	const [from, to] = now.cursor;
	const last = sequence.length;
	if (last === 0) return undefined;
	if (whyUnknown && BY_PAIRS.includes(key))
		return { why: `${whyUnknown}, so nothing is paired` };
	const baseAt = (position: number) => `${sequence[position - 1]}${position}`;
	const goes = (position: number): Pressed => {
		const at = Math.min(Math.max(position, 1), last);
		if (at === from && at === to && (at === 1 || at === last))
			return {
				why: `${baseAt(at)} is the ${at === 1 ? "first" : "last"} base`,
			};
		return { now: shiftKey ? stretchedTo(now, at) : movedTo(now, [at, at]) };
	};
	switch (key) {
		case "ArrowLeft":
			return goes(from - 1);
		case "ArrowRight":
			return goes(to + 1);
		case "PageUp":
			return goes(from - 10);
		case "PageDown":
			return goes(to + 10);
		case "Home":
			return goes(1);
		case "End":
			return goes(last);
		case "ArrowUp":
		case "ArrowDown": {
			const partner = partnerOf(from);
			return partner ? goes(partner) : { why: `${baseAt(from)} is not paired` };
		}
		case "Enter":
			return { now: picked(now.cursor) };
		case " ":
			return { now: toggled(now, now.cursor) };
		case "s":
		case "S": {
			const part = partOf(from);
			if (!part) return { why: `${baseAt(from)} is in no stem or loop` };
			if (shiftKey) return { now: toggledParts(now, part, now.cursor) };
			return isSame(part, now.ranges)
				? { why: "This stem or loop is selected already" }
				: { now: taken(now, part) };
		}
		case "n":
		case "N": {
			const isOne = (a: number, b: number) =>
				isSame(partOf(a) ?? [], partOf(b) ?? []);
			/** Where the run of neighbours begins that this base is in, all of them of one stem or loop. */
			const startOf = (position: number) => {
				let at = position;
				while (at > 1 && isOne(at - 1, position)) at--;
				return at;
			};
			if (shiftKey) {
				const start = startOf(from);
				if (start === from && start === 1)
					return { why: "This is the first stem or loop" };
				const at = start < from ? start : startOf(start - 1);
				return { now: movedTo(now, [at, at]) };
			}
			let next = to;
			while (next <= last && isOne(next, to)) next++;
			return next > last
				? { why: "This is the last stem or loop" }
				: { now: movedTo(now, [next, next]) };
		}
		case "p":
		case "P": {
			if (now.ranges.length === 0)
				return { why: "Select bases first: P adds their partners" };
			const partners = positionsIn(now.ranges).flatMap((position): Range[] => {
				const partner = partnerOf(position);
				return partner ? [[partner, partner]] : [];
			});
			const all = joined([...now.ranges, ...partners]);
			if (partners.length === 0)
				return { why: "None of the selected bases is paired" };
			return countOf(all) === countOf(now.ranges)
				? { why: "Their partners are selected already" }
				: { now: taken(now, all) };
		}
		case "Escape":
			return now.ranges.length > 0 ? { now: cleared(now) } : undefined;
		default:
			return undefined;
	}
}

export const everything = (
	now: Picked,
	{ sequence }: Pick<RecordFacts, "sequence">,
): Picked => taken(now, sequence ? [[1, sequence.length]] : []);
