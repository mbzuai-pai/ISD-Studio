// A name behind "@" that refers to nothing (docs/design/workspace-interaction.md, section 2, "@"): a slip, half a name, or one that
// several things have. It is underlined like a word that is misspelt, and says why where the pointer or the caret comes to it. It
// stops nobody: most of what begins with "@" elsewhere is no name at all.
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Kbd } from "@/components/ui/kbd";
import { formatShortcut } from "../shortcuts";
import {
	endsIn,
	halfRange,
	isNameLike,
	isNameOf,
	isQuantity,
	type Left,
	leftIn,
	lineAt,
	type Mention,
	nameAt,
	type Referable,
	reachOf,
	stretchedAt,
	stretchIn,
} from "./mentions";
import { usePortalContainer } from "./portal";
import type { Found } from "./useReferring";

/** What opens the list for the name that the caret is in, as it opens any list. */
export const CHOOSE_KEY = "Alt+ArrowDown";
/** So long nothing is written before Studio looks for what stands there. */
const PAUSE = 250;
/** So long an answer holds: what was not there can have come since. */
const HOLDS = 10_000;
/** A message can refer to so many things, and nobody writes more by hand. */
const MOST = 32;
/** A name can have spaces: as many words of it are looked for where the first ones begin too many names. */
const WORDS = 4;
/** And in writing without spaces so many beginnings, for each is a question. */
const NAMES = 8;

const NOTHING: Told = { found: [] };
/** What was found, and for what. */
type Answer = Found & { asked?: string };
type Told = Answer & {
	/** Of what this is said: the words that stand there. */
	name?: string;
	/** It is a name after all. */
	isWhole?: boolean;
	/** Of a name with a stretch: what it is a stretch of, and the first position that this does not have. */
	of?: Referable;
	beyond?: number;
};
export type LeftName = Left & {
	found: readonly Referable[];
	why: string;
};

/** Why this name refers to nothing, or undefined where that is not known. */
function whyOf(name: string, { found, more, of, beyond }: Told) {
	const all = found.filter((one) => isNameOf(`@${name}`, one));
	const stretch = stretchIn(name);
	if (all.length > 0)
		return `${more || all.length === 1 ? "Several" : all.length} things here are called \u201c${(all[0].range && stretch?.of) || name}\u201d`;
	if (of && stretch) {
		const whole = `\u201c${of.name}\u201d`;
		if (of.kind !== "record") return `${whole} has no positions`;
		if (stretch.from === 0) return `${whole} begins at 1`;
		if (beyond !== undefined) return `${whole} ends before ${beyond}`;
		if (stretch.isOpen) return `\u201c${name}\u201d has no end yet`;
		return `\u201c${name}\u201d ends before it begins`;
	}
	// The answer had things that no message can refer to, and only its beginning came.
	if (found.length === 0 && more) return undefined;
	return `\u201c${name}\u201d refers to nothing here`;
}
/** What ends a sentence, or a part of one, and no name. */
const ENDS = /[.,;:!?)\]}"'”’»，。、；：！？）」』】]+$/;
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
/** What can be picked, and not only where a stretch is missing its end. */
export const canPick = ({ name, found }: Pick<LeftName, "name" | "found">) =>
	found.some((one) => halfRange(name, one) === undefined);
/** The thing whose whole name stands there, and what the first question found. */
export async function wholeAt(
	text: string,
	one: Left,
	ask: (typed: string) => Promise<Found>,
	isOver: () => boolean = () => false,
) {
	let first: Answer | undefined;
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
		const answer = { ...(await ask(name)), asked: name };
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
		!canPick({ name: one.name, found: first?.found ?? [] })
	) {
		const { found } = await ask(stretch.of);
		isNamed = found.some((it) => isNameOf(`@${stretch.of}`, it));
	}
	return { first, whole, isNamed: isNamed && !whole };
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
	look?: (typed: string) => Promise<Found>;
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
		const comes = () => setCame((n) => n + 1);
		el?.addEventListener("focus", comes);
		return () => el?.removeEventListener("focus", comes);
	}, [field]);
	/** By what stands there, and by its first word for as long as more is written behind it. */
	const [told, setTold] = useState<ReadonlyMap<string, Told>>(new Map());
	const asked = useRef(new Map<string, { at: number; it: Promise<Found> }>());
	const latest = useRef({ onWhole });
	latest.current = { onWhole };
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
		if (!first) return;
		const ask = (typed: string) => {
			const was = asked.current.get(typed);
			if (was && Date.now() - was.at < HOLDS) return was.it;
			const it = look(typed);
			asked.current.set(typed, { at: Date.now(), it });
			it.catch(() => asked.current.delete(typed));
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
			const name = text.slice(
				one.from + 1,
				reachOf(text, one, found, is.asked ?? one.name),
			);
			const stretch = stretchIn(name);
			const isThere =
				stretch && found.some((it) => isNameOf(`@${stretch.of}`, it));
			if (stretch && (isThere || !canPick({ name, found }))) {
				const { from, to } = stretch;
				const [all, start] = await Promise.all([
					ask(stretch.of),
					ask(`${stretch.of}:${from}`),
				]);
				const of = all.found.find((it) => isNameOf(`@${stretch.of}`, it));
				let beyond: number | undefined;
				if (of?.kind === "record" && from > 0) {
					if (!start.found.some(({ range }) => range)) beyond = from;
					else if (to > from && !stretch.isOpen) beyond = to;
				}
				is = { ...is, of, beyond };
			}
			if (!isOver) tells({ ...is, name });
		};
		const wait = setTimeout(
			() => {
				if (!field.current?.checkVisibility()) return;
				// Where Studio cannot look nothing is known, and nothing is said. Then one question is enough.
				tell(first).then(
					() => {
						for (const one of others) tell(one).catch(() => {});
					},
					() => {},
				);
			},
			own.current?.isPasted ? 0 : PAUSE,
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
	const nameOf = (one: Left, { found, asked }: Told) =>
		text.slice(one.from + 1, reachOf(text, one, found, asked ?? one.name));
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
		const name = nameOf(one, is);
		const to = one.from + 1 + name.length;
		const { found } = is;
		// "@37C" and "@Jonas" are no slips: a sign under what is right is soon under nothing that anybody reads.
		if (isQuantity(name)) return [];
		if (found.length === 0 && !is.of && !isNameLike(name)) return [];
		const why = whyOf(name, is);
		return why ? { ...one, to, name, found, why } : [];
	});
}

/** The sign of a name that is left over, in the text under the field. */
export const signOf = (field: HTMLElement | null, from: number) =>
	field?.parentElement?.querySelector<HTMLElement>(
		`[data-slot="mention-left"][data-from="${from}"]`,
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

/** Why, over the name. */
export function LeftTip({
	id,
	field,
	left,
	onClose,
}: {
	id: string;
	field: RefObject<HTMLTextAreaElement | null>;
	left: LeftName;
	onClose: () => void;
}) {
	const container = usePortalContainer();
	const anchor = useRef({
		getBoundingClientRect: () => new DOMRect(),
	});
	anchor.current.getBoundingClientRect = () =>
		signOf(field.current, left.from)?.getClientRects()[0] ?? new DOMRect();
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
					className="floating z-50 flex max-w-72 items-center gap-2 break-words rounded-md px-2 py-1 text-xs shadow-pop outline-none"
					// What is under it stays in reach.
					style={{ pointerEvents: "none" }}
				>
					{left.why}
					{canPick(left) && <Kbd>{formatShortcut(CHOOSE_KEY)}</Kbd>}
				</PopoverPrimitive.Content>
			</PopoverPrimitive.Portal>
		</PopoverPrimitive.Root>
	);
}
