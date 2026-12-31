// How a thing of the project is said among the agent's words: the same on the page (`Cited.tsx`) and where they are pasted
// (`saying.ts`). The words of a link are the agent's, and can name another thing than the one it leads to. That is said, and never
// left to be noticed. So the words are read for a name that is made as the thing's own is:
//
// - They have the name, also as one writes it in haste ("Fig. 2", "record RNA-3"): the chip takes its place, with the name that
//   Studio knows, and the rest of the words stays around it.
// - They have the name of another: "RNA-002" for RNA-003, "set-b/RNA-001" for the one in set-a, ":35-50" for 35–52. The chip has
//   what they say, and where they lead.
// - They have none, "the same hairpin": the chip stands behind them.
import { seen } from "../markdownCopy";
import type { Referable } from "./mentions";
import {
	against,
	GOES_ON,
	holds,
	IN_A_WORD,
	isOfMany,
	type Part,
	partsOf,
	placeBehind,
	placeIn,
	plain,
	saysMore,
} from "./named";
import type { PeekContent } from "./PeekCard";
import { type RefState, refLabel, refStateText } from "./RefChip";

export type Cited = Pick<Referable, "kind" | "range" | "within"> & {
	/** Left out for what is not there and has only a number. */
	name?: string;
	state: RefState;
	/** A base pair's two bases. */
	bases?: readonly [string, string];
	/** What tells it from others of its kind, for its small card. */
	facts?: PeekContent["facts"];
	/** The last position of a record. */
	length?: number;
	/** Where its file is. */
	path?: string;
};
/** What Studio knows of an address of the project's. */
export type Known = (uri: string) => Cited | undefined;

/** No name in a line of text is longer. Two that are long differ at their ends more than in the middle. */
const LONG = 36;
export const shortened = (name: string) =>
	name.length > LONG ? `${name.slice(0, 20)}…${name.slice(-14)}` : name;

/** Of the link, and not of what it names: "RNA-002 links to RNA-003" reads as if the two molecules did something. */
export const leadsElsewhere = (whole: string) => `the link says ${whole}`;

type Citing = {
	/** What stands around the chip, with its spaces. */
	before: string;
	after: string;
	/** All of the words stand before it. */
	isBehind?: boolean;
	label: string;
	/** The whole name of what it leads to. */
	whole: string;
	/** What it has to say of it. */
	is?: string;
	/** The words name another thing. */
	isOther?: boolean;
};

export function citing(said: string, to: string, cited: Cited): Citing {
	const words = seen(said);
	const { kind, name = words, range, within, bases } = cited;
	const pair = kind === "pair" ? (bases ?? []) : undefined;
	const state = refStateText(cited.state) ?? undefined;
	const wholeOf = (isApart = false) =>
		refLabel(isApart ? `${within}/${name}` : name, range, kind, bases);
	const chip = (more: Partial<Citing> & { isApart?: boolean } = {}): Citing => {
		const { isApart, isOther, ...rest } = more;
		const whole = wholeOf(isApart);
		const leads = isOther && leadsElsewhere(shortened(whole));
		return {
			before: "",
			after: "",
			whole,
			// What has no name is what the agent says, whole.
			label: cited.name === undefined ? whole : shortened(whole),
			is: [leads, state].filter(Boolean).join(", ") || undefined,
			isOther,
			...rest,
		};
	};
	// A structure in dots and brackets says something, and an arrow does not.
	if (words === to || !/[\p{L}\p{N}()[\]{}<>]/u.test(words)) return chip();

	// Compared are these, which have the same places.
	const text = plain(words);
	const known = plain(name);
	const parts = partsOf(text);
	const its = partsOf(known);
	const set = partsOf(plain(within ?? ""));
	const own = partsOf(`Dataset-${/\/dataset\/(\d+)/.exec(to)?.[1]}`);
	const isBegun = (words: readonly Part[], of: readonly Part[]) =>
		words.every(({ text }, n) => text === of[n]?.text);
	// The signs that the name itself begins and ends with.
	const opens = known.slice(0, its[0]?.from);
	const closes = known.slice(its[its.length - 1]?.to);
	const isPart = holds(known, text);
	const found = parts
		.flatMap((_, at) => {
			const one = against(text, parts, at, known, its);
			if (!one) return [];
			let { isSame } = one;
			let { from } = parts[at];
			let { to: end } = parts[at + one.n - 1];
			if (IN_A_WORD.test(text.slice(Math.max(0, from - 2), from))) return [];
			if (text.slice(0, from).endsWith(opens)) from -= opens.length;
			if (one.isWhole && text.startsWith(closes, end)) end += closes.length;
			/** Where the agent says which of two it means, the chip does. */
			let isApart = false;
			const slash = /\s?\/\s?$/.exec(text.slice(Math.max(0, from - 3), from));
			const front = slash ? text.slice(0, from - slash[0].length) : "";
			if (within && /\S$/.test(front)) {
				const before = parts.slice(0, at);
				const last = before.slice(-set.length);
				const begins = front.search(/\S+$/);
				const inFront = before.filter(({ from }) => from >= begins);
				const isSet = last.length === set.length && isBegun(last, set);
				const all = isSet ? last : inFront;
				// "RNA-002/RNA-003" and "records/RNA-003" name no dataset.
				if (
					isSet ||
					(all.length > 0 &&
						saysMore(front.slice(begins)) &&
						!against(text, all, 0, known, its))
				) {
					from = all[0].from;
					isApart = true;
					isSame &&= isSet || isBegun(all, set) || isBegun(all, own);
				}
			}
			const behind =
				range === undefined
					? undefined
					: placeBehind(text.slice(end), range, pair);
			// No place is said in more letters.
			const near = Math.max(0, from - 60);
			const ahead =
				range === undefined || behind
					? undefined
					: placeIn(text.slice(near, from), range, pair, true);
			if (behind) end += behind.end;
			if (ahead) from = near + ahead.from;
			const place = behind ?? ahead;
			if (place) isSame &&= place.isIts;
			if (pair)
				end += /^ (?:base )?pair\b/i.exec(text.slice(end))?.[0].length ?? 0;
			const rest = text.slice(end);
			// "RNA-3-2" is not RNA-3. A part of a name is one where it is long, or where the words say nothing else: "set1 and set2" does not speak
			// of set1_rna5.
			if (isSame && one.isWhole && !place && /^(?:_|[-.]?\p{Nd})/u.test(rest))
				return [];
			if (isSame && !one.isWhole && GOES_ON.test(rest)) return [];
			if (
				(one.isWhole ? !one.hasWord : name.length <= LONG) &&
				saysMore(`${text.slice(0, from)} ${rest}`)
			)
				return [];
			// "Figures 3 and 4", or a part of a name that has both, is not certainly another.
			if (!isSame && !place && (isOfMany(rest) || isPart)) return [];
			if (!isSame) end += GOES_ON.exec(rest)?.[0].length ?? 0;
			return { ...one, isSame, from, end, isApart, hasPlace: Boolean(place) };
		})
		.sort(
			(a, b) =>
				Number(b.isSame) - Number(a.isSame) ||
				Number(b.hasPlace) - Number(a.hasPlace) ||
				b.n - a.n,
		)
		.at(0);
	if (found) {
		const { isSame, isWhole, isApart, from, end } = found;
		const called = words.slice(from, end);
		const isEnough =
			!range &&
			!isWhole &&
			name.length > LONG &&
			known.toLowerCase().startsWith(plain(called).toLowerCase());
		return chip({
			isApart,
			before: words.slice(0, from),
			after: words.slice(end),
			isOther: !isSame,
			...(!isSame && { label: called }),
			...(isEnough && { label: `${called}…` }),
		});
	}
	const place = range && placeIn(text, range, pair);
	if (place)
		return chip({
			before: words.slice(0, place.from),
			after: words.slice(place.end),
			isOther: !place.isIts,
			...(!place.isIts && { label: words.slice(place.from, place.end) }),
		});
	for (const isApart of within ? [false, true] : [false])
		if (holds(plain(wholeOf(isApart)), text)) return chip({ isApart });
	return chip({ before: `${words} `, isBehind: true });
}
