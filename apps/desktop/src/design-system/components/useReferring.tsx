// What "@" does in the message field (docs/design/workspace-interaction.md, section 2, "@"): it follows what is typed behind it, looks
// for what has such a name, and puts what is picked into the text. The caret never leaves the field, and an answer can come late:
// each is held against what stands there when it comes.
import {
	type KeyboardEvent,
	type MouseEvent,
	type PointerEvent,
	type DragEvent as ReactDragEvent,
	type RefObject,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { spokenShortcut } from "../shortcuts";
import {
	CHOOSE_KEY,
	canPick,
	endOfName,
	farFrom,
	isOver,
	type LeftName,
	LeftTip,
	signOf,
	useLeft,
	wholeAt,
} from "./MentionLeft";
import { keyOf, MentionList, nameIn } from "./MentionList";
import {
	AT_THE_CARET,
	type Changed,
	changedAt,
	ENDS,
	endOf,
	goesOnWith,
	halfRange,
	isAlmost,
	isApart,
	isBegun,
	isGoingOn,
	leftOf,
	type Mention,
	mentionsIn,
	type Referable,
	restIn,
	restOf,
	signsOf,
	spokenOf,
	typedAt,
	wholeOf,
	wordAt,
	wordsFor,
	wordsOf,
} from "./mentions";
import { useDelayedFlag } from "./useDelayedFlag";

export type Found = {
	found: readonly Referable[];
	more?: boolean;
	/** What may have been meant by a name that nothing has, best first. */
	near?: readonly Referable[];
};
export type Refers = {
	/** What there is to pick for what was typed after "@", best first. */
	look: (
		typed: string,
		/** The name stands there, and nobody is typing it: what may have been meant by it is looked for too. */
		isMeant?: boolean,
	) => Promise<Found>;
	/** What was picked for this message so far (`mentions.ts`). */
	picked: readonly Mention[];
	onPick: (mention: Mention) => void;
};

const NOTHING: readonly Mention[] = [];
/** Of a text that is pasted nobody wants to hear twenty. */
const TOLD_AT_ONCE = 3;
const GATHERED = 200;
/** Whoever writes a name has paused already when it is looked for. So much longer, and they have stopped. */
const PAUSED = 350;
/** What "Attach" asks the field for: an "@", with its list; or for the name of what was chosen elsewhere. */
export const REFER = "isd:refer";
/**
 * Writes the name of what was chosen elsewhere in the window into the message, where its caret is. Comes back with whether there is a
 * message box that takes it.
 */
export function addToMessage(one: Referable): boolean {
	const field = [
		...document.querySelectorAll<HTMLElement>(
			'[data-slot="composer"] [data-initial-focus]',
		),
	].find((el) => el.checkVisibility());
	const asks = new CustomEvent(REFER, { detail: one, cancelable: true });
	return !!field && !field.dispatchEvent(asks);
}
/** What is dragged to a message from elsewhere in the window. Of what comes from outside of it nobody knows what it is. */
let dragged: Referable | undefined;
/** For a row that stands for something: it can be dragged into the message that is being written. */
export const dragsToMessage = (one: Referable | undefined) =>
	one && {
		draggable: true,
		onDragStart: ({ dataTransfer }: ReactDragEvent) => {
			dragged = one;
			dataTransfer.effectAllowed = "copy";
			dataTransfer.setData("text/plain", one.name);
		},
		onDragEnd: () => {
			dragged = undefined;
		},
	};
/** A sign that belongs to the word before it. */
const CLOSES = /^[.,;:!?)\]}”’»，。、；：！？）」』】]$/;

export function useReferring(
	refers: Refers | undefined,
	field: RefObject<HTMLTextAreaElement | null>,
	value: string,
) {
	const listId = useId();
	const [at, setAt] = useState<{ from: number; typed: string }>();
	const [answer, setAnswer] = useState<
		| (Found & {
				typed: string;
				rest: string;
				failed?: boolean;
				/** What the text goes on with behind the name that something was meant by. */
				goesOn?: string;
		  })
		| undefined
	>();
	const [active, setActive] = useState(0);
	/** What the person closed the list on. Without `typed` it is all that this "@" begins. */
	const closed = useRef<{ from: number; typed?: string }>(undefined);
	/** What Enter was pressed on before the list had come. Whoever writes on has taken that back. */
	const early = useRef<{ typed: string; key: string }>(undefined);
	/** The row that the person went to: it stays chosen as long as it is listed. */
	const chosen = useRef<string>(undefined);
	/** How often the list was opened for a name that stands there: also where the same was typed last. */
	const [opens, setOpens] = useState(0);
	/** The last try on this, where Studio could not look. */
	const [again, setAgain] = useState<string>();
	/** Where the person began one, and did not change one that was there. */
	const begun = useRef<number>(undefined);
	/** What was picked last, for whoever listens. */
	const [said, setSaid] = useState("");
	/** Set where the person wrote the text that stands there. */
	const own = useRef<{ text: string; isPasted?: boolean }>(undefined);
	/** The name that the list was opened for, which stands there whole. */
	const opened = useRef<{ from: number; to: number }>(undefined);

	/** The message can have gone, or be another one: then nothing of this stands there any more. */
	const typed =
		refers && at && value.startsWith(`@${at.typed}`, at.from)
			? at.typed
			: undefined;
	const isOn = typed !== undefined;
	/** What stands behind the caret of a word that was there before: it is mended, and is looked up as it stands then. */
	const rest =
		at && isOn && begun.current !== at.from
			? restIn(value, at.from, at.from + 1 + typed.length)
			: "";
	const behind = at && isOn ? value.slice(at.from + 1 + typed.length) : "";
	/** With words behind it that can belong to it, as in "@Clonf 7 of plate B", it is mended as well. */
	const isMended =
		rest !== "" ||
		(isGoingOn(behind) &&
			begun.current !== at?.from &&
			opened.current?.from !== at?.from);
	/** The last pick, until the host has it. */
	const fresh = useRef<Mention>(undefined);
	const picked = refers?.picked;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the host has it with the next list
	useEffect(() => {
		fresh.current = undefined;
	}, [picked]);
	const known = () =>
		fresh.current ? [...(picked ?? []), fresh.current] : (picked ?? []);
	const add = (one: Mention) => {
		const isThere = known().some(
			(other) =>
				other.words === one.words &&
				keyOf(other) === keyOf(one) &&
				(!other.isWritten || one.isWritten),
		);
		if (isThere) return;
		fresh.current = one;
		refers?.onPick(one);
	};
	/** Whether this is a whole name that was written. */
	const isWritten = (typed: string) =>
		known().some((one) => one.isWritten && one.words === `@${typed}`);
	const now = {
		typed,
		rest,
		look: refers?.look,
		add,
		isWritten,
		pick: (_: Referable) => {},
	};
	const latest = useRef(now);
	latest.current = now;
	/** The last thing typed that nothing begins with: what only adds to it finds nothing either. */
	const [none, setNone] = useState<string>();
	const isNone = Boolean(none && typed?.startsWith(none));
	// biome-ignore lint/correctness/useExhaustiveDependencies: another try looks for the same again
	useEffect(() => {
		if (early.current?.typed !== typed) early.current = undefined;
		if (typed === undefined) {
			chosen.current = undefined;
			setNone(undefined);
			setAnswer(undefined);
			setAgain(undefined);
			return;
		}
		if (!isOn || isNone || !at) return;
		const sends = () => {
			for (const type of ["keydown", "keyup"])
				field.current?.dispatchEvent(
					new window.KeyboardEvent(type, {
						key: "Enter",
						bubbles: true,
						cancelable: true,
					}),
				);
		};
		const isOpened = opened.current?.from === at.from;
		const then = (
			answer: Found & { failed?: boolean },
			word?: Mention,
			isNamed = false,
		) => {
			const { typed: now, add, isWritten } = latest.current;
			const isNow = now === typed && latest.current.rest === rest;
			// Mended, it is a name: there is nothing to pick, and an Enter was meant for the message.
			if (word && isNow && own.current) {
				const isSent = early.current?.key === "Enter";
				early.current = undefined;
				flushSync(() => {
					add({ ...word, isWritten: true });
					setSaid(word.words);
					leave();
				});
				if (isSent) sends();
				return;
			}
			const goesOn = /\s/.test(typed);
			const words = `@${typed}`;
			const text = field.current?.value ?? "";
			const stands = (words: string, one: Referable) =>
				mentionsIn(text, [{ ...one, words }]).length > 0;
			// Behind the space after a whole name nothing is offered before the next letter: most sentences just go on.
			const isBehind = isWritten(typed.trimEnd()) && typed.endsWith(" ");
			// Where the name is right there is no other to offer: what is wrong with the stretch is said where it stands.
			const begins =
				isBehind || isNamed
					? []
					: goesOn
						? answer.found.filter((one) => goesOnWith(typed, one))
						: answer.found;
			// While it is typed nothing is guessed, but "RNA-13" is the "RNA-013" sooner than one of the "RNA-130".
			const meant = (answer.near ?? []).filter(
				(one) => isOpened || isMended || isAlmost(typed, one),
			);
			// Whoever wrote the dataset before it reads it there again: it can be the one with the slip.
			const near = meant.map((one) =>
				typed.includes("/") && one.within ? { ...one, isShared: true } : one,
			);
			const others = begins.filter(
				(one) => !near.some((it) => keyOf(it) === keyOf(one)),
			);
			// Whoever writes the zeros goes on: "RNA-01" is the beginning of "RNA-012" before it is the "RNA-001".
			const goesFirst = isOpened || !/(?<!\d)0\d*$/.test(typed);
			const found = goesFirst ? [...near, ...others] : [...others, ...near];
			const rows = found.filter((one) => halfRange(typed, one) === undefined);
			// What was meant is offered, and never taken for what stands there.
			const whole = wholeOf(typed, begins);
			const isEmpty = rows.length === 0 && (!answer.failed || goesOn);
			// Of a stretch the half finds what the whole of it does not, and the other way round. Behind it nothing does.
			const isNothing =
				isEmpty && !isBehind && typed !== "" && !/:[\d.–-]*$/.test(typed);
			// At once: a key that is pressed before it is drawn would find the list still on its way, and be lost.
			flushSync(() => {
				// Also where the person has gone on since: they wrote it, and it stands there. In "@RNA-0021" no "@RNA-002" does.
				// A message that came back meanwhile is not theirs to change.
				if (whole && own.current && stands(words, whole)) {
					add({ ...whole, words, isWritten: true });
					// Behind "@RNA-012" can come ":35-520", and that is none.
					const more = now?.startsWith(typed) && now.slice(typed.length);
					if (now !== typed && !(more && /^[\p{L}\p{N}:/_-]/u.test(more)))
						setSaid(words);
				}
				if (isNothing && now?.startsWith(typed)) setNone(typed);
				else if (isNow) {
					setAnswer({ ...answer, found, typed, rest });
					// Of a name that is mended the rest stands there, or a part of it: "@Sampl 2 today" was no "Sample 1 treated".
					const goes = rows.map((one) =>
						isMended ? wordsOf(one, typed, behind).length : 0,
					);
					const most = Math.max(...goes);
					const at = rows.findIndex((one) =>
						chosen.current
							? keyOf(one) === chosen.current
							: isMended &&
								(wordsOf(one, typed, behind, true) ||
									endOf(one, typed, behind)),
					);
					setActive(
						at < 0 && !chosen.current && most > 0
							? goes.indexOf(most)
							: Math.max(at, 0),
					);
				}
			});
			if (!isNow && !(isNothing && now?.startsWith(typed))) return;
			// Nothing was written since: that would have taken it back.
			const pressed = early.current?.key;
			early.current = undefined;
			// It was meant for the message.
			if (isEmpty && pressed === "Enter") sends();
			// One thing has this name: that was meant. Of several the person chooses, and also where more stands behind it. What is only
			// guessed nobody has seen yet.
			if (
				pressed &&
				rows.length === 1 &&
				near.length === 0 &&
				!answer.more &&
				!isMended
			)
				latest.current.pick(rows[0]);
		};
		const { look } = latest.current;
		if (!look) return;
		const word = wordAt(value, at.from);
		const there = isMended ? wholeAt(value, word, look) : undefined;
		// With a number at its end it can be a whole name.
		const asksNear = isOpened || (!isMended && /\D\d+$/.test(typed));
		Promise.all([look(typed, asksNear), there]).then(
			([found, there]) => {
				const { whole, first, isNamed } = there ?? {};
				// What was meant by the whole word, and not by the half of it before the caret.
				const meantTo = first ? endOfName(value, word, first) : 0;
				// Behind that name the sentence is written.
				const isIn = at.from + 1 + typed.length <= meantTo;
				const answer =
					first && isIn
						? { ...found, near: first.near, goesOn: value.slice(meantTo) }
						: found;
				// "@Sample 1" with a sentence behind it can still be "@Sample 12".
				const isIt =
					rest ||
					(whole && whole.words.length > typed.length + 1) ||
					(answer.found.length === 1 && !answer.more);
				then(answer, isIt ? whole : undefined, isNamed);
			},
			() => then({ found: [], failed: true }),
		);
	}, [isOn, typed, rest, isNone, again, opens]);

	const all = (!isNone && answer?.found) || [];
	const isHalf = (one: Referable) => halfRange(typed ?? "", one) !== undefined;
	/** What can be picked. Of a stretch that has no end yet it is only shown what is missing. */
	const found = all.filter((one) => !isHalf(one));
	const halves = all.filter(isHalf);
	/** Not yet for what stands there now. */
	const waits =
		isOn && !isNone && (answer?.typed !== typed || answer.rest !== rest);
	const isSlow = useDelayedFlag(waits && !answer, 300);
	const isOpen =
		isOn && !isNone && (all.length > 0 || answer?.failed === true || isSlow);

	// The same words can come back, and then the host has put them there: nobody writes a name in them.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only where the text is another one
	useLayoutEffect(() => {
		if (own.current?.text === value) return;
		own.current = stood.current = undefined;
		leave();
	}, [value]);
	/** The one that the pointer is over, that whose reason it has brought, and where the caret has come to. Whoever writes is told nothing. */
	const [over, setOver] = useState<number>();
	const [shown, setShown] = useState<number>();
	const [inside, setInside] = useState<number>();
	const left = useLeft({
		look: refers?.look,
		field,
		text: value,
		picked: picked ?? NOTHING,
		own,
		isTyped: isOn && !isNone && (waits || isOpen) ? at?.from : undefined,
		// Under the list for a name that stands there the sign says which one that is.
		isOpen: isOpen && opened.current?.from !== at?.from,
		none: isNone && at && none ? { from: at.from, typed: none } : undefined,
		isRead: over !== undefined || inside !== undefined,
		onWhole: add,
	});
	const around = (caret: number) =>
		left.find(({ from, to }) => from < caret && caret <= to);
	const wroteTo = useRef<number>(undefined);
	/** The reason comes where the pointer rests, and stays while it goes there, over other names too. */
	const goes = useRef<{ to?: number; wait?: ReturnType<typeof setTimeout> }>(
		{},
	);
	const boxOf = () =>
		document.getElementById(`${listId}-left`)?.getBoundingClientRect();
	const rests = () => {
		const { to, wait } = goes.current;
		clearTimeout(wait);
		goes.current.wait = setTimeout(
			() => {
				setShown(to);
			},
			to === undefined ? 500 : 300,
		);
	};
	const points = (to?: number) => {
		setOver(to);
		if (goes.current.to === to) return;
		goes.current.to = to;
		rests();
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: what they read is of now
	useEffect(() => {
		if (shown === undefined) return;
		let last = Number.POSITIVE_INFINITY;
		const nears = (event: globalThis.PointerEvent) => {
			const box = boxOf();
			const far = box ? farFrom(box, event) : 0;
			// Whoever comes nearer is on the way to it.
			if (far < last && goes.current.to !== shown) rests();
			last = far;
		};
		window.addEventListener("pointermove", nears);
		return () => window.removeEventListener("pointermove", nears);
	}, [shown]);
	const goneFrom = () => {
		clearTimeout(goes.current.wait);
		goes.current = {};
		setOver(undefined);
		setShown(undefined);
	};
	useEffect(() => () => clearTimeout(goes.current.wait), []);
	// Until it is known what may have been meant there is no reason yet.
	const why = (one?: LeftName) => (one?.isEarly ? undefined : one);
	const told = isOpen
		? undefined
		: (why(left.find(({ from }) => from === shown)) ??
			why(inside === undefined ? undefined : around(inside)));
	const reasonOf = (some: typeof left, more = 0) => {
		const whys = [
			...some.map(({ why }) => why),
			...(more > 0 ? [`And ${more} more`] : []),
		]
			.join(". ")
			.replaceAll("?.", "?");
		return some.some(canPick)
			? `${whys}${whys.endsWith("?") ? "" : "."} ${spokenShortcut(CHOOSE_KEY)} to choose`
			: whys;
	};
	const reason = told && reasonOf([told]);
	useEffect(() => {
		if (!reason) return;
		// It can have been told last when the sign came: only what is not the same is told again.
		setSaid((said) => (said === reason ? `${reason}\u00a0` : reason));
		// Else coming to it once more would be no news.
		return () => setSaid((said) => (said.trim() === reason ? "" : said));
	}, [reason]);
	/**
	 * Whoever listens hears of each sign once, when it comes: also where a text was pasted, or they have gone on. Of a name that is
	 * still written they hear when they pause, and not of every letter.
	 */
	const signed = useRef<readonly string[]>([]);
	const sure = left.filter(({ isEarly }) => !isEarly);
	const stand = sure.map(({ name }) => name).join("\n");
	// While the list is open it is the list that is heard.
	// biome-ignore lint/correctness/useExhaustiveDependencies: news is another name, or that they have gone on from one
	useEffect(() => {
		if (isOpen) return;
		signed.current = signed.current.filter((name) =>
			left.some((one) => one.name === name),
		);
		const tell = (come: typeof left) => {
			signed.current = [...signed.current, ...come.map(({ name }) => name)];
			const more = come.length - TOLD_AT_ONCE;
			setSaid(reasonOf(come.slice(0, TOLD_AT_ONCE), more));
		};
		const come = sure.filter(({ name }) => !signed.current.includes(name));
		const written = come.filter(({ from }) => from === at?.from);
		const others = come.filter((one) => !written.includes(one));
		const waits = [
			// Of a text that is pasted one answer comes after another.
			others.length > 0 && setTimeout(() => tell(others), GATHERED),
			written.length > 0 && setTimeout(() => tell(written), PAUSED),
		];
		return () => {
			for (const wait of waits) if (wait) clearTimeout(wait);
		};
	}, [stand, at?.from, isOpen]);
	const under = (event: { clientX: number; clientY: number }) =>
		left.find(({ from }) => isOver(signOf(field.current, from), event));
	/** The list for a name that stands there: what is picked takes its place. */
	const choose = ({ from, to, name }: (typeof left)[number]) => {
		field.current?.focus();
		// What nothing begins with can have been meant for something.
		setNone(undefined);
		closed.current = undefined;
		offered.current = undefined;
		begun.current = undefined;
		opened.current = { from, to };
		setOpens((n) => n + 1);
		// What was found for what was typed is no answer to this: a key that is pressed now waits for one.
		setAnswer(undefined);
		goneFrom();
		setInside(undefined);
		setAt({ from, typed: name });
	};

	useEffect(() => {
		if (isOpen) setSaid("");
	}, [isOpen]);
	const go = (n: number) => {
		chosen.current = keyOf(found[n]);
		setActive(n);
	};

	const leave = () => {
		begun.current = undefined;
		opened.current = undefined;
		setAt(undefined);
	};
	/** The person has written, or changed the text in another way, or, with nothing said, gone with the caret to another place. */
	const moved = (by?: "writing" | "deleting" | "paste" | "other") => {
		const el = field.current;
		if (!el || !refers) return;
		// An undo gives back what a pick took the place of, and marks it: the next letter would be written over it.
		if (by === "other" && el.value[el.selectionStart] === "@")
			el.setSelectionRange(el.selectionEnd, el.selectionEnd);
		const caret = el.selectionStart;
		if (by) {
			wroteTo.current = caret;
			own.current = { text: el.value, isPasted: by === "paste" };
			opened.current = undefined;
			goneFrom();
		}
		const name = opened.current;
		if (name && name.from < caret && caret <= name.to) return;
		setInside(
			by || caret === wroteTo.current || caret !== el.selectionEnd
				? undefined
				: caret,
		);
		if (!by && caret !== wroteTo.current) wroteTo.current = undefined;
		const now =
			el.selectionStart === el.selectionEnd
				? typedAt(el.value, el.selectionStart, known())
				: undefined;
		const all = mentionsIn(el.value, known());
		/** The reference that stands where one is typed. */
		const there = all.find(({ from }) => from === now?.from);
		// Whoever listens hears that what was written has become one, once it is behind the caret.
		const written = all.find(
			({ to, mention }) => mention.isWritten && to === el.selectionStart - 1,
		);
		if (by === "writing" && written) setSaid(written.mention.words);
		const was = closed.current;
		if (was && was.from !== now?.from) closed.current = undefined;
		else if (was && (was.typed ?? now?.typed) === now?.typed) return leave();
		// What is pasted was not typed to look for something, unless it is put behind an "@" that looks already.
		const goesOn =
			by === "writing" ||
			by === "deleting" ||
			(by === "paste" && at !== undefined && at.from === now?.from);
		if (!by && at?.typed !== now?.typed) takeBack();
		// After an undo what stands in its place is something else.
		if (by && !goesOn) offered.current = undefined;
		// With the caret in a name that stands there nothing opens: whoever wants to change it writes.
		if (!now) leave();
		// So it is with a space that is taken away behind one.
		else if (by === "deleting" && there?.to === el.selectionStart) leave();
		else if (goesOn) {
			setAt(now);
			if (now.typed !== "") offered.current = undefined;
			else if (by === "writing") {
				begun.current = now.from;
				// Else the same name a second time would be no news.
				setSaid("");
			}
			if (there) begun.current = undefined;
		} else if (at?.typed !== now.typed) leave();
	};
	/** What was typed for this row. The answer can be of a moment ago, and the sentence behind the name written since. */
	const typedFor = (one: Referable) => {
		const { typed = "" } = at ?? {};
		const shown = answer?.typed ?? typed;
		if (typed === shown || isBegun(typed, one)) return typed;
		// They can have taken letters back too, and what they wrote behind a space then is of the sentence.
		const other = [...shown].findIndex((sign, n) => sign !== typed[n]);
		const both = other < 0 ? shown : shown.slice(0, other);
		const [rest] = typed.slice(both.length).split(/\s/, 1);
		if (other >= 0 && both.endsWith(" ")) return both.trimEnd();
		const word = both + rest.replace(ENDS, "");
		// "Clone 7 o" has become "Clone 7 or not".
		const before = word.slice(0, Math.max(word.lastIndexOf(" "), 0));
		return rest && before && !isBegun(word, one) && isBegun(before, one)
			? before
			: word;
	};
	/** Where a name ends that stands there. Only as much of it is known as begins one: "Clone 7 of plat" of "Clone 7 of plat B". */
	const endWith = (
		one: Referable,
		{ from, to }: { from: number; to: number },
	) => {
		const text = field.current?.value ?? "";
		return to + wordsOf(one, text.slice(from + 1, to), text.slice(to)).length;
	};
	const pick = (one: Referable) => {
		const el = field.current;
		if (!el || !at) return;
		// Where the name was typed to that the rows are for. The caret can have been put elsewhere since, without a word to the page.
		const meant = typedFor(one);
		const typedTo = at.from + 1 + meant.length;
		const after = el.value.slice(typedTo);
		const to = opened.current && endWith(one, opened.current);
		// A stretch that it does not have stays, and is told next: "@RNA-O2:70-80" was meant for "RNA-012", which ends before that.
		const bare = (some: string) =>
			one.range ? some : some.replace(/:\d[\d.–-]*$/, "");
		const word = bare(rest);
		/** Words, or signs, that are its own. */
		const ownIn = (some: string) =>
			wordsOf(one, meant, some) || signsOf(one, meant, some);
		// Behind an "@" that was only now written stands nothing that belongs to it, but what they have written since the row was offered.
		const ends =
			begun.current === at.from
				? [ownIn(at.typed.slice(meant.length))]
				: [
						word + ownIn(after.slice(word.length)),
						stood.current ? restOf(el.value, typedTo, stood.current) : "",
						bare(endOf(one, meant, after)),
						// What was meant by all that stands there takes the place of it: "Figure 1", with the caret behind "Figure".
						// The answer can be of what stood there a moment ago, so what goes on is found again by its words.
						answer?.goesOn !== undefined &&
						after.endsWith(answer.goesOn) &&
						answer.near?.some((it) => keyOf(it) === keyOf(one))
							? after.slice(0, after.length - answer.goesOn.length)
							: "",
					];
		const goes = Math.max(0, ...ends.map(({ length }) => length));
		take(one, at.from, to ?? typedTo + goes);
	};
	/** Its words take the place of what stands there. */
	const take = (one: Referable, from: number, end: number) => {
		const el = field.current;
		if (!el) return;
		const caret = el.selectionStart;
		const spoken = spokenOf(el.value, known());
		const words = wordsFor(one, spoken);
		add({ ...one, words });
		setSaid(words);
		offered.current = undefined;
		// What is left of an old one is no end of this one.
		stood.current = undefined;
		const stays = el.value.slice(end);
		closed.current = { from, typed: words.slice(1) };
		leave();
		el.focus();
		const { length } = el.value;
		el.setSelectionRange(from, length - stays.length);
		const space = isApart(stays) ? "" : " ";
		// The browser's own way to write, so that an undo takes it back like anything that was typed.
		document.execCommand("insertText", false, words + space);
		spaced.current = space ? from + words.length : undefined;
		// The list was opened from another place in the text, or they have gone on since: there the person writes on.
		if (from < caret && caret <= end) return;
		const back = caret > end ? el.value.length - (length - caret) : caret;
		el.setSelectionRange(back, back);
	};
	now.pick = pick;
	const stood = useRef<Changed>(undefined);
	/** The text is about to change. */
	const changes = ({ inputType }: InputEvent) => {
		const el = field.current;
		if (!el) return;
		const { value, selectionStart, selectionEnd } = el;
		stood.current = AT_THE_CARET.test(inputType)
			? changedAt(stood.current, value, [selectionStart, selectionEnd], known())
			: undefined;
	};
	/** It has changed. */
	const hasChanged = () => {
		const el = field.current;
		if (!el) return;
		// An undo gives back what was selected too, and the next letter goes in its place.
		stood.current = leftOf(stood.current, el.value, el.selectionEnd);
	};
	/** The space that a pick wrote, while the caret is behind it: a sign that belongs to the word before takes its place. */
	const spaced = useRef<number>(undefined);
	const closesUp = (event: InputEvent) => {
		const el = field.current;
		const at = spaced.current;
		spaced.current = undefined;
		const { inputType, data } = event;
		if (!el || at === undefined || inputType !== "insertText" || !data) return;
		if (el.selectionStart !== at + 1 || el.selectionEnd !== at + 1) return;
		if (el.value[at] !== " " || !CLOSES.test(data)) return;
		event.preventDefault();
		el.setSelectionRange(at, at + 1);
		document.execCommand("insertText", false, data);
	};
	/** The "@" that "Attach" wrote, with the space before it: it goes again where nothing is picked. */
	const offered = useRef<{ from: number; text: string }>(undefined);
	const offer = (typed = "") => {
		const el = field.current;
		if (!el || !refers) return;
		// The button that opened the list closes it.
		if (isOpen || waits) return close();
		el.focus();
		// What is selected stays: it was not to be replaced.
		const from = el.selectionEnd;
		el.setSelectionRange(from, from);
		const text = /(^|\s)$/.test(el.value.slice(0, from)) ? "@" : " @";
		offered.current = { from, text };
		document.execCommand("insertText", false, text);
		if (typed) document.execCommand("insertText", false, typed);
	};
	/** What was chosen elsewhere stands where the caret is, apart from the words around it. */
	const put = (one: Referable) => {
		const el = field.current;
		if (!el || !refers) return false;
		close();
		const words = wordsFor(one, spokenOf(el.value, known()));
		add({ ...one, words });
		setSaid(words);
		el.focus();
		// What is selected stays: it was not to be replaced.
		const from = el.selectionEnd;
		el.setSelectionRange(from, from);
		const before = /(^|\s)$/.test(el.value.slice(0, from)) ? "" : " ";
		const space = isApart(el.value.slice(from)) ? "" : " ";
		closed.current = { from: from + before.length, typed: words.slice(1) };
		document.execCommand("insertText", false, before + words + space);
		spaced.current = space ? el.selectionEnd - 1 : undefined;
		// They write on behind the space that stands there already.
		const end = el.selectionEnd;
		if (!space && /\s/.test(el.value[end] ?? ""))
			el.setSelectionRange(end + 1, end + 1);
		return true;
	};
	const takeBack = () => {
		const el = field.current;
		const written = offered.current;
		offered.current = undefined;
		if (!el || !written) return;
		const { from, text } = written;
		const to = from + text.length;
		if (at?.from !== to - 1 || !el.value.startsWith(text, from)) return;
		if (document.activeElement !== el) {
			// The command would go to the field where the person is by now.
			el.setRangeText("", from, to);
			el.dispatchEvent(
				new InputEvent("input", {
					inputType: "deleteContentBackward",
					bubbles: true,
				}),
			);
			return;
		}
		// The caret stays where the person has gone with it.
		const { selectionStart, selectionEnd, selectionDirection } = el;
		const stays = (n: number) =>
			n <= from ? n : Math.max(from, n - text.length);
		el.setSelectionRange(from, to);
		document.execCommand("delete");
		el.setSelectionRange(
			stays(selectionStart),
			stays(selectionEnd),
			selectionDirection,
		);
	};
	// The box takes something else now, the answer to a question: the list does not come back by itself after it.
	const isReferring = refers !== undefined;
	// biome-ignore lint/correctness/useExhaustiveDependencies: only where that changes
	useEffect(() => {
		if (isReferring) return;
		takeBack();
		leave();
	}, [isReferring]);
	const takes = refers !== undefined;
	const heard = useRef({ closesUp, offer, put, takes, changes, hasChanged });
	heard.current = { closesUp, offer, put, takes, changes, hasChanged };
	useEffect(() => {
		const el = field.current;
		const before = (event: InputEvent) => {
			heard.current.changes(event);
			heard.current.closesUp(event);
		};
		const after = () => heard.current.hasChanged();
		const refer = (event: Event) => {
			const { detail } = event as CustomEvent<string | Referable | null>;
			if (!detail || typeof detail === "string")
				heard.current.offer(detail ?? "");
			else if (heard.current.put(detail)) event.preventDefault();
		};
		el?.addEventListener("beforeinput", before);
		el?.addEventListener("input", after);
		el?.addEventListener(REFER, refer);
		// It can be let go anywhere on the card: in the words it stands where it was let go, and else where the caret is.
		const card = el?.closest<HTMLElement>('[data-slot="composer"]');
		const over = (event: DragEvent) => {
			if (!card || !dragged || !heard.current.takes) return;
			event.preventDefault();
			if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
			card.dataset.over = "";
		};
		// From one thing on the card to the next one it is still over it.
		const out = ({ clientX, clientY }: DragEvent) => {
			const box = card?.getBoundingClientRect();
			const isIn =
				box &&
				clientX > box.left &&
				clientX < box.right &&
				clientY > box.top &&
				clientY < box.bottom;
			if (!isIn) delete card?.dataset.over;
		};
		const drop = (event: DragEvent) => {
			if (!el || !card || !dragged || !heard.current.takes) return;
			event.preventDefault();
			delete card.dataset.over;
			const at = document.caretPositionFromPoint?.(
				event.clientX,
				event.clientY,
			);
			if (at?.offsetNode === el) el.setSelectionRange(at.offset, at.offset);
			heard.current.put(dragged);
		};
		card?.addEventListener("dragover", over);
		card?.addEventListener("dragleave", out);
		card?.addEventListener("drop", drop);
		return () => {
			card?.removeEventListener("dragover", over);
			card?.removeEventListener("dragleave", out);
			card?.removeEventListener("drop", drop);
			el?.removeEventListener("beforeinput", before);
			el?.removeEventListener("input", after);
			el?.removeEventListener(REFER, refer);
		};
	}, [field]);
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
		// The key that opens a list anywhere.
		if (key === "ArrowDown" && altKey && !isOpen) {
			const caret = field.current?.selectionStart ?? 0;
			// What was meant may still be on its way.
			const canOpen = (one: LeftName) => canPick(one) || one.isEarly;
			const some = left.filter(canOpen);
			// That whose reason is shown, which names the key, or else the last before the caret.
			const one =
				(told && canOpen(told) ? told : undefined) ??
				around(caret) ??
				some.filter(({ from }) => from < caret).at(-1) ??
				some[0];
			if (one && canOpen(one)) {
				event.preventDefault();
				return choose(one);
			}
		}
		if (!isOn || altKey || ctrlKey || metaKey || shiftKey) return;
		// The list is on its way: what it would close is closed.
		if (key === "Escape" && waits && !isOpen) {
			event.preventDefault();
			return close();
		}
		const picks = key === "Enter" || key === "Tab";
		if (waits && picks) {
			// What the list will say is on its way: an Enter that was meant for it does not send half a sentence.
			event.preventDefault();
			// Whoever types fast has seen the row that is chosen, and it is still what they are typing.
			const seen = isOpen && !isMended ? found[active] : undefined;
			if (seen?.name.toLowerCase().startsWith(typed.toLowerCase())) pick(seen);
			else early.current = { typed, key };
			return;
		}
		// The first Enter was meant for the list. The second one sends.
		if (isOpen && answer?.failed && key === "Enter" && again !== typed) {
			event.preventDefault();
			setAnswer(undefined);
			setAgain(typed);
			return;
		}
		if (!isOpen || found.length === 0) return;
		const by = { ArrowDown: 1, ArrowUp: -1 }[key];
		if (by) go((active + by + found.length) % found.length);
		else if (picks) pick(found[active]);
		else return;
		event.preventDefault();
	};
	const close = () => {
		if (at) closed.current = { from: at.from };
		takeBack();
		leave();
	};
	const optionId = (n: number) => `${listId}-${n}`;
	const canChoose = left.some((one) => one.from === over && canPick(one));
	return {
		left,
		/** That of them whose reason or list is there. */
		on: told?.from ?? (isOpen ? opened.current?.from : undefined),
		/** The pointer is over something else then, and what the caret is in can be out of sight. */
		scrolled: () => {
			goneFrom();
			const one = inside === undefined ? undefined : around(inside);
			const sign = one && signOf(field.current, one.from);
			const box = field.current?.getBoundingClientRect();
			if (!sign || !box) return;
			const { top, bottom } = sign.getBoundingClientRect();
			if (bottom <= box.top || top >= box.bottom) setInside(undefined);
		},
		field: refers && {
			"aria-autocomplete": "list" as const,
			style: canChoose ? { cursor: "pointer" } : undefined,
			onPointerMove: (event: PointerEvent) =>
				event.buttons ? goneFrom() : points(under(event)?.from),
			onPointerLeave: () => points(),
			onClick: (event: MouseEvent) => {
				const el = field.current;
				const one = under(event);
				if (one && canPick(one) && el?.selectionStart === el?.selectionEnd)
					choose(one);
			},
			"data-lists": isOpen ? "" : undefined,
			"aria-controls": isOpen ? listId : undefined,
			"aria-activedescendant":
				isOpen && found.length > 0 ? optionId(active) : undefined,
			onKeyDown,
			onSelect: () => moved(),
			// A reference is one word, whatever it is made of.
			onDoubleClick: () => {
				const el = field.current;
				const all = el ? mentionsIn(el.value, known()) : [];
				const one = all.find(
					({ from, to }) =>
						el && from <= el.selectionStart && el.selectionStart < to,
				);
				if (one) el?.setSelectionRange(one.from, one.to);
			},
			onBlur: () => {
				takeBack();
				leave();
				setInside(undefined);
			},
		},
		moved,
		list: refers && (
			<>
				<MentionList
					id={listId}
					isOpen={isOpen}
					field={field}
					typed={typed}
					found={found}
					halves={halves}
					more={answer?.more}
					failed={answer?.failed && (again === typed ? "again" : "once")}
					active={active}
					onActive={go}
					optionId={optionId}
					onPick={pick}
					onClose={close}
				/>
				{told && (
					<LeftTip
						id={`${listId}-left`}
						field={field}
						left={told}
						onPointer={(isOn) => {
							if (!isOn) return points();
							clearTimeout(goes.current.wait);
							goes.current = { to: told.from };
						}}
						onChoose={
							canPick(told)
								? () => {
										if (!told.meant?.isOnly) return choose(told);
										const { one } = told.meant;
										setNone(undefined);
										goneFrom();
										setInside(undefined);
										take(one, told.from, endWith(one, told));
									}
								: undefined
						}
						onClose={() => {
							goneFrom();
							setInside(undefined);
						}}
					/>
				)}
				<span aria-live="polite" className="sr-only select-none">
					{!isOpen
						? said
						: found.length > 0
							? `${opened.current ? `${value.slice(opened.current.from + 1, opened.current.to)}: ` : ""}${found.length}${answer?.more ? " or more" : ""} to pick from`
							: halves.length > 0
								? nameIn(halves[0], typed)
								: answer?.failed
									? ""
									: "Looking…"}
				</span>
			</>
		),
	};
}
