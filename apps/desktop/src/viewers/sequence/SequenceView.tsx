// The sequence viewer: the records of a file under each other, and one by itself as it is read. What it can do is in
// `docs/design/design-system.md`, section 6.
import { LoaderCircle, ZoomIn, ZoomOut } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useEffectEvent,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { useDelayedFlag } from "@/design-system/components/useDelayedFlag";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { Back } from "../array/ArrayView";
import { CopyTool, useCopying } from "../copying";
import { Finder, type Offer } from "../Finder";
import { SOON } from "../reading";
import { SWITCH, Tool } from "../structure/Tool";
import { type Hand, Letters, type Stand, type Way } from "./Letters";
import {
	boxOf,
	columnsOf,
	type Entry,
	type FindInSequences,
	fastaOf,
	type Hit,
	isCaret,
	isDouble,
	isSameTurned,
	isUnknown,
	type Kind,
	type Lay,
	LONGEST,
	many,
	motifOf,
	NONE,
	number,
	ofNumbered,
	type Place,
	pastedAs,
	placeOf,
	places,
	type ReadSequences,
	records,
	runsOf,
	type SequencePage,
	sizeOf,
	sumOf,
	type Taken,
	turned,
	type Unit,
	unitOf,
} from "./sequence";
import { ACROSS, type Known, ROWS, Sheet } from "./sheet";
import { type Looked, type Next, RESTS, type Stands, useHits } from "./useHits";

/** So many letters are copied at once. */
const MOST = 5_000_000;
/** Of so many the share of G and C is told: one answer holds them. */
const COUNTED = 1_000_000;
/** Of so many records it is counted how many letters a block of them has: each answer has a thousand. */
const ROWS_COUNTED = 100_000;
/** So many letters can words have that are looked for in names. */
const WORDS = 200;
/** So many names come with an answer, and so many are looked through for the one that is called so. */
const NAMES = 1000;
const MOST_NAMES = 20_000;
/** Once nobody has typed for so long, it is told what came of it, in ms. */
const REST = 500;
/** So many letters of what is written behind a name are spoken. */
const HEARD = 120;
/** So many others are offered by their names. */
const OFFERED = 3;

/** Where somebody is in the file, and what they look for. */
export type Where = {
	words?: string;
	chosen?: Chosen;
	/** Both strands are looked through, where somebody has chosen that. */
	isBoth?: boolean;
	stand?: Stand;
	/** One record by itself, and the same of it. */
	open?: { nth: number; name: string } & Omit<Where, "open">;
};
/** What can be letters and a name was chosen to be this, or it is a name since the letters are nowhere. */
type Chosen = "letters" | "names" | "not letters";
/** Of one pane: what is taken in it belongs to the records that it has. */
type Held = { sheet: Sheet; taken: Taken };

export function SequenceView({
	name,
	first,
	read,
	find,
	where,
	title,
	onTell,
	onSay,
}: {
	name: string;
	first: SequencePage;
	read: ReadSequences;
	find: FindInSequences;
	where: RefObject<Where>;
	title?: ReactNode;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const { letters: kind } = first;
	const sheet = useMemo(() => {
		const all = new Sheet(first.total, first.longest, read);
		all.takes(first, 0);
		return all;
	}, [first, read]);
	const isOne = first.records === 1;
	const [opened, setOpened] = useState<Known | undefined>(
		isOne ? first.rows[0] : undefined,
	);
	const [held, setHeld] = useState<Held>();
	const named = useRef<Named>(undefined);
	const [inside, setInside] = useState<Taken>();
	/** Somebody comes from one of them, and has the keys. */
	const isBack = useRef(false);
	const [way, setWay] = useState<Way>();
	/** What was taken in it as it was opened. */
	const begun = useRef<Taken>(undefined);
	/** The list that it was opened from, and its row there. */
	const begunIn = useRef<{ sheet: Sheet; row: number }>(undefined);
	// In another version of the file the same record is opened again, where it is still there.
	useEffect(() => {
		const was = where.current.open;
		if (isOne || !was) return;
		let isLate = false;
		read({ from: was.nth - 1, limit: 1, left: 0, across: 0 }).then(
			async ({ rows: [entry] }) => {
				// Others can have come before it.
				const known =
					entry?.name === was.name || !was.name
						? entry
						: (await calledSo(read, was.name)).known;
				// Who has opened another one meanwhile stays there.
				if (isLate || where.current.open !== was) return;
				const isThere = known?.name === was.name;
				const open = isThere ? { ...was, nth: known.nth } : undefined;
				where.current = { ...where.current, open };
				if (isThere) setOpened(known);
			},
			// Then all of them are shown.
			() => {},
		);
		return () => {
			isLate = true;
		};
	}, [read, where, isOne]);
	const opens = (
		known: Known,
		taken?: Taken,
		words?: string,
		list?: { sheet: Sheet; row: number },
	) => {
		sheet.knows(known.nth - 1, known);
		begunIn.current = list;
		const { isBoth } = where.current;
		where.current.open = { nth: known.nth, name: known.name, words, isBoth };
		begun.current = taken;
		setInside(taken);
		setOpened(known);
	};
	const own = useMemo(
		() => opened && (isOne ? sheet : sheet.only(opened.nth - 1)),
		[opened, sheet, isOne],
	);
	const shared = {
		name,
		kind,
		unit: unitOf(kind, first.longest),
		isDouble: isDouble(kind, first.longest),
		read,
		find,
		title,
		onTell,
		onSay,
		sheet,
		isAligned: first.aligned,
	};
	if (opened && own)
		return (
			<One
				key={opened.nth}
				{...shared}
				sheet={own}
				record={opened}
				where={where}
				taken={inside}
				onTakes={setInside}
				begun={begun}
				onOther={isOne ? undefined : opens}
				onBack={
					isOne
						? undefined
						: () => {
								// What was taken in it is still taken, and in sight. Who took nothing comes back to where they were.
								const list = begunIn.current ?? { sheet, row: opened.nth - 1 };
								const there = (place: Place) => ({ ...place, row: list.row });
								if (inside && inside !== begun.current)
									setHeld({
										sheet: list.sheet,
										taken: {
											...inside,
											from: there(inside.from),
											to: there(inside.to),
										},
									});
								where.current.open = undefined;
								isBack.current = true;
								setOpened(undefined);
							}
				}
			/>
		);
	return (
		<All
			{...shared}
			first={first}
			where={where}
			held={held}
			onHolds={setHeld}
			lately={named}
			onOpens={opens}
			isBack={isBack}
			way={way}
			onWay={setWay}
		/>
	);
}

type Shared = {
	name: string;
	kind: Kind;
	unit: Unit;
	/** There is another strand, most likely. */
	isDouble: boolean;
	isAligned: boolean;
	/** Of all records of the file, in their order. */
	sheet: Sheet;
	read: ReadSequences;
	find: FindInSequences;
	where: RefObject<Where>;
	title?: ReactNode;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
};

// ---- All records ----
/** Those that have what somebody typed in their name, or in what is written behind it. */
type Named = {
	of: string;
	page: SequencePage;
	sheet: Sheet;
	/** Where somebody left them. */
	stand: { current: Stand | undefined };
};
/** Those that are named so, once nobody has typed for a moment. */
function useNamed(
	typed: string | undefined,
	read: ReadSequences,
	onSay: (why: string) => void,
	lately: RefObject<Named | undefined>,
	/** More names, and none of their letters. */
	isOnlyNames = false,
) {
	const [named, setNamed] = useState(lately.current);
	useEffect(() => {
		if (!typed || typed.length > WORDS) return setNamed(undefined);
		// Who comes back to them finds them as they were.
		if (lately.current?.of === typed) return setNamed(lately.current);
		let isLate = false;
		const timer = setTimeout(
			() =>
				read({
					from: 0,
					limit: isOnlyNames ? NAMES : ROWS,
					left: 0,
					across: isOnlyNames ? 0 : ACROSS,
					find: typed,
				}).then(
					(page) => {
						if (isLate) return;
						const sheet = new Sheet(page.total, page.longest, (asked) =>
							read({ ...asked, find: typed }),
						);
						if (!isOnlyNames) sheet.takes(page, 0);
						const stand = { current: undefined };
						lately.current = { of: typed, page, sheet, stand };
						setNamed(lately.current);
					},
					(error: Error) => !isLate && onSay(error.message),
				),
			RESTS,
		);
		return () => {
			isLate = true;
			clearTimeout(timer);
		};
	}, [typed, read, onSay, lately, isOnlyNames]);
	return named;
}
/** The place that is written: "17:2000" is one in the record "17", where there is that one, and nothing before that is known. */
function useWritten(
	words: string,
	read: ReadSequences,
	onSay: (why: string) => void,
	/** Nobody can go from one record to another. */
	isAlone = false,
) {
	const typed = words.trim();
	const numbered = isAlone ? undefined : ofNumbered(typed);
	const lately = useRef<Named>(undefined);
	const named = useNamed(numbered?.name, read, onSay, lately, true);
	const isKnown = !numbered || named?.of === numbered.name;
	const isNamed =
		isKnown &&
		named?.page.rows.some(({ name }) => name === numbered?.name) === true;
	const place = numbered && isNamed ? numbered : placeOf(typed);
	return { place: isKnown ? place : undefined, isPlaceKnown: isKnown };
}
/**
 * Where the letters of an aligned record stand that are called "name/35-52". It is read in parts up to there, as long as somebody wants
 * to know; where it ends before, that is said with the number of its letters.
 */
const ownOf = async (
	read: ReadSequences,
	{ nth, name, length }: Known,
	{ from, to }: { from: number; to: number },
	{
		unit,
		isLeft,
		onSay,
	}: { unit: Unit; isLeft: () => boolean; onSay: (why: string) => void },
) => {
	let all = NONE;
	while (all.columns < length && all.letters < to) {
		const left = all.columns;
		const across = Math.min(length - left, COUNTED);
		const { rows } = await read({ from: nth - 1, limit: 1, left, across });
		if (isLeft()) return undefined;
		if (!rows[0]?.sequence) throw new Error("These letters could not be read.");
		all = columnsOf(rows[0].sequence, from, to, all);
	}
	if (all.letters < to)
		onSay(`${name || "This sequence"} has ${many(all.letters, unit)}.`);
	return all.from ? all : undefined;
};
/** The record that is called so, or the only one that has it in its name; and how many have it, where that says nothing. */
async function calledSo(read: ReadSequences, name: string) {
	const word = name.toLowerCase();
	let [only, n]: [Known | undefined, number] = [undefined, 0];
	/** "u6", where "U6" was meant: unless there is that one too. */
	let near: Known | undefined;
	for (let from = 0; ; ) {
		const page = await read({
			from,
			limit: NAMES,
			left: 0,
			across: 0,
			find: name.slice(0, WORDS),
		});
		for (const entry of page.rows) {
			const own = entry.name.toLowerCase();
			if (entry.name === name) return { known: entry, n: 1 };
			if (own === word) near ??= entry;
			if (own.includes(word)) [only, n] = [entry, n + 1];
		}
		from += page.rows.length;
		if (near && (from >= page.total || from >= MOST_NAMES))
			return { known: near, n: 1 };
		if (page.rows.length === 0 || from >= page.total)
			return { known: n === 1 ? only : undefined, n };
		if (from >= MOST_NAMES) return { n: page.named ?? n };
	}
}

function All({
	name,
	kind,
	unit,
	isDouble,
	sheet: whole,
	read,
	find,
	where,
	title,
	onTell,
	onSay,
	isAligned,
	first,
	held,
	onHolds,
	lately,
	onOpens,
	isBack,
	way,
	onWay,
}: Shared & {
	first: SequencePage;
	held: Held | undefined;
	onHolds: (held: Held | undefined) => void;
	/** The names that were looked for last. */
	lately: RefObject<Named | undefined>;
	onOpens: (
		known: Known,
		taken?: Taken,
		words?: string,
		list?: { sheet: Sheet; row: number },
	) => void;
	isBack: RefObject<boolean>;
	way: Way | undefined;
	onWay: (way: Way | undefined) => void;
}) {
	const hand = useRef<Hand>(null);
	const keys = useRef(false);
	const field = useRef<HTMLInputElement>(null);
	const [words, setWords] = useState(where.current.words ?? "");
	const typed = words.trim();
	useEffect(() => {
		if (isBack.current) hand.current?.focus();
		isBack.current = false;
	}, [isBack]);
	const [chosen, setChosen] = useState(where.current.chosen);
	const chooses = (chosen: Chosen | undefined) => {
		where.current.chosen = chosen;
		setChosen(chosen);
	};
	const writes = (words: string) => {
		where.current.words = words;
		setWords(words);
		chooses(undefined);
	};

	// ---- What the words mean ----
	const motif = motifOf(typed, kind);
	const { place, isPlaceKnown } = useWritten(typed, read, onSay);
	const named = useNamed(typed, read, onSay, lately);
	/** Enter came before what it is for. */
	const isHurried = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: for other words it was not meant
	useEffect(() => {
		isHurried.current = false;
	}, [typed]);
	const names = named?.of === typed ? named : undefined;
	const isNamed = (names?.page.total ?? 0) > 0;
	/** In the names themselves, and not only behind them. */
	const isOwnName =
		names !== undefined && (names.page.named ?? names.page.total) > 0;
	// "GGACU" is a motif. "chrM" and "HBA" could be one, as "Hfq" could be of a protein: there a name that has it comes first.
	const isLetters =
		motif !== undefined &&
		(kind === "rna" || kind === "dna") &&
		(/^[ACGUT]+$/.test(motif) || isUnknown(motif, kind));
	const isWordy = typed.length > WORDS;
	const isMotif =
		motif !== undefined &&
		(chosen
			? chosen === "letters"
			: // No name is as long as that.
				isLetters || isWordy || (names !== undefined && !isOwnName));
	const isTooLong = motif !== undefined && motif.length > LONGEST;

	// ---- Where a place is ----
	/** The record that somebody is in, or all of those that they have taken. */
	const ofHeld = useMemo(() => {
		if (!held || held.sheet === whole) return held?.taken;
		// One of a list of names is the same record among all of them.
		const { from, to, isWhole, isTurned } = held.taken;
		const runs = runsOf(held.taken, {
			rows: held.sheet.rows,
			length: held.sheet.longest,
		});
		const own = held.sheet.known(runs[0][0]);
		if (sizeOf(runs) !== 1 || !own) return undefined;
		const there = ({ column }: Place) => ({ row: own.nth - 1, column });
		return { from: there(from), to: there(to), isWhole, isTurned };
	}, [held, whole]);
	const inHeld =
		ofHeld && boxOf(ofHeld, { rows: whole.rows, length: whole.longest }).top;
	const isMany =
		ofHeld !== undefined &&
		sizeOf(runsOf(ofHeld, { rows: whole.rows, length: whole.longest })) > 1;
	const longest =
		(inHeld !== undefined && !isMany && whole.known(inHeld)?.length) ||
		first.longest;
	const isNumber = place !== undefined && !place.name;
	const isPlace =
		place !== undefined &&
		!chosen &&
		(isNumber
			? place.from <= longest &&
				!typed.startsWith("0") &&
				!names?.page.rows.some(({ name }) => name === typed)
			: !isOwnName);
	/** While the next ones are on their way those before them stay. */
	const filtered = typed && !isMotif && !isPlace ? named : undefined;
	const sheet = filtered?.sheet ?? whole;
	const [isBoth, setsBoth] = useState(where.current.isBoth ?? isDouble);
	const setBoth = (isBoth: boolean) => {
		where.current.isBoth = isBoth;
		setsBoth(isBoth);
	};
	const looked = useMemo(
		(): Looked | undefined =>
			isMotif && motif && !isTooLong ? { motif, isBoth } : undefined,
		[isMotif, motif, isTooLong, isBoth],
	);

	// ---- What is taken ----
	const taken =
		held?.sheet === sheet ? held.taken : sheet === whole ? ofHeld : undefined;

	// ---- Where it is found ----
	const nthOf = (row: number) => sheet.known(row)?.nth ?? row + 1;
	const { onTakes, taking, leads, ...finds } = useSteps({
		looked,
		kind,
		find,
		read,
		sheet: whole,
		taken,
		onTakes: (taken) => {
			// It is the same record among all of them, and how long it is is known there too.
			const own = taken && sheet.known(taken.to.row);
			if (own) whole.knows(own.nth - 1, own);
			onHolds(taken && { sheet, taken });
		},
		nthOf,
		hand,
		onTell,
		onSay,
	});
	// What is nowhere in the letters, and in a name, is meant as the name.
	const isNowhere = finds.found?.isAll === true && !finds.found.hits.length;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once that is known
	useEffect(() => {
		if (looked && isNowhere && isNamed && !chosen) chooses("not letters");
	}, [looked, isNowhere, isNamed, chosen]);
	const isListed = filtered !== undefined && filtered === names;
	const tellsNames = useEffectEvent(() =>
		onTell(
			isNamed ? `${records(filtered?.page.total ?? 0)} found` : "None found",
		),
	);
	useEffect(() => {
		if (!isListed) return;
		const timer = setTimeout(() => tellsNames(), REST);
		return () => clearTimeout(timer);
	}, [isListed]);
	/** Somebody is led to a place: the pane shows it once it has these records again. */
	const [led, setLed] = useState<Taken>();
	useEffect(() => {
		if (!led) return;
		hand.current?.focus();
		hand.current?.goesTo(led);
	}, [led]);
	const goes = async () => {
		if (!place) return;
		const { name, from, to } = place;
		const nth = taking.current;
		/** They have written something else since, or taken it. */
		const isLeft = () =>
			(where.current.words ?? "") !== words || taking.current !== nth;
		const between = (length: number, row: number, other = row) => ({
			from: { row, column: from - 1 },
			to: { row: other, column: Math.min(to, length) - 1 },
		});
		if (!name && ofHeld && isMany) {
			if (to > first.longest) saysLongest();
			if (from > first.longest) return;
			writes("");
			return setLed({
				...between(first.longest, ofHeld.from.row, ofHeld.to.row),
				runs: ofHeld.runs,
				isThrough:
					ofHeld.isThrough ||
					sizeOf(runsOf(ofHeld, { rows: whole.rows, length: 1 })) ===
						whole.rows ||
					undefined,
			});
		}
		const inRow = inHeld ?? hand.current?.first().row ?? 0;
		let known = whole.known(inRow);
		// Where nobody is in one, it is the first one in sight that has such a place.
		for (let i = 1; !ofHeld && i < ROWS && (known?.length ?? 0) < from; i++)
			known = whole.known(inRow + i) ?? known;
		if (name) {
			const called = await calledSo(read, name);
			if (isLeft()) return;
			known = called.known;
			if (!known)
				return onSay(
					called.n === 0
						? `No sequence is named “${name}”.`
						: `${records(called.n)} have “${name}” in their names.`,
				);
		}
		// Somebody is in one that has not come yet.
		known ??= (await read({ from: inRow, limit: 1, left: 0, across: 0 }))
			.rows[0];
		if (!known || isLeft()) return;
		const saysEnd = ({ name, nth, length }: Known) =>
			onSay(
				`${name || `Sequence ${number(nth)}`} has ${places(length, unit, isAligned)}.`,
			);
		const row = known.nth - 1;
		whole.knows(row, known);
		if (isAligned && place.isOwn) {
			const how = { unit, isLeft, onSay };
			const columns = await ownOf(read, known, place, how);
			if (!columns) return;
			writes("");
			return setLed({
				from: { row, column: columns.from - 1 },
				to: { row, column: columns.to - 1 },
			});
		}
		if (from > known.length) return saysEnd(known);
		writes("");
		setLed(between(known.length, row));
		if (to > known.length) saysEnd(known);
	};
	const saysLongest = () =>
		onSay(`The longest has ${places(first.longest, unit, isAligned)}.`);
	const says = (error: Error) => onSay(error.message);
	const enters = () => {
		const from = taken?.to ?? { row: 0, column: 0 };
		if (sheet.rows === 0) return;
		hand.current?.focus();
		hand.current?.goesTo({ from, to: from });
	};
	const isMissed =
		!isPlaceKnown ||
		(Boolean(typed) && !looked && !isPlace && !names && !isWordy);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once the names are here
	useEffect(() => {
		if (!names || !isPlaceKnown || !isHurried.current) return;
		isHurried.current = false;
		onEnter(1);
	}, [names, isPlaceKnown]);
	const onEnter = (way: 1 | -1) => {
		if (isTooLong) onSay(tooLong(motif));
		else if (looked) finds.steps(way);
		else if (isMissed) isHurried.current = true;
		else if (isPlace) void goes().catch(says);
		else if (isWordy)
			onSay(
				`Up to ${number(WORDS)} letters can be looked for in names, and these are ${number(typed.length)}.`,
			);
		else if (names && !isNamed) onTell(isNumber ? only : "None found");
		else if (typed) enters();
	};
	const offers: Offer[] = [];
	if (place && (isNumber ? place.from <= longest : true))
		offers.push({
			label: goesText(place, {
				end: isNumber ? longest : undefined,
				isAligned,
			}),
			onPress: () => void goes().catch(says),
		});
	if (names && isNamed && (isMotif || isPlace))
		offers.push({
			label: `${records(names.page.total)} with “${typed}”`,
			onPress: () => chooses("names"),
		});
	if (motif && !isMotif && names && !isTooLong && chosen !== "not letters")
		offers.push({
			label: `Find ${short(motif)} in the letters`,
			onPress: () => chooses("letters"),
		});
	if (finds.others)
		offers.push({
			label: othersText(finds.others),
			onPress: () => setBoth(true),
		});
	const countOf = () => {
		if (isTooLong) return "Too long";
		if (looked) return <Count {...finds} isList />;
		if (isPlace) return isNumber && place.to > longest ? only : undefined;
		if (isWordy) return "Too long";
		if (!names) return undefined;
		if (isNamed) return number(names.page.total);
		return isNumber ? only : "None";
	};
	const only = `Only ${places(longest, unit, isAligned)}`;

	// ---- One of them ----
	const isLong = first.longest > 0;
	const opens = (place: Place, isName: boolean) => {
		const known = sheet.known(place.row);
		if (!known) return;
		if (known.length === 0)
			return onSay(
				`${known.name || `Sequence ${number(known.nth)}`} has no letters.`,
			);
		const row = known.nth - 1;
		const there = (place: Place) => ({ ...place, row });
		const isIn =
			taken &&
			!taken.isThrough &&
			taken.from.row === place.row &&
			taken.to.row === place.row;
		onOpens(
			known,
			isName
				? undefined
				: isIn
					? {
							from: there(taken.from),
							to: there(taken.to),
							isTurned: taken.isTurned,
						}
					: { from: there(place), to: there(place) },
			looked && typed,
			{ sheet, row: place.row },
		);
	};
	return (
		<Frame
			label={`${name}, ${records(sheet.rows)}${filtered ? ` with “${filtered.of}”` : ""}`}
			{...{ hand, kind, unit, sheet, taken, title, onTell, onSay }}
			{...{ isAligned, onTakes }}
			shortest={(filtered?.page ?? first).shortest}
			onStep={looked && finds.steps}
			onField={() => selects(field)}
			all={{
				size: records(sheet.rows),
				letters: filtered ? undefined : first.sum,
			}}
			lay={{
				isWrapped: false,
				rows: sheet.rows,
				columns: sheet.longest,
				length: isLong ? sheet.longest : 0,
			}}
			pane={(more) => (
				<Letters
					// Another list of them begins at its beginning, and all of them where somebody left them.
					key={filtered?.of ?? ""}
					hand={hand}
					keys={keys}
					stand={filtered?.stand ?? standOf(where.current)}
					sheet={sheet}
					kind={kind}
					hasLengths={first.shortest !== first.longest}
					hasBrackets={first.rows.some(({ folded }) => folded)}
					hasAbout={
						filtered !== undefined &&
						(filtered.page.named ?? filtered.page.total) < filtered.page.total
					}
					looked={looked}
					here={looked && taken}
					hits={finds.found?.isAll ? finds.found.hits : undefined}
					onHit={(i) => finds.found && leads({ hit: finds.found.hits[i], i })}
					taken={taken}
					onTakes={onTakes}
					way={filtered ? undefined : way}
					onWay={filtered ? undefined : onWay}
					onOpens={opens}
					onField={() => selects(field)}
					{...more}
				/>
			)}
		>
			<Finder
				field={field}
				where={records(first.records)}
				words={words}
				onWords={writes}
				isLong
				clears="Clear"
				count={countOf()}
				more={
					looked &&
					hasStrands(kind) && <Strands isBoth={isBoth} onBoth={setBoth} />
				}
				pastes={pastedAs}
				offers={offers}
				onStep={looked && finds.steps}
				onEscape={() => {
					// Who only looked at some of them comes back to all where they left them.
					flushSync(() => writes(""));
					hand.current?.focus();
					return true;
				}}
				onEnter={onEnter}
				onDown={() => hand.current?.focus()}
			/>
		</Frame>
	);
}

// ---- One record ----
function One({
	name,
	kind,
	unit,
	isDouble,
	sheet,
	record,
	read,
	find,
	where,
	title,
	isAligned,
	taken,
	onTakes,
	begun,
	onOther,
	onBack,
	onTell,
	onSay,
}: Shared & {
	record: Known;
	taken: Taken | undefined;
	onTakes: (taken: Taken | undefined) => void;
	/** What was taken as it was opened. */
	begun: RefObject<Taken | undefined>;
	/** Another one of the file, at this place. */
	onOther?: (known: Known, taken?: Taken) => void;
	onBack?: () => void;
}) {
	const row = record.nth - 1;
	const own = where.current.open ?? where.current;
	const hand = useRef<Hand>(null);
	const field = useRef<HTMLInputElement>(null);
	const [words, setWords] = useState(own.words ?? "");
	const writes = (words: string) => {
		own.words = words;
		setWords(words);
	};
	const motif = motifOf(words, kind);
	const isTooLong = motif !== undefined && motif.length > LONGEST;
	const { place: written, isPlaceKnown } = useWritten(
		words,
		read,
		onSay,
		!onOther,
	);
	const [isBoth, setsBoth] = useState(own.isBoth ?? isDouble);
	const setBoth = (isBoth: boolean) => {
		own.isBoth = isBoth;
		setsBoth(isBoth);
	};
	const { nth } = record;
	const looked = useMemo(
		(): Looked | undefined =>
			motif && !isTooLong ? { motif, isBoth, nth } : undefined,
		[motif, isTooLong, isBoth, nth],
	);
	const [way, setWay] = useState<Way>();
	const {
		onTakes: takes,
		taking,
		leads,
		...finds
	} = useSteps({
		looked,
		kind,
		find,
		read,
		sheet,
		taken,
		onTakes: (taken) => {
			if (isOpening.current) begun.current = taken;
			onTakes(taken);
		},
		nthOf: () => nth,
		hand,
		onTell,
		onSay,
	});
	// ---- Another one of them ----
	const typed = words.trim();
	const isNowhere =
		!looked || (finds.found?.isAll === true && !finds.found.hits.length);
	/** It has these words, in its name or behind it. */
	const isThis = `${record.name} ${record.about}`
		.toLowerCase()
		.includes(typed.toLowerCase());
	const isCalled = (name: string, { name: own }: Known = record) =>
		own.toLowerCase() === name.toLowerCase();
	const isHad = (name: string, { name: own }: Known = record) =>
		own.toLowerCase().includes(name.toLowerCase());
	const isSure =
		!written?.name ||
		isCalled(written.name) ||
		(!onOther && isHad(written.name));
	const word =
		onOther && isNowhere && !(written && isSure) && !isCalled(typed)
			? (written?.name ?? typed)
			: "";
	const lately = useRef<Named>(undefined);
	const named = useNamed(word, read, onSay, lately, true);
	/** "chr1:100-200" and "HLA-A*01:09" are names too, as other programs write them: then the whole of it is meant. */
	const wholly = word && written?.name ? typed : "";
	const latelyWhole = useRef<Named>(undefined);
	const whole = useNamed(wholly, read, onSay, latelyWhole, true);
	const isKnown =
		isPlaceKnown &&
		(!word || named?.of === word) &&
		(!wholly || whole?.of === wholly);
	const wholeOnes = (
		wholly && whole?.of === wholly ? whole.page.rows : []
	).filter((entry) => entry.nth !== nth && isCalled(wholly, entry));
	const page = word && isKnown ? named?.page : undefined;
	const namesakes = (page?.rows ?? []).filter(
		(entry) => entry.nth !== nth && isHad(word, entry),
	);
	const called = namesakes.filter((entry) => isCalled(word, entry));
	const reaches = ({ length }: Known) => length >= (written?.from ?? 0);
	// "chr1" is in "chr10" too: only where no other one is called so it is this one that is meant.
	const isMeant =
		written?.name !== undefined &&
		page !== undefined &&
		page.total <= page.rows.length &&
		isHad(written.name) &&
		called.length === 0 &&
		wholeOnes.length === 0;
	const isOwn = isSure || isMeant;
	/** They have written something else since, or taken it, or have left. */
	const leaves = () => {
		const nth = taking.current;
		return () =>
			own.words !== words ||
			where.current.open !== own ||
			taking.current !== nth;
	};
	/** Its columns, where its letters are counted; and that there are not as many is said. */
	const standsIn = async (
		of: Known,
		at: NonNullable<ReturnType<typeof placeOf>>,
		isLeft: () => boolean,
	) =>
		!isAligned || !at.isOwn
			? { from: at.from, to: Math.min(at.to, of.length) }
			: ownOf(read, of, at, { unit, isLeft, onSay });
	const isBeyond = isOwn && (written?.to ?? 0) > record.length;
	const place =
		isOwn && (written?.from ?? 0) <= record.length ? written : undefined;
	/** It is called so, and ends before the place. */
	const ending = called.length > 0 && !called.some(reaches) && called[0];
	const leadsTo = (
		wholeOnes.length
			? wholeOnes
			: (called.length ? called : isThis || isMeant ? [] : namesakes).filter(
					reaches,
				)
	)
		.slice(0, OFFERED)
		.map((known, _, all) => {
			const row = known.nth - 1;
			// Two can have the same name.
			const isOnly = all.every(
				({ nth, name }) => nth === known.nth || name !== known.name,
			);
			const name = isOnly
				? known.name
				: `${known.name} (sequence ${number(known.nth)})`;
			const at = wholeOnes.length ? undefined : written;
			const goes = async () => {
				const of = at && (await standsIn(known, at, leaves()));
				if (at && !of) return;
				onOther?.(
					known,
					of && {
						from: { row, column: of.from - 1 },
						to: { row, column: of.to - 1 },
					},
				);
			};
			return {
				label: at
					? goesText({ ...at, name }, { end: known.length, isAligned })
					: `Go to ${name}`,
				onPress: () =>
					void goes().catch((error: Error) => onSay(error.message)),
			};
		});
	const isNothing =
		typed.length > 1 &&
		!looked &&
		!place &&
		!isBeyond &&
		!isThis &&
		!ending &&
		isKnown &&
		leadsTo.length === 0;
	const goes = async () => {
		if (!place) return;
		if (isBeyond) saysLength();
		const columns = await standsIn(record, place, leaves());
		if (!columns) return;
		hand.current?.focus();
		hand.current?.goesTo({
			from: { row, column: columns.from - 1 },
			to: { row, column: columns.to - 1 },
		});
	};
	const length = useLength({ sheet, row, kind, isAligned });
	/** Nothing until it is known: an alignment has more columns than that. */
	const long = length === undefined ? undefined : many(length, unit);
	const reach = (of: Known) => places(of.length, unit, isAligned);
	const saysLength = (of: Known = record) =>
		onSay(`${of.name || "This sequence"} has ${reach(of)}.`);
	/** Enter came before it was known which record is meant. */
	const isHurried = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: for other words it was not meant
	useEffect(() => {
		isHurried.current = false;
	}, [typed]);
	const onEnter = (way: 1 | -1) => {
		if (isTooLong) onSay(tooLong(motif));
		else if (leadsTo.length === 1) leadsTo[0].onPress();
		else if (looked) finds.steps(way);
		else if (place) void goes().catch((error: Error) => onSay(error.message));
		else if (isBeyond) saysLength();
		else if (ending) saysLength(ending);
		else if (isNothing) onTell("None found");
		else if (!isKnown) isHurried.current = true;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: once the names are here
	useEffect(() => {
		if (!isKnown || !isHurried.current) return;
		isHurried.current = false;
		onEnter(1);
	}, [named, isKnown]);
	// Whoever opens it goes on with the keys in it. Where the letters then stand nobody has chosen.
	const isOpening = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, when it opens
	useEffect(() => {
		if (!onBack) return;
		isOpening.current = true;
		hand.current?.focus();
		isOpening.current = false;
	}, []);
	return (
		<Frame
			label={[record.name || name, long, heard(record.about)]
				.filter(Boolean)
				.join(", ")}
			{...{ hand, kind, unit, sheet, taken, title, onTell, onSay }}
			{...{ isAligned, onTakes: takes }}
			shortest={record.length}
			onStep={looked && finds.steps}
			onLeave={onBack}
			onField={() => selects(field)}
			all={{
				size: long,
				letters: record.length,
				box: {
					from: { row, column: 0 },
					to: { row, column: Math.max(record.length - 1, 0) },
				},
			}}
			head={
				<>
					{onBack ? (
						<Back name={record.name || `Sequence ${nth}`} onBack={onBack} />
					) : (
						record.name && (
							<span className="max-w-[70%] shrink-0 truncate text-sm @max-2xl:max-w-full @max-2xl:shrink">
								{record.name}
							</span>
						)
					)}
					{record.about && (
						<span
							className="min-w-0 flex-1 truncate text-quiet text-sm @max-2xl:hidden"
							title={record.about}
						>
							{record.about}
						</span>
					)}
				</>
			}
			lay={{
				isWrapped: true,
				rows: 1,
				columns: record.length,
				length: record.length,
			}}
			pane={(more) => (
				<Letters
					hand={hand}
					stand={standOf(own)}
					sheet={sheet}
					kind={kind}
					record={row}
					hasLengths={false}
					hasBrackets={record.folded}
					looked={looked}
					here={looked && taken}
					hits={finds.found?.isAll ? finds.found.hits : undefined}
					onHit={(i) => finds.found && leads({ hit: finds.found.hits[i], i })}
					taken={taken}
					onTakes={takes}
					onLeave={onBack}
					way={way}
					onWay={setWay}
					onField={() => selects(field)}
					{...more}
				/>
			)}
		>
			<Finder
				field={field}
				where={long ?? (record.name || "this sequence")}
				words={words}
				onWords={writes}
				isLong
				clears="Clear"
				count={
					looked ? (
						<Count {...finds} />
					) : isTooLong ? (
						"Too long"
					) : isBeyond ? (
						`Only ${reach(record)}`
					) : ending ? (
						`Only ${reach(ending)}`
					) : isNothing ? (
						"None"
					) : undefined
				}
				more={
					looked &&
					hasStrands(kind) && <Strands isBoth={isBoth} onBoth={setBoth} />
				}
				pastes={pastedAs}
				offers={
					place
						? [
								{
									label: goesText(
										{ ...place, name: place.name && record.name },
										{ end: record.length, isAligned },
									),
									onPress: () =>
										void goes().catch((error: Error) => onSay(error.message)),
								},
							]
						: finds.others
							? [
									{
										label: othersText(finds.others),
										onPress: () => setBoth(true),
									},
									...leadsTo,
								]
							: leadsTo
				}
				onStep={looked && finds.steps}
				onEscape={() => {
					writes("");
					hand.current?.focus();
					return true;
				}}
				onEnter={onEnter}
				onDown={() => hand.current?.focus()}
			/>
		</Frame>
	);
}

/** What is written behind a name can go on for lines: who listens hears its beginning. */
const heard = (about: string) =>
	about.length > HEARD ? `${about.slice(0, HEARD)}…` : about;

// ---- What both have ----
/** Where a pane stands, kept for when somebody comes back to it. */
const standOf = (where: Where) => ({
	get current() {
		return where.stand;
	},
	set current(stand: Stand | undefined) {
		where.stand = stand;
	},
});
/** From one place to the next where something stands that somebody looks for. */
function useSteps({
	looked,
	kind,
	find,
	read,
	sheet,
	taken,
	onTakes,
	nthOf,
	hand,
	onTell,
	onSay,
}: Pick<Shared, "kind" | "find" | "read" | "onTell" | "onSay"> & {
	looked: Looked | undefined;
	/** Of all records. */
	sheet: Sheet;
	taken: Taken | undefined;
	onTakes: (taken: Taken | undefined) => void;
	/** Which record of the file it is. */
	nthOf: (row: number) => number;
	hand: RefObject<Hand | null>;
}) {
	const knownOf = async (nth: number) => {
		const known = sheet.known(nth - 1);
		if (known) return known;
		const { rows } = await read({
			from: nth - 1,
			limit: 1,
			left: 0,
			across: 0,
		});
		sheet.knows(nth - 1, rows[0]);
		return rows[0];
	};
	const { found, others, isBusy, step } = useHits(
		looked,
		find,
		async (nth) => (await knownOf(nth)).length,
		onSay,
		hasStrands(kind),
	);
	const hasWays = looked?.isBoth === true && !isSameTurned(looked.motif);
	const isOn = ({ nth, from, to }: Hit) =>
		taken !== undefined &&
		!taken.isWhole &&
		!taken.isThrough &&
		taken.from.row === taken.to.row &&
		nth === nthOf(taken.from.row) &&
		from === taken.from.column + 1 &&
		to === taken.to.column + 1;
	/** Where somebody was led last: it can be one that is not among those that are known. */
	const [led, setLed] = useState<Next>();
	/** The same at once, until they take something else: who presses again goes on from there before it is drawn. */
	const last = useRef<Next>(undefined);
	/** How often somebody has taken something: what was asked for before and comes later takes nothing of it away. */
	const taking = useRef(0);
	const isLed = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: something else is looked for
	useEffect(() => {
		last.current = undefined;
	}, [looked]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: there can be a hundred thousand of them
	const i = useMemo(() => {
		const hits = found?.hits ?? [];
		const i = hits.findIndex(isOn);
		// Both strands can have it at the same place: then it is the one that is read.
		const isTwin = i >= 0 && hits[i + 1] !== undefined && isOn(hits[i + 1]);
		return isTwin && taken?.isTurned ? i + 1 : i;
	}, [found, taken]);
	const on = found?.hits[i] ?? (led && isOn(led.hit) ? led.hit : undefined);
	const leads = (next: Next) => {
		const { nth, from, to, strand } = next.hit;
		const row = nth - 1;
		const isTurned = hasWays && strand === "-";
		isLed.current = true;
		hand.current?.goesTo({
			from: { row, column: from - 1 },
			to: { row, column: to - 1 },
			isTurned: isTurned || undefined,
		});
		isLed.current = false;
		last.current = next;
		setLed(next);
		const tells = (name?: string) =>
			onTell(
				[
					next.i !== undefined &&
						`${number(next.i + 1)}${found?.isAll ? ` of ${number(found.hits.length)}` : ""}`,
					name,
					`${number(from)} to ${number(to)}`,
					isTurned && "other strand",
				]
					.filter(Boolean)
					.join(", "),
			);
		// Of one that is far away the name comes with its letters.
		knownOf(nth).then(
			({ name }) => last.current === next && tells(name),
			() => tells(),
		);
	};
	// Who waits for it is told how many there are; who goes on hears it with the first one.
	const tellsCount = useEffectEvent(() => {
		if (last.current || !found) return;
		const n = found.hits.length;
		onTell(
			n === 0
				? "None found"
				: `${number(n)}${found.isAll ? "" : " or more"} found`,
		);
	});
	const isCounted = looked !== undefined && !isBusy && found !== undefined;
	useEffect(() => {
		if (!isCounted) return;
		const timer = setTimeout(() => tellsCount(), REST);
		return () => clearTimeout(timer);
	}, [isCounted]);
	/** One after the other, however quickly they are asked for. */
	const turn = useRef(Promise.resolve());
	const steps = (way: 1 | -1) => {
		if (!looked) return;
		const begins = (): Stands => {
			if (on) return { hit: on, i: i < 0 ? undefined : i };
			const { top, left } =
				taken && !taken.isThrough
					? boxOf(taken, { rows: 1, length: 1 })
					: { top: 0, left: 0 };
			const first = hand.current?.first() ?? { row: 0, column: 0 };
			const place =
				taken && !taken.isThrough ? { row: top, column: left } : first;
			const isPart = taken && !taken.isWhole && !isCaret(taken);
			// After what somebody has taken already, or from a letter on.
			const at = place.column + (isPart && way > 0 ? 2 : 1);
			return { nth: nthOf(place.row), at };
		};
		const from = begins();
		const nth = taking.current;
		turn.current = turn.current
			.then(async () => {
				const next = await step(looked, last.current ?? from, way);
				if (taking.current !== nth) return;
				if (next === "first") onSay("This is the first one.");
				else if (next) leads(next);
			})
			.catch((error: Error) => onSay(error.message));
	};
	return {
		found,
		others,
		isBusy,
		at: i,
		steps,
		leads,
		taking,
		onTakes: (taken: Taken | undefined, isByItself?: true) => {
			if (!isLed.current && !isByItself) taking.current++;
			last.current = undefined;
			onTakes(taken);
		},
	};
}
const short = (motif: string) =>
	motif.length > 16 ? `${motif.slice(0, 12)}…` : motif;
const tooLong = (motif: string) =>
	`Up to ${number(LONGEST)} letters can be looked for at once, and these are ${number(motif.length)}.`;
const goesText = (
	{ name, from, to, isOwn }: NonNullable<ReturnType<typeof placeOf>>,
	{
		end: last = to,
		isAligned,
	}: {
		/** It ends there. */
		end?: number;
		isAligned: boolean;
	},
) => {
	const end = Math.min(to, last);
	// Letters of a record, and not columns of the alignment, are written as in its copies.
	const named = name ? `${name}${isOwn && isAligned ? "/" : ", "}` : "";
	return `Go to ${named}${number(from)}${end > from ? `–${number(end)}` : ""}`;
};
const othersText = ({ n, isAll }: { n: number; isAll: boolean }) =>
	`${number(n)}${isAll ? "" : "+"} on the other strand`;
const hasStrands = (kind: Kind) => kind === "dna" || kind === "rna";
/** Whoever comes to the field writes something else, or goes on with what stands there. */
const selects = (field: RefObject<HTMLInputElement | null>) => {
	field.current?.focus();
	field.current?.select();
};

/** "917 in 904" sequences, "3/917" at one of them, and "500+" where there are more than are known. */
const Count = ({
	found,
	isBusy,
	at,
	isList = false,
}: {
	found: ReturnType<typeof useHits>["found"];
	isBusy: boolean;
	at: number;
	isList?: boolean;
}) => {
	const hits = found?.hits;
	const isSlow = useDelayedFlag(isBusy && !hits?.length, SOON);
	const within = useMemo(
		() => hits?.filter(({ nth }, i) => hits[i - 1]?.nth !== nth).length ?? 0,
		[hits],
	);
	if (isSlow)
		return (
			<LoaderCircle
				aria-hidden
				data-slot="sequence-looks"
				className="size-3.5 animate-spin motion-reduce:animate-none"
			/>
		);
	if (!found || !hits || (isBusy && hits.length === 0)) return undefined;
	if (hits.length === 0) return "None";
	const all = `${number(hits.length)}${found.isAll ? "" : "+"}`;
	return (
		<span>
			{at >= 0
				? `${number(at + 1)}/${all}`
				: isList && found.isAll && within < hits.length
					? `${all} in ${number(within)}`
					: all}
		</span>
	);
};

const Strands = ({
	isBoth,
	onBoth,
}: {
	isBoth: boolean;
	onBoth: (isBoth: boolean) => void;
}) => (
	<Tool
		label="Both strands"
		aria-pressed={isBoth}
		className={cn(SWITCH, "size-6")}
		onMouseDown={(event) => event.preventDefault()}
		onClick={() => onBoth(!isBoth)}
	>
		<span className="text-base">±</span>
	</Tool>
);

type Small = "all" | "part" | "whole";
type More = Pick<
	Parameters<typeof Letters>[0],
	"label" | "lay" | "unit" | "isAligned" | "told" | "onCopy" | "onSmall"
>;

function Frame({
	label,
	hand,
	kind,
	unit,
	sheet,
	taken,
	onTakes,
	shortest,
	title,
	isAligned,
	all,
	head,
	lay,
	pane,
	children,
	onStep,
	onLeave,
	onField,
	onTell,
	onSay,
}: {
	label: string;
	hand: RefObject<Hand | null>;
	kind: Kind;
	unit: Unit;
	sheet: Sheet;
	taken: Taken | undefined;
	onTakes: (taken: Taken | undefined) => void;
	/** So many letters each of them has. */
	shortest: number;
	title?: ReactNode;
	isAligned: boolean;
	/** What is copied where nothing is taken. */
	all: { size: string | undefined; letters?: number; box?: Taken };
	head?: ReactNode;
	lay: More["lay"];
	pane: (more: More) => ReactNode;
	/** The field. */
	children: ReactNode;
	onStep?: (way: 1 | -1) => void;
	onLeave?: () => void;
	onField: () => void;
	onTell: (what: string) => void;
	onSay: (why: string) => void;
}) {
	const [small, setSmall] = useState<Small>("whole");
	const { copies, isCopied, isCopying, forgets } = useCopying();
	// biome-ignore lint/correctness/useExhaustiveDependencies: something else would be copied now
	useEffect(() => forgets(), [taken]);
	const sum = useSum(taken, { sheet, lay, kind, unit, isAligned, shortest });

	// ---- What is copied ----
	/** Who only stands at a letter has taken nothing: then it is the record that they stand in. */
	const isPart = taken !== undefined && !isCaret(taken);
	const isStanding = taken !== undefined && !isPart && !lay.isWrapped;
	/** Nothing, where it has not come yet. */
	const stands = isStanding ? sheet.known(taken.to.row) : undefined;
	const own = useLength({
		sheet,
		row: stands && stands.nth - 1,
		at: taken?.to.row,
		kind,
		isAligned,
	});
	const whole = isStanding
		? {
				size: own === undefined ? undefined : many(own, unit),
				letters: stands?.length,
			}
		: all;
	const size = isPart ? sum?.size : whole.size;
	/** So many letters whole records have, where that is known. */
	const ofWhole = () => {
		if (!isPart) return whole.letters;
		const n = taken.isWhole ? sizeOf(runsOf(taken, lay)) : 0;
		if (n === 1) return sheet.known(boxOf(taken, lay).top)?.length;
		return n === lay.rows ? all.letters : undefined;
	};
	/** A part of one record, or one of them, of something that has another strand: that can be read instead. */
	const canTurn =
		isPart &&
		hasStrands(kind) &&
		(lay.isWrapped || sizeOf(runsOf(taken, lay)) === 1) &&
		!(isAligned && sheet.isFold(boxOf(taken, lay).top));
	const isTurned = canTurn && taken.isTurned === true;
	const isTooMuch = (ofWhole() ?? 0) > MOST;
	const tooMuch = `All ${size ?? "of it"}: more than ${number(MOST)} letters cannot be copied at once`;
	const copy = () => {
		// The button says so, and the keys do not see it.
		if (isTooMuch) return onSay(`${tooMuch}.`);
		const box =
			isPart || isStanding
				? {
						...taken,
						isWhole: taken?.isWhole || !isPart || undefined,
						isTurned,
					}
				: all.box;
		let [what, without] = ["", ""];
		const makes = async () => {
			const { text, letters, names, left, isBlank } = await textOf(
				box?.from && box.to
					? { ...box, from: box.from, to: box.to }
					: {
							from: { row: 0, column: 0 },
							to: { row: sheet.rows - 1, column: 0 },
							isWhole: true,
						},
				sheet,
				lay,
				{ kind, isAligned },
			);
			const long = places(letters, unit, isBlank);
			without = left.length
				? `Copied without ${left.length > 1 ? records(left.length) : `“${left[0]}”`}, which would begin with “>” as only a name does.`
				: "";
			what =
				names.length > 1
					? `${records(names.length)}, ${long}`
					: [box?.isWhole && names[0], long, isTurned && "other strand"]
							.filter(Boolean)
							.join(", ");
			return { "text/plain": new Blob([text], { type: "text/plain" }) };
		};
		copies(["text/plain"], makes).then(
			(isCopied) =>
				isCopied && (without ? onSay(without) : onTell(`${what} copied`)),
			(error: Error) => onSay(error.message),
		);
	};
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, target } = event;
		const isFar = isMod(event);
		const does = () => {
			if (key === "F3" || (isFar && key.toLowerCase() === "g"))
				return onStep && (() => onStep(shiftKey ? -1 : 1));
			if (isFar && key.toLowerCase() === "f") return onField;
			if (isFar && key === "[")
				return () => hand.current?.goesBack() || onLeave?.();
			// Who goes from one to the next in the field copies the one that is framed, unless they have marked words there.
			const isInField =
				target instanceof HTMLInputElement &&
				target.selectionStart === target.selectionEnd;
			if (isFar && key.toLowerCase() === "c" && isInField && isPart)
				return copy;
		};
		const done = does();
		if (!done) return;
		event.preventDefault();
		done();
	};
	return (
		<section
			aria-label="Sequences"
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="@container flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink outline-none"
		>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a press beside what is in it leaves the keys in the letters */}
			<div
				className="flex min-h-11 items-center @max-2xl:flex-wrap gap-x-3 gap-y-1 py-1 pr-2 pl-3 @max-2xl:gap-x-1"
				onMouseDown={(event) => {
					const { target, currentTarget } = event;
					if ((target as Element).closest("input")) return;
					event.preventDefault();
					const isHere = currentTarget.parentElement?.contains(
						document.activeElement,
					);
					if (!isHere || !(target as Element).closest("button"))
						hand.current?.focus();
				}}
			>
				{head && (
					<div className="flex min-w-0 flex-1 basis-48 items-center gap-2 @max-2xl:basis-0">
						{head}
					</div>
				)}
				{title && <div className="min-w-0 flex-1 basis-64">{title}</div>}
				{/* In a narrow pane the field has a line of its own: nothing of the numbers is cut then. */}
				<div className="ml-auto flex shrink-0 items-center justify-end gap-2 @max-2xl:contents">
					{/* Of a letter in a row the scale says it. */}
					{sum && (isPart || lay.isWrapped) && (
						<p
							aria-hidden
							data-slot="sequence-taken"
							className={cn(
								"flex shrink-0 gap-3 whitespace-nowrap text-sm tabular-nums",
								// It is where somebody stands, and not how much is copied.
								!isPart && "mr-2",
							)}
						>
							{sum.gc !== undefined && (
								<span className="text-quiet @max-4xl:hidden">
									{Math.round(sum.gc * 100)} % GC
								</span>
							)}
							{sum.place && <span>{sum.place}</span>}
						</p>
					)}
					{canTurn && (
						<Tool
							label="Reverse complement"
							aria-pressed={isTurned}
							className="-mx-2 text-quiet hover:text-chalk aria-pressed:text-chalk @max-2xl:-mx-1"
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => onTakes({ ...taken, isTurned: !isTurned })}
						>
							<span className="text-sm">({isTurned ? "−" : "+"})</span>
						</Tool>
					)}
					{sheet.rows > 0 && lay.length > 0 && (
						<CopyTool
							label={
								isTooMuch
									? tooMuch
									: [
											isPart
												? `Copy ${size ?? ""}`.trim()
												: stands
													? `Copy ${stands.name || `sequence ${number(stands.nth)}`}`
													: isStanding
														? "Copy this sequence"
														: `Copy all ${size ?? ""}`.trim(),
											stands && size,
											isTurned && "other strand",
										]
											.filter(Boolean)
											.join(", ")
							}
							aria-disabled={isTooMuch || undefined}
							size={isPart || isCopied ? size : undefined}
							keepsSize
							isCopied={isCopied}
							isCopying={isCopying}
							className="@max-2xl:ml-auto"
							onClick={() => !isTooMuch && copy()}
						/>
					)}
					{!lay.isWrapped && (
						<Tool
							label={small === "all" ? "Zoom to the letters" : "Zoom out"}
							shortcut={small === "part" ? "0" : undefined}
							className={cn("text-quiet", small === "whole" && "hidden")}
							onClick={() => hand.current?.turns()}
						>
							{small === "all" ? (
								<ZoomIn aria-hidden />
							) : (
								<ZoomOut aria-hidden />
							)}
						</Tool>
					)}
					<div className="contents @max-2xl:flex @max-2xl:basis-full @max-2xl:*:w-full!">
						{children}
					</div>
				</div>
			</div>
			{pane({
				label,
				lay,
				unit,
				isAligned,
				told: isPart
					? [
							sum?.said,
							sum?.size,
							isTurned && "other strand",
							sum?.gc !== undefined && `${Math.round(sum.gc * 100)} % GC`,
						]
							.filter(Boolean)
							.join(", ")
					: undefined,
				onCopy: copy,
				onSmall: setSmall,
			})}
		</section>
	);
}

/** So many letters a record of an alignment has: its gaps are none. Nothing until they are here. */
function useLength({
	sheet,
	row,
	at = row,
	kind,
	isAligned,
}: {
	/** Of these it is the row `at`. */
	sheet: Sheet;
	row: number | undefined;
	at?: number;
	kind: Kind;
	isAligned: boolean;
}): number | undefined {
	const version = useSyncExternalStore(sheet.subscribe, sheet.version);
	const long = at === undefined ? undefined : sheet.known(at)?.length;
	/** A structure has none. */
	const isFold = isAligned && at !== undefined && sheet.isFold(at);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has more letters
	const letters = useMemo(() => {
		if (!isAligned || row === undefined || at === undefined || !long)
			return undefined;
		const all = sheet.lettersOf(at, 0, long - 1);
		return all.includes(" ") ? undefined : sumOf(all, kind, true).letters;
	}, [sheet, row, at, long, kind, isAligned, version]);
	// One that is wider than what is in sight is read for it.
	const isFar =
		isAligned &&
		row !== undefined &&
		letters === undefined &&
		!isFold &&
		(long ?? Number.POSITIVE_INFINITY) <= COUNTED;
	const [far, setFar] = useState<{ sheet: Sheet; at: number; n: number }>();
	useEffect(() => {
		if (!isFar || at === undefined || !long) return;
		let isLate = false;
		const timer = setTimeout(() => {
			const box = { top: at, foot: at, left: 0, right: long - 1 };
			const takes = ({ sequence }: { sequence: string }) => {
				const n = sumOf(sequence, kind, true).letters;
				if (!isLate) setFar({ sheet, at, n });
			};
			// Else it is not told.
			sheet.each(box, takes, { isWanted: () => !isLate }).catch(() => {});
		}, RESTS);
		return () => {
			isLate = true;
			clearTimeout(timer);
		};
	}, [isFar, sheet, at, long, kind]);
	if (row === undefined || isFold) return undefined;
	if (!isAligned) return long;
	return letters ?? (far?.sheet === sheet && far.at === at ? far.n : undefined);
}

type Sum = {
	/** "35–52" */
	place?: string;
	/** The same for who listens: "35 to 52". */
	said?: string;
	/** "18 nt", where that is known. */
	size?: string;
	/** The share of G and C. */
	gc?: number;
	/** Its letters are not here, or not all of them. */
	isFar?: boolean;
};
type Of = {
	sheet: Sheet;
	lay: Lay;
	kind: Kind;
	unit: Unit;
	isAligned: boolean;
	/** So many letters each record has. */
	shortest: number;
};
/** What is taken of several records, which do not all go as far. */
const sizeIn = (letters: number, n: number, unit: Unit) =>
	n === 1 ? many(letters, unit) : `${many(letters, unit)} in ${number(n)}`;
/** What is taken comes to, also where its letters are still to come. */
function useSum(taken: Taken | undefined, of: Of): Sum | undefined {
	const { sheet, lay, kind, unit, isAligned, shortest } = of;
	const version = useSyncExternalStore(sheet.subscribe, sheet.version);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version has more letters, and a pane is what its parts are
	const sum = useMemo(
		() => taken && takenSum(taken, of),
		[
			taken,
			sheet,
			lay.rows,
			lay.length,
			lay.isWrapped,
			kind,
			unit,
			isAligned,
			shortest,
			version,
		],
	);
	const isFar = sum?.isFar === true;
	const [far, setFar] = useState<{ of: Taken; size?: string; gc?: number }>();
	const { isWrapped, rows, length } = lay;
	useEffect(() => {
		if (!taken || !isFar) return;
		let isLate = false;
		const timer = setTimeout(async () => {
			const own = { rows, length };
			const runs = isWrapped ? undefined : runsOf(taken, own);
			const box = boxOf(taken, own);
			const all: string[] = [];
			let at = box.top;
			try {
				for (const [top, foot] of runs ?? [[box.top, box.top]])
					await sheet.each(
						{ ...box, top, foot },
						({ sequence }, row) => {
							if (!sequence) return;
							all.push(sequence);
							at = row;
						},
						// Who takes something else wants to know that.
						{ isWanted: () => !isLate },
					);
			} catch {
				// Then it is not told.
				return;
			}
			if (isLate) return;
			if (all.length === 1) {
				const of = { sheet, kind, unit, isAligned };
				return setFar({ of: taken, ...sumOfOne(all[0], at, of) });
			}
			const letters = all.reduce((sum, { length }) => sum + length, 0);
			setFar({ of: taken, size: sizeIn(letters, all.length, unit) });
		}, RESTS);
		return () => {
			isLate = true;
			clearTimeout(timer);
		};
	}, [taken, isFar, sheet, isWrapped, rows, length, kind, unit, isAligned]);
	return sum && isFar && far && far.of === taken
		? { ...sum, gc: far.gc, size: far.size }
		: sum;
}
function takenSum(
	taken: Taken,
	{ sheet, lay, kind, unit, isAligned, shortest }: Of,
): Sum {
	const { top, left, right } = boxOf(taken, lay);
	const runs = lay.isWrapped ? [[top, top] as const] : runsOf(taken, lay);
	const rows = sizeOf(runs);
	const known = sheet.known(top);
	if (taken.isWhole && rows > 1) return { size: records(rows) };
	if (taken.isWhole && !isAligned)
		return {
			said: known?.name,
			size: known ? many(known.length, unit) : undefined,
			gc: known?.gc != null && known.known ? known.gc / known.known : undefined,
		};
	const [from, to] = [left, right].map((n) => number(n + 1));
	const sum: Sum = taken.isWhole
		? { said: known?.name }
		: {
				place: from === to ? from : `${from}–${to}`,
				said: from === to ? from : `${from} to ${to}`,
			};
	const long = right - left + 1;
	if (rows > 1) {
		// Each of them goes as far: it is a block.
		if (right < shortest)
			return { ...sum, size: `${number(rows)} × ${number(long)}` };
		if (rows * long > COUNTED || rows > ROWS_COUNTED)
			return { ...sum, size: records(rows) };
		let [letters, n] = [0, 0];
		for (const [a, b] of runs)
			for (let row = a; row <= b; row++) {
				const entry = sheet.known(row);
				if (!entry) return { ...sum, isFar: true };
				const own = Math.min(entry.length, right + 1) - left;
				if (own > 0) [letters, n] = [letters + own, n + 1];
			}
		return {
			...sum,
			size:
				letters === rows * long
					? `${number(rows)} × ${number(long)}`
					: sizeIn(letters, n, unit),
		};
	}
	if (long > COUNTED) return { ...sum, size: places(long, unit, isAligned) };
	const letters = sheet.lettersOf(top, left, right);
	// What is not here yet is a blank.
	if (letters.includes(" ")) return { ...sum, isFar: true };
	const own = sumOfOne(letters, top, { sheet, kind, unit, isAligned });
	return { ...sum, size: own.size, gc: long > 1 ? own.gc : undefined };
}
/** What a part of one record comes to. A structure, or nothing but gaps, has no letters: it is so many columns. */
function sumOfOne(
	part: string,
	row: number,
	{
		sheet,
		kind,
		unit,
		isAligned,
	}: Pick<Of, "sheet" | "kind" | "unit" | "isAligned">,
): Pick<Sum, "size" | "gc"> {
	const { letters, gc } = sumOf(part, kind, isAligned);
	return isAligned && (letters === 0 || sheet.isFold(row))
		? { size: places(part.length, unit, true) }
		: { size: many(letters, unit), gc };
}

/** The letters of a part of one record, with the brackets under them; else what other programs read, each with its name. */
async function textOf(
	taken: Taken,
	sheet: Sheet,
	lay: Lay,
	{ kind, isAligned }: { kind: Kind; isAligned: boolean },
): Promise<{
	text: string;
	letters: number;
	names: string[];
	left: string[];
	/** It is of one record and has no letters: a structure, or nothing but gaps. */
	isBlank: boolean;
}> {
	const box = boxOf(taken, lay);
	const runs = lay.isWrapped
		? ([[box.top, box.top]] as const)
		: runsOf(taken, lay);
	const isPart = !taken.isWhole;
	const isOne = sizeOf(runs) === 1;
	const isRun = isPart && isOne;
	let room = MOST;
	const all: string[] = [];
	/** What it comes to. */
	let letters = 0;
	let isBlank = false;
	const names: string[] = [];
	/** What cannot be written there: brackets as a record, as some alignments have them. */
	const left: string[] = [];
	const from = isAligned && isPart ? 0 : box.left;
	if (isPart && (box.right - box.left + 1) * sizeOf(runs) > MOST)
		throw tooMany();
	/** Before a long one is read to its end. */
	const begins = ({ length }: Entry) => {
		if (Math.min(length, box.right + 1) - box.left > room) throw tooMany();
	};
	for (const [top, foot] of runs)
		await sheet.each(
			{ top, foot, left: from, right: box.right },
			(entry, row) => {
				const { sequence, structure, name, about } = entry;
				const nLetters = (part: string) => sumOf(part, kind, isAligned).letters;
				const there = sequence.slice(box.left - from);
				const isFold = isAligned && sheet.isFold(row);
				const n = isFold ? 0 : nLetters(there);
				isBlank = isAligned && isOne && n === 0;
				// What is before it, in an alignment, is only counted.
				room -= there.length;
				if (room < 0) throw tooMany();
				// The other strand folds in a way of its own.
				const isTurned = taken.isTurned && !isFold;
				const brackets = isTurned
					? undefined
					: structure?.slice(box.left - from);
				// The gaps hold several records together. Of one they are only in the way: of whoever orders it, or looks for it elsewhere.
				const isBare = isAligned && isOne && !brackets && !isBlank;
				const read = isBare ? there.replace(/[-.]/g, "") : there;
				const own = isTurned ? turned(read, kind) : read;
				const adds = (text: string | undefined) => {
					if (text === undefined) return left.push(name);
					letters += isBlank ? own.length : n;
					names.push(name);
					all.push(text);
				};
				if (isRun) return adds([own, brackets].filter(Boolean).join("\n"));
				if (!isPart) {
					const head = isTurned ? `${name}/${n}-1` : name;
					return adds(
						fastaOf([head, about].filter(Boolean).join(" "), own, brackets),
					);
				}
				// The place in the record itself: the gaps before it are none of its letters.
				const before = isAligned
					? nLetters(sequence.slice(0, box.left))
					: box.left;
				if (own)
					adds(
						fastaOf(
							n ? `${name}/${before + 1}-${before + n}` : name,
							own,
							brackets,
						),
					);
			},
			{ begins },
		);
	if (all.length === 0 && left.length > 0)
		throw new Error(
			`“${left[0]}” begins with “>”, as only a name does in FASTA.`,
		);
	return {
		text: isRun ? all.join("\n") : `${all.join("\n")}\n`,
		letters,
		names,
		left,
		isBlank,
	};
}
const tooMany = () =>
	new Error(`these are more than ${number(MOST)} letters, the most at once.`);
