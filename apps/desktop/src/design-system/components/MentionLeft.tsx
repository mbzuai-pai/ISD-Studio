// A name behind "@" that refers to nothing (docs/design/workspace-interaction.md, section 2, "@"): a slip, half a name, or one that
// several things have. It is underlined like a word that is misspelt, and says why where the pointer or the caret comes to it. It
// stops nobody: most of what begins with "@" elsewhere is no name at all.
import * as PopoverPrimitive from "@radix-ui/react-popover";
import {
	type RefObject,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { formatShortcut } from "../shortcuts";
import { LooksUpContext } from "./Cited";
import { KeepsPlace } from "./KeepsPlace";
import { KindIcon } from "./kinds";
import { keyOf } from "./MentionList";
import {
	anotherIn,
	ENDS,
	endsIn,
	halfRange,
	hasItsNumbers,
	isNameLike,
	isNameOf,
	isQuantity,
	type Left,
	leftIn,
	lineAt,
	type Mention,
	nameAt,
	named,
	type Referable,
	reachOf,
	stretchedAt,
	stretchIn,
	wordsOf,
} from "./mentions";
import { usePortalContainer } from "./portal";
import type { Found, Refers } from "./useReferring";

/** What opens the list for the name that the caret is in, as it opens any list. */
export const CHOOSE_KEY = "Alt+ArrowDown";
/** So long nothing is written before Studio looks for what stands there. */
const PAUSE = 250;
/** And no longer than this where the person writes on without a pause. */
const PAUSE_AT_MOST = 600;
/** So long the sign waits for where a record ends. Later that is told to whoever reads why. */
const END_AT_MOST = 300;
/** So long an answer holds: what was not there can have come since. */
const HOLDS = 10_000;
/** A message can refer to so many things, and nobody writes more by hand. */
const MOST = 32;
/** A name can have spaces: as many words of it are looked for where the first ones begin too many names. */
const WORDS = 4;
/** And in writing without spaces so many beginnings, for each is a question. */
const NAMES = 8;

const NOTHING: Told = { found: [], isEarly: true };
/** What was found, and for what. */
type Answer = Found & { asked?: string };
type Told = Answer & {
	/** That nothing begins so is known, and not yet what may have been meant. */
	isEarly?: boolean;
	/** The number behind it is not of the name: this is what the first word finds. */
	isFirst?: boolean;
	/** Nor is the stretch: "@RNA-12:70-80" is meant for "RNA-012", which ends before that. One thing is said after the other. */
	isBare?: boolean;
	/** Of what this is said: the words that stand there. */
	name?: string;
	/** It is a name after all. */
	isWhole?: boolean;
	/** Of a name with a stretch: what it is a stretch of, and the last position of that, where it is known. */
	of?: Referable;
	ends?: number;
};
export type LeftName = Left &
	Pick<Told, "found" | "near" | "isEarly"> & {
		/** For whoever listens it has the name in it, which is seen under the reason. */
		why: string;
		brief: string;
		/** What was probably meant. Of several with this name the list tells which. */
		meant?: { one: Referable; isOnly: boolean };
	};

/** Why this name refers to nothing, or undefined where that is not known. */
function whyOf(
	name: string,
	{ found, more, near, of, ends }: Told,
): string | Pick<LeftName, "why" | "brief" | "meant"> | undefined {
	const all = found.filter((one) => isNameOf(`@${name}`, one));
	const stretch = stretchIn(name);
	if (all.length > 0)
		return `${more || all.length === 1 ? "Several" : all.length} things here are called \u201c${(all[0].range && stretch?.of) || name}\u201d`;
	if (of && stretch) {
		const whole = `\u201c${of.name}\u201d`;
		if (of.kind !== "record") return `${whole} has no positions`;
		const { from, to, isOpen } = stretch;
		if (from === 0) return `${whole} begins at 1`;
		if (ends !== undefined && Math.max(from, to) > ends)
			return `${whole} ends at ${ends}`;
		if (isOpen) return `\u201c${name}\u201d has no end yet`;
		if (to < from) return `\u201c${name}\u201d ends before it begins`;
		// As it is written: "035-052" is no stretch, though the record has these positions.
		return `${whole} has no ${name.slice(stretch.of.length + 1)}`;
	}
	const [one, ...others] = found;
	// What begins so and is the only one: "tRNA-control", and "Clone 7 of".
	const isOne =
		one && others.length === 0 && !more && !stretch && hasItsNumbers(name, one);
	const [meant = isOne ? one : undefined] = near ?? [];
	if (meant) {
		// What it is in is said where it was written.
		const isApart = name.includes("/") && meant.within !== undefined;
		const all = [...(near ?? []), ...found].filter(
			(one) =>
				named(one, isApart) === named(meant, isApart) &&
				keyOf(one) !== keyOf(meant),
		);
		const label = named(meant, name.includes("/"));
		return {
			why: `Did you mean ${label}?`,
			brief: `${label}?`,
			meant: {
				one: isApart ? { ...meant, isShared: true } : meant,
				isOnly: all.length === 0 && (isApart || !meant.isShared),
			},
		};
	}
	// The answer had things that no message can refer to, and only its beginning came.
	if (found.length === 0 && more) return undefined;
	return noneOf(name);
}
const noneOf = (name: string) => ({
	why: `No ${name} in this project`,
	brief: "Not in this project",
});
/** Where the name ends that this was found for. */
export const endOfName = (
	text: string,
	one: Left,
	{ found, isFirst, isBare, asked }: Told,
) => {
	const only = isFirst ? one.first : isBare ? stretchIn(one.name)?.of : "";
	return only
		? one.from + 1 + only.length
		: reachOf(text, one, found, asked ?? one.name);
};
/** What stands there, with as many of the words behind it as a name can have. */
const namesAt = (text: string, left: Left) => {
	const words = lineAt(text, left).split(" ", WORDS);
	const names = words
		.flatMap((_, n) => endsIn(words.slice(0, n + 1).join(" ")))
		.map((name) =>
			name
				.replace(ENDS, "")
				// A stretch is looked for once it is known what it is of.
				.replace(/:\d+(?:(?:[-–]|\.\.)\d*)?$/, ""),
		)
		.filter(({ length }) => length > left.name.length);
	return [left.name, ...new Set(names)].slice(0, NAMES);
};
const isFound = ({ found, near }: Found) =>
	found.length + (near?.length ?? 0) > 0;
/** What can be picked, and not only where a stretch is missing its end. */
export const canPick = ({
	name,
	found,
	near = [],
}: Pick<LeftName, "name" | "found" | "near">) =>
	near.length > 0 || found.some((one) => halfRange(name, one) === undefined);
/** The thing whose whole name stands there, and what the first question found. */
export async function wholeAt(
	text: string,
	one: Left,
	/** What was meant is asked for only of the first word: it stands there as it is. */
	ask: (typed: string, isMeant?: boolean) => Promise<Found>,
	isOver: () => boolean = () => false,
) {
	let first: Told | undefined;
	let whole: Mention | undefined;
	let isCut = false;
	/** The name is right, and only the stretch behind it is none of it: "@RNA-012:35-520". */
	let isNamed = false;
	let asked: string | undefined;
	for (const name of namesAt(text, one)) {
		if (isOver()) break;
		// All that begins with the last one was in its answer, but not what stands behind the "/" of a dataset.
		if (
			asked !== undefined &&
			!isCut &&
			!name.slice(asked.length).includes("/")
		)
			continue;
		const answer = { ...(await ask(name, name === one.name)), asked: name };
		asked = name;
		isCut = answer.more === true;
		// Of an answer that was cut the rest can have a longer one: "Sample 1 treated", and not "Sample 1".
		whole = nameAt(text, one.from, answer.found, name) ?? whole;
		first ??= answer;
		const stretched = stretchedAt(text, one.from, answer.found, name);
		if (stretched) {
			// Without it a shorter name is not what stands there: in "@Sample 1 treated:35-520" no "Sample 1" does.
			const far = { ...(await ask(stretched)), asked: stretched };
			whole = nameAt(text, one.from, far.found, stretched);
			// Several can have the name.
			const isThere = far.found.some((it) => isNameOf(`@${stretched}`, it));
			first = isThere ? far : answer;
			isNamed = !isThere;
			break;
		}
	}
	const stretch = whole || isNamed ? undefined : stretchIn(one.name);
	if (
		stretch &&
		!isOver() &&
		!canPick({ name: one.name, found: [], ...first })
	) {
		const of = await ask(stretch.of, true);
		isNamed = of.found.some((it) => isNameOf(`@${stretch.of}`, it));
		if (!isNamed && of.near?.length)
			return { first: { ...of, isBare: true }, whole, isNamed };
	}
	if (whole || isNamed || !one.first || isOver() || (first && isFound(first)))
		return { first, whole, isNamed: isNamed && !whole };
	// The number is of the sentence: "@Controls 2 times".
	const alone = await ask(one.first, true);
	whole = nameAt(text, one.from, alone.found, one.first);
	if (alone.near?.length) return { first: { ...alone, isFirst: true }, whole };
	// Of "@Figure 9" it is known what it would be, and of "@Jonas 2" nobody knows.
	return {
		first: { found: [], isFirst: alone.found.length === 0 },
		whole,
	};
}

/** What is left over in this text, and whatever turns out to be a name after all is made a reference. */
export function useLeft({
	look,
	field,
	text,
	picked,
	own,
	isTyped,
	isOpen,
	none,
	isRead,
	onWhole,
}: {
	look?: Refers["look"];
	/** The box can be there twice, in the panel and under the canvas: the one that is not seen asks for nothing. */
	field: RefObject<HTMLTextAreaElement | null>;
	text: string;
	picked: readonly Mention[];
	/**
	 * Set where the person wrote this text, and not where a message came back: with a reference more that would be another one, and
	 * the agent would do its work twice.
	 */
	own: RefObject<{ text: string; isPasted?: boolean } | undefined>;
	/** Where a name is being typed that can still become one. */
	isTyped?: number;
	/** The list is there for that one. */
	isOpen: boolean;
	/** Where one is being typed that nothing begins with, and what was typed of it when that was known. */
	none?: { from: number; typed: string };
	/** Somebody reads why: that is looked for once more, since it may be there by now. */
	isRead: boolean;
	onWhole: (one: Mention) => void;
}): readonly LeftName[] {
	const every = useMemo(
		() => (look ? leftIn(text, picked) : []),
		[look, text, picked],
	);
	/** Whoever comes back to the box may have made what was not there. */
	const [came, setCame] = useState(0);
	useEffect(() => {
		const el = field.current;
		if (!el) return;
		const comes = () => setCame((n) => n + 1);
		el.addEventListener("focus", comes);
		// In a small window the box is behind the canvas at first, and then nothing was looked for.
		let was = el.checkVisibility();
		const seen = new ResizeObserver(() => {
			const is = el.checkVisibility();
			if (is && !was) comes();
			was = is;
		});
		seen.observe(el);
		return () => {
			el.removeEventListener("focus", comes);
			seen.disconnect();
		};
	}, [field]);
	/** By what stands there, and by its first word for as long as more is written behind it. */
	const [told, setTold] = useState<ReadonlyMap<string, Told>>(new Map());
	const asked = useRef(new Map<string, { at: number; it: Promise<Found> }>());
	/** When it is looked for at the latest. */
	const due = useRef(0);
	const looksUp = useContext(LooksUpContext);
	const latest = useRef({ onWhole, looksUp });
	latest.current = { onWhole, looksUp };
	// biome-ignore lint/correctness/useExhaustiveDependencies: another project has other names
	useEffect(() => {
		asked.current = new Map();
		setTold(new Map());
	}, [look]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: and again when the person comes back
	useEffect(() => {
		if (!look) return;
		const there = new Map(
			every
				.filter(({ from }) => from !== isTyped)
				.map((one) => [lineAt(text, one), one]),
		);
		const [first, ...others] = [...there.values()].slice(0, MOST);
		if (!first) {
			due.current = 0;
			return;
		}
		due.current ||= Date.now() + PAUSE_AT_MOST;
		const ask = (typed: string, isMeant = false) => {
			const key = `${isMeant} ${typed}`;
			const was = asked.current.get(key);
			if (was && Date.now() - was.at < HOLDS) return was.it;
			const it = look(typed, isMeant);
			asked.current.set(key, { at: Date.now(), it });
			it.catch(() => asked.current.delete(key));
			return it;
		};
		let isOver = false;
		const tell = async (one: Left) => {
			const { first, whole } = await wholeAt(text, one, ask, () => isOver);
			if (isOver) return;
			const tells = (is: Told) =>
				setTold((told) =>
					new Map(told).set(lineAt(text, one), is).set(one.name, is),
				);
			if (whole) {
				if (own.current) latest.current.onWhole({ ...whole, isWritten: true });
				const name = whole.words.slice(1);
				return tells({ name, found: [], isWhole: true });
			}
			let is: Told = first ?? { found: [] };
			const { found } = is;
			const name = text.slice(one.from + 1, endOfName(text, one, is));
			const stretch = stretchIn(name);
			const isThere =
				stretch && found.some((it) => isNameOf(`@${stretch.of}`, it));
			if (stretch && (isThere || !canPick({ name, found }))) {
				const all = await ask(stretch.of);
				if (isOver) return;
				const its = all.found.filter((it) => isNameOf(`@${stretch.of}`, it));
				const records = its.filter(({ kind }) => kind === "record");
				const [of = its[0]] = records;
				is = { ...is, of };
				// Of two with one name each can end elsewhere, and the other can be in what was cut off.
				const isOne =
					records.length === 1 &&
					!(all.more && of.isShared && !stretch.of.includes("/"));
				if (isOne) {
					const { looksUp } = latest.current;
					const it =
						looksUp?.known(of.id) ??
						(await Promise.race([
							looksUp?.look(of.id).catch(() => undefined),
							new Promise<undefined>((go) => setTimeout(go, END_AT_MOST)),
						]));
					is.ends = it?.length;
				}
			}
			if (!isOver) tells({ ...is, name });
		};
		const wait = setTimeout(
			() => {
				due.current = 0;
				if (!field.current?.checkVisibility()) return;
				// Where Studio cannot look nothing is known, and nothing is said. Then one question is enough.
				tell(first).then(
					() => {
						for (const one of others) tell(one).catch(() => {});
					},
					() => {},
				);
			},
			own.current?.isPasted
				? 0
				: Math.max(0, Math.min(PAUSE, due.current - Date.now())),
		);
		return () => {
			isOver = true;
			clearTimeout(wait);
		};
	}, [look, field, text, every, own, isTyped, came, isRead]);
	const slip = every.find(
		({ from, name }) => from === none?.from && name.startsWith(none.typed),
	)?.name;
	// It stands there also when the person goes on, before it is looked for once more.
	useEffect(() => {
		if (slip)
			setTold((told) =>
				told.has(slip) ? told : new Map(told).set(slip, NOTHING),
			);
	}, [slip]);
	const nameOf = (one: Left, is: Told) =>
		text.slice(one.from + 1, endOfName(text, one, is));
	return every.flatMap((one) => {
		const line = lineAt(text, one);
		const last = told.get(one.name);
		const is =
			told.get(line) ??
			// "@Clone 41" has no reason yet where one is known of "@Clone 27" or of "@Clone", nor where only the first of the clones are.
			(last && !last.more && (!last.name || last.name === nameOf(one, last))
				? last
				: undefined) ??
			(one.name === slip ? NOTHING : undefined);
		if (!is || is.isWhole || one.isVague) return [];
		// What was said of it holds while somebody writes on behind it, unless the list opens again.
		if (isOpen && one.from === isTyped) return [];
		const { found, near, isEarly } = is;
		const name = nameOf(one, is);
		const to = one.from + 1 + name.length;
		// Of "@Jonas 2" it is not known yet whether the number is of the name.
		if (isEarly && one.first && !isNameLike(one.first)) return [];
		// "@37C" and "@Jonas" are no slips: a sign under what is right is soon under nothing that anybody reads.
		if (isQuantity(name)) return [];
		if (found.length === 0 && !near?.length && !is.of && !isNameLike(name))
			return [];
		const why = whyOf(name, is);
		if (!why) return [];
		const { meant, ...said }: Pick<LeftName, "why" | "brief" | "meant"> =
			typeof why === "string" ? { why, brief: why } : why;
		const left = { ...one, to, name, found, near, isEarly, ...said };
		if (!meant) return left;
		const after = text.slice(to);
		// The line is under all that a pick takes the place of: also under the "B" of "Clone 7 of plat B".
		const all = {
			...left,
			to: to + wordsOf(meant.one, name, after).length,
		};
		const other = anotherIn(meant.one, name, after);
		return other ? { ...all, ...noneOf(name + other) } : { ...all, meant };
	});
}

/** The sign of a name that is left over, in the text under the field. */
export const signOf = (field: HTMLElement | null, from: number) =>
	field?.parentElement?.querySelector<HTMLElement>(
		`[data-slot="mention-left"][data-from="${from}"]`,
	);
/** How far a point is from this box. */
export const farFrom = (
	{ left, right, top, bottom }: DOMRect,
	{ clientX: x, clientY: y }: { clientX: number; clientY: number },
) =>
	Math.hypot(
		Math.max(left - x, 0, x - right),
		Math.max(top - y, 0, y - bottom),
	);
/** Whether the pointer is over it: the field lies on it and has the pointer. */
export const isOver = (
	sign: HTMLElement | null | undefined,
	{ clientX: x, clientY: y }: { clientX: number; clientY: number },
) =>
	[...(sign?.getClientRects() ?? [])].some(
		(box) =>
			box.left <= x && x <= box.right && box.top <= y && y <= box.bottom + 3,
	);

/**
 * Why, above the box at the name's place, where its list opens too: nothing that was written is covered, and what is pressed there is
 * seen.
 */
export function LeftTip({
	id,
	field,
	left,
	onChoose,
	onPointer,
	onClose,
}: {
	id: string;
	field: RefObject<HTMLTextAreaElement | null>;
	left: LeftName;
	/** It takes what it names, or where several have that name it opens their list. */
	onChoose?: () => void;
	/** The pointer has come to it, or has gone. */
	onPointer: (isOn: boolean) => void;
	onClose: () => void;
}) {
	const container = usePortalContainer();
	const anchor = useRef({
		getBoundingClientRect: () => new DOMRect(),
	});
	anchor.current.getBoundingClientRect = () => {
		const at = signOf(field.current, left.from)?.getClientRects()[0];
		const box = field.current?.closest('[data-slot="composer"]');
		if (!at || !box) return at ?? new DOMRect();
		return new DOMRect(at.x, box.getBoundingClientRect().y, at.width, 0);
	};
	return (
		<PopoverPrimitive.Root open>
			<PopoverPrimitive.Anchor virtualRef={anchor} />
			<PopoverPrimitive.Portal container={container}>
				<PopoverPrimitive.Content
					id={id}
					role="tooltip"
					data-slot="mention-left-tip"
					side="top"
					align="start"
					sideOffset={4}
					collisionPadding={8}
					updatePositionStrategy="always"
					onOpenAutoFocus={(event) => event.preventDefault()}
					onCloseAutoFocus={(event) => event.preventDefault()}
					onEscapeKeyDown={onClose}
					className={cn(
						"floating z-50 flex max-w-72 items-center gap-2 break-words rounded-md px-2 py-1 text-xs shadow-pop outline-none",
						onChoose ? "cursor-pointer" : "cursor-default",
					)}
					// The field keeps the keyboard.
					onPointerDown={(event) => event.preventDefault()}
					onMouseDown={(event) => event.preventDefault()}
					onPointerEnter={() => onPointer(true)}
					onPointerLeave={() => onPointer(false)}
					onClick={onChoose}
				>
					<KeepsPlace of={left.from} />
					{left.meant && (
						<KindIcon
							kind={left.meant.one.kind}
							className="size-4 shrink-0 text-quiet"
						/>
					)}
					<span className="min-w-0">{left.brief}</span>
					{onChoose && <Kbd>{formatShortcut(CHOOSE_KEY)}</Kbd>}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
