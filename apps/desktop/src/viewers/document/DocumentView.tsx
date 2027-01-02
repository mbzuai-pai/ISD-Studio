// The document viewer: a Markdown file as a page to read, in which words are found. What it can do is in
// `docs/design/design-system.md`, section 6.
import { ArrowDown, ArrowUp, Undo2 } from "lucide-react";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { growingButton } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import {
	DocumentContext,
	type InDocument,
	Markdown,
} from "@/design-system/components/Markdown";
import { markdown } from "@/design-system/markdown";
import { asHtml } from "@/design-system/markdownCopy";
import { lettersMarked } from "@/design-system/markedCopy";
import { isMod } from "@/design-system/shortcuts";
import { cn } from "@/lib/utils";
import { CopyTool, useCopying } from "../copying";
import { Finder } from "../Finder";
import { lastBefore } from "../table/table";
import { AsText } from "../text/AsText";
import { FIND } from "../text/text";
import {
	type Change,
	changesIn,
	keysAfter,
	nearAt,
	newIn,
	nowAt,
} from "./changed";
import { around, marks, placesOf } from "./finding";
import { Headings } from "./Headings";
import { type Held, heldAt, topOf } from "./lines";
import { DocumentPicture, LargePicture, type Pictures } from "./pictures";
import {
	namesIn,
	outlineOf,
	partsOf,
	pathOf,
	readable,
	stillThere,
	toldBeside,
} from "./reading";
import { letterIn, lettersTo } from "./selected";
import { type New, nextKey, useNews, wordsOf } from "./useNews";

/** So long after the last letter it is looked for, in ms. */
const TYPES = 120;
/** So far under the edge a place is brought that was not in sight, as a part of the height. */
const DOWN = 1 / 3;
/** In a document of no more parts than this nothing is too much to be marked as new. */
const FEW = 3;
/** So many headings are listed at most, as long as some of them stand under others. */
const LISTED = 200;
/** So near to an edge nothing counts as in sight, in pixels. */
const NEAR = 24;

/** How somebody has it before them: the line of the file at the head of the view, and what they look for. */
export type Look = {
	line: number;
	words: string;
	/** The line with the place that they were on, of those that have the words. */
	hit?: number;
	/** What they changed to this with: the keys stay on the button, and after the pointer they are in the text. */
	by?: "keys" | "pointer";
};
/** A place in the document, by the block that stands there, and how far under the edge that begins. */
type Place = {
	at: number;
	down: number;
	/** What they pressed on there. */
	pressed?: HTMLElement | null;
};
/** One end of a selection: the block, and how many of its letters stand before it. */
type Spot = { at: number; letters: number };
/** Or it is a place outside of the document. */
type End = Spot | { node: Node; offset: number };

export function DocumentView({
	name,
	text,
	pictures,
	turn = 0,
	start,
	where,
	title,
	onText,
	onTell,
	onSay,
}: {
	name: string;
	/** As it stands in the file. Where that has changed, the newer text takes its place, and somebody stays where they are. */
	text: string;
	/** Those that it names; without them each is a link. */
	pictures?: Pictures;
	/** With another one they are read again. */
	turn?: number;
	start?: Look;
	/** Given what tells how somebody has it before them, for as long as it is shown. */
	where: RefObject<(() => Look) | undefined>;
	/** What has to be known of the file. */
	title?: ReactNode;
	/** It is to be shown as the text that it is. */
	onText: (now: Look) => void;
	/** For who listens. */
	onTell: (what: string) => void;
	/** And for who looks too. */
	onSay: (why: string) => void;
}) {
	const area = useRef<HTMLElement>(null);
	const page = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLInputElement>(null);
	const switches = useRef<HTMLButtonElement>(null);
	/** What is drawn: a newer text is, once it is known where somebody is in this one. */
	const [drawn, setDrawn] = useState(text);
	const {
		text: shown,
		hasFront,
		named,
	} = useMemo(() => readable(drawn), [drawn]);
	const parts = useMemo(() => partsOf(shown), [shown]);
	/** What each block is drawn by: one that only stands elsewhere now keeps the keys, its wrapped lines and what is open over it. */
	const [drawnBy, setDrawnBy] = useState<readonly number[]>(() =>
		parts.map((_, at) => at),
	);

	// ---- Where the view is ----
	/** Each block of the text is one element. */
	const blocks = () => [...(page.current?.children ?? [])];
	const edge = () => area.current?.getBoundingClientRect().top ?? 0;
	const firstInSight = () =>
		blocks().findIndex(
			(one) => one.getBoundingClientRect().bottom > edge() + 1,
		);
	/**
	 * What stands at the head of the view stays there, whatever comes over it: a picture, or other lines in a pane of another width. Of a
	 * block it is kept how far down the page it was, and not in the view: somebody can scroll at the same moment.
	 */
	const held = useRef<{ at: Element; down: number; top: number }>(undefined);
	const downTo = (one: Element) =>
		one.getBoundingClientRect().top -
		(page.current?.getBoundingClientRect().top ?? 0);
	const keeps = () => {
		const view = area.current;
		if (!held.current?.at.isConnected || !view) return;
		const { at, down, top } = held.current;
		const now = downTo(at);
		// Of a page that got shorter the system may have taken some already, at its end.
		const isAtEnd = view.scrollTop + view.clientHeight > view.scrollHeight - 1;
		const from = isAtEnd ? Math.max(top, view.scrollTop) : view.scrollTop;
		if (now !== down) view.scrollTop = from + now - down;
		held.current = { at, down: now, top: view.scrollTop };
	};
	const holds = () => {
		keeps();
		const view = area.current;
		const all = blocks();
		const first = firstInSight();
		const topOf = (one: Element) => one.getBoundingClientRect().top - edge();
		// One that is cut by the edge can grow above it.
		const at =
			[...(all[first]?.querySelectorAll("li, tr") ?? []), all[first + 1]].find(
				(one) =>
					one && view && topOf(one) >= 0 && topOf(one) < view.clientHeight,
			) ?? all[first];
		held.current =
			view?.scrollTop && at
				? { at, down: downTo(at), top: view.scrollTop }
				: undefined;
	};
	// Of what is drawn: where the file is empty now, it has still to be seen who had the keys in it.
	const isEmpty = !drawn.trim();
	const moves = useEffectEvent(() => keeps());
	useEffect(() => {
		if (isEmpty || !page.current) return;
		const watches = new ResizeObserver(() => moves());
		watches.observe(page.current);
		return () => watches.disconnect();
	}, [isEmpty]);
	/** In which lines a block stands, without the empty ones over and under it. */
	const linesOf = (at: number) => {
		const { begins, text } = parts[at] ?? { begins: 0, text: "" };
		const over = text.split("\n").findIndex((one) => one.trim());
		return {
			first: begins + Math.max(over, 0),
			count: text.trim().split("\n").length,
		};
	};
	// At its very beginning nothing is passed by, also where empty lines stand there. A long list is one block: how far down it somebody
	// is tells the line, nearly.
	const lineInSight = () => {
		const at = firstInSight();
		const box = blocks()[at]?.getBoundingClientRect();
		if (!area.current?.scrollTop || !box) return 0;
		const { first, count } = linesOf(at);
		const passed = Math.max(edge() - box.top, 0) / box.height;
		return passed * count < 1
			? (parts[at]?.begins ?? 0)
			: first + Math.min(Math.round(passed * count), count - 1);
	};
	const goesToBlock = (at: number) => {
		const block = blocks()[at];
		if (!block || !area.current) return;
		area.current.scrollTop +=
			block.getBoundingClientRect().top -
			area.current.getBoundingClientRect().top -
			NEAR / 2;
		// A picture can come before the system tells of it that somebody is elsewhere.
		holds();
	};
	/** The line of what somebody was on in the text, until it is looked for here. */
	const hit = useRef(start?.hit);
	const blockOf = (line: number | undefined) =>
		line === undefined
			? undefined
			: blocks()[
					lastBefore(
						parts.map(({ begins }) => begins),
						line,
					)
				];
	const begun = useEffectEvent(() => {
		// Who changed from the text to this goes on here.
		if (start?.by === "keys") switches.current?.focus();
		else if (start?.by) area.current?.focus({ preventScroll: true });
		if (start?.line) {
			const at = lastBefore(
				parts.map(({ begins }) => begins),
				start.line,
			);
			goesToBlock(at);
			const { first, count } = linesOf(at);
			const height = blocks()[at]?.getBoundingClientRect().height ?? 0;
			if (area.current && start.line > first)
				area.current.scrollTop += (height * (start.line - first)) / count;
		}
	});
	useLayoutEffect(() => begun(), []);

	// ---- A way back ----
	const placeNow = (): Place => {
		const at = Math.max(firstInSight(), 0);
		const top = blocks()[at]?.getBoundingClientRect().top ?? 0;
		return { at, down: top - edge() };
	};
	/** Where somebody was before they followed a link or went on to what they found, until they are there again. */
	const [way, setWay] = useState<Place>();
	const offBy = ({ at, down }: Place) =>
		(blocks()[at]?.getBoundingClientRect().top ?? 0) - edge() - down;
	const goesBack = () => {
		if (!way || !area.current) return;
		area.current.scrollTop += offBy(way);
		setWay(undefined);
		const at = way.pressed?.isConnected ? way.pressed : area.current;
		at.focus({ preventScroll: true });
	};
	const [isNear, setNear] = useState(false);
	const passes = () => {
		if (!way) return;
		const isNear = Math.abs(offBy(way)) < (area.current?.clientHeight ?? 0) / 2;
		// Who goes through what they found can pass it on their way.
		if (isNear && !words) setWay(undefined);
		else setNear(isNear);
	};
	const passesNow = useEffectEvent(() => passes());
	// biome-ignore lint/correctness/useExhaustiveDependencies: nobody may have been moved by it
	useEffect(() => passesNow(), [way]);

	/** One of its pictures, seen large. */
	const [large, setLarge] = useState<{
		path: string;
		alt: string;
	}>();

	// ---- A file that changes ----
	const {
		setNews,
		marksAgain,
		off,
		next: nextNews,
	} = useNews(page, area, large !== undefined);
	const before = useRef<{
		/** What stood at the head of the view, and the text of each block there; nothing for who was at the very beginning. */
		held?: Held;
		had: string[];
		/** What stood where the way leads back to. */
		way?: Held;
		/** The heading that somebody had gone to, if they have not gone on since. */
		picked?: number;
		/** Which blocks are other ones now, and the words that stood in those of which it is told that they are new. */
		changes: Change[];
		words?: string[][];
		/** What was found and somebody was on: in which block, and which one in that; and how far down the view. */
		on?: Place & { nth: number };
		marked?: { from: End; to: End; words: string; isBackward: boolean };
		hasKeys: boolean;
	}>(undefined);
	const blockWith = (node: Node) =>
		blocks().findIndex((one) => one.contains(node));
	/** Where a selection ends: in a block, or at a place outside of the document, which stays as it is. */
	const endOf = (node: Node, offset: number, isLast: boolean): End => {
		if (!page.current?.contains(node)) return { node, offset };
		// Of all that is marked the page itself is both ends.
		if (node === page.current) {
			const at = isLast ? offset - 1 : offset;
			const block = blocks()[at];
			return {
				at,
				letters:
					isLast && block
						? lettersTo(block, block, block.childNodes.length)
						: 0,
			};
		}
		const at = blockWith(node);
		return { at, letters: lettersTo(blocks()[at], node, offset) };
	};
	const comes = useEffectEvent(() => {
		if (text === drawn) return;
		const from = area.current?.scrollTop ? firstInSight() : -1;
		const all = blocks();
		const now = partsOf(readable(text).text).map(({ text }) => text);
		const changes = changesIn(
			parts.map(({ text }) => text),
			now,
		);
		const others = changes.reduce((n, { now: [a, b] }) => n + b - a, 0);
		const place = found?.places[nth];
		const at = place ? blockWith(place.startContainer) : -1;
		const marked = getSelection();
		const range = marked?.rangeCount ? marked.getRangeAt(0) : undefined;
		const isHere =
			range &&
			page.current &&
			!range.collapsed &&
			range.intersectsNode(page.current);
		const held = from < 0 ? undefined : heldAt(all, from, edge(), changes);
		before.current = {
			held,
			had: held
				? parts.slice(from, from + held.had.length).map(({ text }) => text)
				: [],
			way: way && heldAt(all, way.at, edge() + offBy(way), changes),
			picked:
				picked.current?.top === area.current?.scrollTop
					? picked.current?.at
					: undefined,
			// Of another document nobody has to be told what is new in it.
			words:
				others > FEW && others > now.length / 2
					? undefined
					: changes.map(({ was }) =>
							all
								.slice(...was)
								.flatMap(wordsOf)
								.map(({ word }) => word),
						),
			changes,
			on:
				place && found && at >= 0
					? {
							at,
							down: place.getBoundingClientRect().top - edge(),
							nth: found.places
								.slice(0, nth)
								.filter((one) => all[at].contains(one.startContainer)).length,
						}
					: undefined,
			marked:
				range && marked && isHere
					? {
							from: endOf(range.startContainer, range.startOffset, false),
							to: endOf(range.endContainer, range.endOffset, true),
							words: String(marked),
							isBackward:
								marked.anchorNode === range.endContainer &&
								marked.anchorOffset === range.endOffset,
						}
					: undefined,
			hasKeys: area.current?.contains(document.activeElement) ?? false,
		};
		setDrawnBy((keys) => keysAfter(changes, keys));
		setDrawn(text);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: whenever there is another text
	useLayoutEffect(() => comes(), [text]);
	const stays = useEffectEvent(() => {
		if (!before.current) return;
		const {
			held: was,
			had,
			way: wayWas,
			picked: pickedWas,
			changes,
			words,
			on,
			marked,
			hasKeys,
		} = before.current;
		before.current = undefined;
		const all = blocks();
		if (was && area.current) {
			// By where it has gone: the same heading can stand in each part of it. Else by its text alone.
			let top = topOf(was, all, changes);
			const still =
				top === undefined ? stillThere(parts, was.from, had) : undefined;
			if (still && all[still.at])
				top =
					all[still.at].getBoundingClientRect().top - was.had[still.nth].down;
			if (top !== undefined) area.current.scrollTop += top - edge();
		}
		/** With the block where it is now, if it is there as it was. */
		const moved = <Of extends { at: number }>(one: Of) => {
			const at = nowAt(changes, one.at);
			return at === undefined ? [] : [{ ...one, at }];
		};
		if (marked) {
			const [begins, ends] = [marked.from, marked.to].map(
				(spot, nth): [Node, number] | undefined => {
					if ("node" in spot) return [spot.node, spot.offset];
					const at = nowAt(changes, spot.at);
					return at === undefined || !all[at]
						? undefined
						: letterIn(all[at], spot.letters, nth === 1);
				},
			);
			const now = getSelection();
			if (begins && ends)
				now?.setBaseAndExtent(
					...(marked.isBackward ? ends : begins),
					...(marked.isBackward ? begins : ends),
				);
			// Other words may stand now where somebody had marked some: a copy would have them.
			if (String(now) !== marked.words) now?.removeAllRanges();
		}
		// What had the keys may be gone.
		if (hasKeys && !area.current?.contains(document.activeElement))
			area.current?.focus({ preventScroll: true });
		origin.current = undefined;
		const wayTop = wayWas && topOf(wayWas, all, changes);
		if (way) {
			const at = nearAt(changes, way.at);
			const top = all[at]?.getBoundingClientRect().top;
			const down =
				top === undefined || wayTop === undefined ? way.down : top - wayTop;
			setWay({ ...way, at, down });
		}
		const pickedNow =
			pickedWas === undefined ? undefined : nowAt(changes, pickedWas);
		picked.current =
			pickedNow === undefined
				? undefined
				: { at: pickedNow, top: area.current?.scrollTop ?? 0 };
		held.current = undefined;
		holds();
		looksAgain(on, on && nowAt(changes, on.at));
		setNews((news) => [
			...news.flatMap(moved),
			...changes.flatMap(({ now: [first, end] }, nth): New[] => {
				if (!words?.[nth].length && first === end) return [];
				if (!words) return [];
				const here = all
					.slice(first, end)
					.flatMap((one, i) =>
						wordsOf(one).map(({ word }, nth) => ({ word, at: first + i, nth })),
					);
				// Nothing stands where they stood: they are gone from behind the block before.
				if (here.length === 0) {
					const at = Math.max(first - 1, 0);
					return all[at]
						? [
								{
									key: nextKey(),
									at,
									gap: first > 0 ? wordsOf(all[at]).length : 0,
								},
							]
						: [];
				}
				const { spans, gaps } = newIn(
					words[nth],
					here.map(({ word }) => word),
				);
				return [
					...spans.flatMap(([a, b]) => {
						const of = here.slice(a, b + 1);
						return of.flatMap(({ at, nth }, i): New[] => {
							if (of[i - 1]?.at === at) return [];
							const its = of.filter((one) => one.at === at);
							return [
								{ key: nextKey(), at, span: [nth, its[its.length - 1].nth] },
							];
						});
					}),
					...gaps.map((gap) => {
						const before = here[gap - 1];
						return {
							key: nextKey(),
							at: (before ?? here[0]).at,
							gap: before ? before.nth + 1 : 0,
						};
					}),
				];
			}),
		]);
		onTell(
			drawn.trim() ? "The document has changed" : "The document is empty now",
		);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: once it is drawn
	useLayoutEffect(() => stays(), [drawn]);

	const names = useMemo(() => namesIn(shown, named), [shown, named]);
	/** A picture has come, or the lines of code are wrapped now: what was marked in them stands in other elements. */
	const findsAgain = useEffectEvent(() => {
		marksAgain();
		if (!found?.places.some((one) => one.collapsed) || !page.current) return;
		const places = placesOf(page.current, found.find);
		setFound({ find: found.find, places });
		setNth(Math.min(nth, places.length - 1));
	});
	useEffect(() => {
		if (isEmpty || !page.current) return;
		const watches = new MutationObserver(() => findsAgain());
		watches.observe(page.current, { childList: true, subtree: true });
		return () => watches.disconnect();
	}, [isEmpty]);
	const isToldBeside = useMemo(() => toldBeside(parts), [parts]);
	const goesTo = useEffectEvent((at: number) => {
		const pressed = document.activeElement;
		setWay({
			...placeNow(),
			pressed: pressed instanceof HTMLButtonElement ? pressed : undefined,
		});
		// Who goes there from what they have found has gone on.
		origin.current = undefined;
		goesToBlock(at);
		const heading = blocks()[at] as HTMLElement | undefined;
		// Who listens goes on from there, and so do the keys.
		heading?.setAttribute("tabindex", "-1");
		heading?.focus({ preventScroll: true });
	});
	const headings = useMemo(
		() =>
			outlineOf(
				parts.map(({ block }) => block),
				LISTED,
			),
		[parts],
	);
	/** The one that somebody went to last, and how far down the view was then: the last ones cannot come to its head. */
	const picked = useRef<{ at: number; top: number }>(undefined);
	const headingHere = () => {
		if (picked.current?.top === area.current?.scrollTop)
			return picked.current?.at;
		const all = blocks();
		return headings
			.filter(({ at }) => all[at].getBoundingClientRect().top <= edge() + NEAR)
			.at(-1)?.at;
	};
	const opener = useRef<Element>(null);
	useLayoutEffect(() => {
		if (large || !opener.current) return;
		// It may not be there any more, where the document has changed meanwhile.
		const at = opener.current.isConnected ? opener.current : area.current;
		opener.current = null;
		(at as HTMLElement).focus({ preventScroll: true });
	}, [large]);
	const within = useMemo<InDocument>(
		() => ({
			picture:
				pictures &&
				(({ to, alt, link, isAlone }) => {
					const path = pathOf(to);
					if (path === undefined) return undefined;
					const isCaption =
						isAlone && /\S\s+\S/.test(alt) && !isToldBeside(alt);
					return (
						<DocumentPicture
							key={path}
							{...{ pictures, path, alt, turn, link, isCaption }}
							onOpen={() => {
								opener.current = document.activeElement;
								setLarge({ path, alt });
							}}
						/>
					);
				}),
			goesTo: (name) => {
				let plain = name;
				try {
					plain = decodeURIComponent(name);
				} catch {
					// It has a "%" that is only that.
				}
				const at = names.get(plain.toLowerCase());
				return at === undefined ? undefined : () => goesTo(at);
			},
		}),
		[names, pictures, turn, isToldBeside],
	);

	// ---- Finding ----
	const [words, setWords] = useState(start?.words ?? "");
	const [found, setFound] = useState<{ find: string; places: Range[] }>();
	const [nth, setNth] = useState(-1);
	/** Whoever looks for something and has gone nowhere since is brought back when they look for nothing any more. */
	const origin = useRef<Place & { top: number }>(undefined);
	/** They have gone on from there, and can come back. */
	const goesOn = () => {
		if (origin.current) setWay(origin.current);
		origin.current = undefined;
	};
	/** What was looked for last: whoever goes on after the field is empty means that. */
	const last = useRef("");
	const isWithin = (place: Range) => {
		const [box, view] = [
			place.getBoundingClientRect(),
			area.current?.getBoundingClientRect(),
		];
		return (
			view !== undefined &&
			box.top >= view.top + NEAR &&
			box.bottom <= view.bottom - NEAR
		);
	};
	const shows = (place: Range) => {
		const view = area.current;
		if (!view) return;
		if (!isWithin(place)) {
			view.scrollTop +=
				place.getBoundingClientRect().top -
				view.getBoundingClientRect().top -
				view.clientHeight * DOWN;
			holds();
		}
		// Code and tables scroll by themselves.
		const wide = place.startContainer.parentElement?.closest(".prose-wide");
		if (!wide) return;
		const [box, its] = [
			place.getBoundingClientRect(),
			wide.getBoundingClientRect(),
		];
		if (box.left < its.left + NEAR || box.right > its.right - NEAR)
			wide.scrollLeft += box.left - its.left - its.width * DOWN;
	};
	/** They were brought to what they found, and have pressed on nothing in the text since. */
	const isOnFound = useRef(false);
	const takes = (places: readonly Range[], next: number) => {
		isOnFound.current = true;
		setNth(next);
		shows(places[next]);
		const near = page.current && around(page.current, places[next]);
		onTell(`${next + 1} of ${places.length}${near ? `: ${near}` : ""}`);
	};
	const looks = () => {
		const find = words.trim() ? words : undefined;
		if (find === found?.find) return false;
		if (!find) {
			setFound(undefined);
			setNth(-1);
			if (origin.current !== undefined && area.current)
				// What stands over it can have come since.
				area.current.scrollTop = origin.current.top
					? area.current.scrollTop + offBy(origin.current)
					: 0;
			origin.current = undefined;
			return false;
		}
		if (!page.current || !area.current) return false;
		origin.current ??= { ...placeNow(), top: area.current.scrollTop };
		const places = placesOf(page.current, find);
		last.current = find;
		setFound({ find, places });
		if (places.length === 0) {
			setNth(-1);
			onTell(`Nothing has ${find}`);
			return true;
		}
		// The first one from where somebody was.
		const from =
			blockOf(hit.current)?.getBoundingClientRect().top ??
			edge() + offBy(origin.current);
		hit.current = undefined;
		const next = places.findIndex(
			(place) => place.getBoundingClientRect().top >= from,
		);
		takes(places, Math.max(next, 0));
		return true;
	};
	const looksNow = useEffectEvent(() => void looks());
	/** In the text as it is now. Nobody is brought anywhere, and who was on one of them is on the same, or on the nearest to its place. */
	const looksAgain = (on?: Place & { nth: number }, at?: number) => {
		if (!found || !page.current) return;
		const places = placesOf(page.current, found.find);
		setFound({ find: found.find, places });
		const block = blocks()[at ?? -1];
		const first = places.findIndex((one) =>
			block?.contains(one.startContainer),
		);
		if (on && first >= 0) return setNth(first + on.nth);
		const offs = places.map((one) =>
			Math.abs(one.getBoundingClientRect().top - edge() - (on?.down ?? 0)),
		);
		setNth(offs.indexOf(Math.min(...offs)));
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: a while after the last letter
	useEffect(() => {
		const timer = setTimeout(() => looksNow(), TYPES);
		return () => clearTimeout(timer);
	}, [words]);
	useEffect(() => {
		if (!found) return;
		const on = found.places[nth];
		const lets = [
			marks(
				"found",
				found.places.filter((one) => one !== on),
			),
			marks("on", on ? [on] : []),
		];
		return () => {
			for (const one of lets) one();
		};
	}, [found, nth]);
	const steps = (way: 1 | -1) => {
		if (looks() || !found?.places.length) return;
		goesOn();
		const all = found.places.length;
		takes(found.places, (nth + way + all) % all);
	};

	const lookNow = () => {
		const on = found?.places[nth];
		const at = on && isWithin(on) ? blockWith(on.startContainer) : -1;
		return { line: lineInSight(), words, hit: parts[at]?.begins };
	};
	const tellsWhere = useEffectEvent(
		(): Look => ({
			...lookNow(),
			by: area.current?.parentElement?.contains(document.activeElement)
				? "pointer"
				: undefined,
		}),
	);
	useEffect(() => {
		where.current = () => tellsWhere();
		return () => {
			where.current = undefined;
		};
	}, [where]);

	/** To what has changed out of sight. */
	const goesToNews = () => {
		const place = nextNews();
		if (!place) return;
		const here = placeNow();
		setWay((way) => way ?? here);
		origin.current = undefined;
		shows(place);
		area.current?.focus({ preventScroll: true });
	};

	// ---- Copying ----
	const { copies, isCopied, isCopying } = useCopying();
	const copy = () =>
		copies(["text/plain", "text/html"], async () => ({
			"text/plain": new Blob([text], { type: "text/plain" }),
			// What a program is told of the document is nothing for a letter.
			"text/html": new Blob([asHtml(markdown(shown).slice(hasFront ? 1 : 0))], {
				type: "text/html",
			}),
		})).then(
			(isCopied) => isCopied && onTell("The document is copied"),
			(error: Error) => onSay(error.message),
		);

	/** The first thing to press from where somebody is: what they found, have marked or pressed on, or else what is in sight. */
	const nextStop = () => {
		const isInView = (one: Range) => {
			// Where nothing is marked a range has no place of its own.
			const { top, bottom } = (
				one.collapsed ? (one.startContainer.parentElement ?? one) : one
			).getBoundingClientRect();
			const view = area.current?.getBoundingClientRect();
			return view && bottom > view.top && top < view.bottom;
		};
		const marked = getSelection();
		const range = marked?.rangeCount ? marked.getRangeAt(0) : undefined;
		const isHere = range && page.current?.contains(range.startContainer);
		const on = found?.places[nth];
		const from = [isOnFound.current ? on : undefined, isHere ? range : on].find(
			(one) => one && isInView(one),
		)?.startContainer;
		const stops = [
			...(page.current?.querySelectorAll<HTMLElement>(
				'button, [tabindex="0"]',
			) ?? []),
			// Those of what a program is told are not drawn.
		].filter((one) => one.getClientRects().length > 0);
		const next = stops.find((one) =>
			from
				? from.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING
				: one.getBoundingClientRect().top >= edge(),
		);
		return { next, end: stops[stops.length - 1] };
	};
	const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		const { key, shiftKey, altKey } = event;
		if (event.nativeEvent.isComposing || large) return;
		// A list that is open over it has its own.
		if (!event.currentTarget.contains(event.target as Element)) return;
		// Who reads on with the keys has gone on, as with the wheel.
		if (
			event.target === area.current &&
			/^(?:Page(?:Up|Down)|Arrow(?:Up|Down)|Home|End| )$/.test(key)
		)
			goesOn();
		const letter = key.toLowerCase();
		const isPlain = !shiftKey && !altKey && !isMod(event);
		if (key === "Tab" && isPlain && event.target === area.current) {
			const { next, end } = nextStop();
			if (next) event.preventDefault();
			// Behind the last one the keys leave the document, as they do from it.
			(next ?? end)?.focus({ preventScroll: !next });
		} else if (
			way &&
			event.target !== field.current &&
			((isMod(event) && key === "[") || (altKey && key === "ArrowLeft"))
		) {
			event.preventDefault();
			goesBack();
		} else if (key === "F3" || (isMod(event) && letter === "g")) {
			event.preventDefault();
			if (words) steps(shiftKey ? -1 : 1);
			else setWords(last.current);
		} else if (isMod(event) && !shiftKey && !altKey && letter === "f") {
			event.preventDefault();
			// What is marked is most likely what is looked for.
			// "10⁶" is "106" to the browser, and that would be another number.
			const letters = lettersMarked();
			const word = /[⁰¹²³⁴-⁹]/.test(letters) ? letters : String(getSelection());
			const isWord =
				event.target !== field.current &&
				word.trim() &&
				word.length <= FIND &&
				!word.includes("\n");
			if (isWord) flushSync(() => setWords(word));
			field.current?.focus();
			field.current?.select();
		} else if (
			isMod(event) &&
			letter === "a" &&
			event.target !== field.current
		) {
			event.preventDefault();
			if (page.current) getSelection()?.selectAllChildren(page.current);
		} else if (
			key === "Escape" &&
			words &&
			area.current?.contains(event.target as Element)
		) {
			event.preventDefault();
			event.stopPropagation();
			setWords("");
		} else if (key === "Escape" && !getSelection()?.isCollapsed)
			getSelection()?.removeAllRanges();
	};
	return (
		<section
			aria-label={name}
			tabIndex={-1}
			onKeyDown={onKeyDown}
			className="@container relative flex h-full min-h-0 min-w-0 flex-col overflow-clip rounded-2xl bg-ink outline-none"
		>
			{large && pictures && (
				<LargePicture
					{...{ ...large, pictures, turn, onTell, onSay }}
					document={name}
					onClose={() => setLarge(undefined)}
				/>
			)}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: a press beside what is in it leaves the keys in the document */}
			<div
				inert={large !== undefined}
				className="flex min-h-11 flex-wrap items-center gap-x-3 py-1 pr-2 pl-3"
				onMouseDown={(event) => {
					const { target, currentTarget } = event;
					// And a list of it takes the keys while it is open.
					if (
						(target as Element).closest("input, [aria-haspopup]") ||
						!currentTarget.contains(target as Element)
					)
						return;
					// A button takes the keys from nobody who has them here.
					event.preventDefault();
					const isHere = currentTarget.parentElement?.contains(
						document.activeElement,
					);
					if (!isHere || !(target as Element).closest("button"))
						area.current?.focus({ preventScroll: true });
				}}
			>
				{title && <div className="min-w-0 flex-1 basis-64">{title}</div>}
				{/* In a very narrow pane the field stands under the buttons, or the first of them would be out of sight. */}
				<div className="ml-auto flex min-w-0 shrink grow basis-100 flex-wrap items-center justify-end gap-1 @md:gap-2">
					{headings.length > 1 && (
						<Headings
							all={headings}
							onOpens={headingHere}
							onPick={(at) => {
								goesTo(at);
								picked.current = { at, top: area.current?.scrollTop ?? 0 };
							}}
							goesOnTo={() => blocks()[picked.current?.at ?? -1] as HTMLElement}
						/>
					)}
					<CopyTool
						label="Copy the document"
						isCopied={isCopied}
						isCopying={isCopying}
						onClick={copy}
					/>
					<AsText
						ref={switches}
						isOn={false}
						onPress={(by) => onText({ ...lookNow(), by })}
					/>
					<Finder
						field={field}
						where={name}
						words={words}
						onWords={setWords}
						most={FIND}
						clears="Clear"
						onEscape={() => {
							setWords("");
							area.current?.focus({ preventScroll: true });
							return true;
						}}
						count={
							found && words.trim()
								? nth < 0
									? "None"
									: `${nth + 1}/${found.places.length}`
								: undefined
						}
						isNothing={found?.places.length === 0}
						onStep={steps}
						onEnter={steps}
						onDown={() => area.current?.focus({ preventScroll: true })}
					/>
				</div>
			</div>
			<section
				ref={area}
				data-takes-keys
				data-slot="document"
				aria-label="Document"
				inert={large !== undefined}
				onScroll={() => {
					holds();
					passes();
				}}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: the keys scroll it
				tabIndex={0}
				onWheel={goesOn}
				onPointerDown={() => {
					goesOn();
					isOnFound.current = false;
				}}
				// Not every system does what `moves` does, and both of them would do it twice.
				className="focus-line min-h-0 flex-1 select-text overflow-y-auto rounded-b-2xl [overflow-anchor:none]"
			>
				<DocumentContext value={within}>
					{!isEmpty ? (
						<div
							ref={page}
							data-slot="prose"
							data-document
							data-front={hasFront ? "" : undefined}
						>
							<Markdown under={1} keys={drawnBy}>
								{shown}
							</Markdown>
						</div>
					) : (
						<p className="grid h-full place-content-center p-6 text-quiet text-sm">
							The file is empty
						</p>
					)}
				</DocumentContext>
			</section>
			{!large && (
				<div className="absolute right-5 bottom-3 flex gap-2">
					{off && (
						<Floating label={`Changed ${off}`} onClick={goesToNews}>
							{off === "above" ? (
								<ArrowUp aria-hidden />
							) : (
								<ArrowDown aria-hidden />
							)}
							<span
								aria-hidden
								className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success forced-colors:bg-[Highlight]"
							/>
						</Floating>
					)}
					{way && !isNear && (
						<Floating label="Back to where you were" onClick={goesBack}>
							<Undo2 aria-hidden />
						</Floating>
					)}
				</div>
			)}
		</section>
	);
}

/** A button over the page, which takes the keys from nobody. */
const Floating = ({
	label,
	onClick,
	children,
}: {
	label: string;
	onClick: () => void;
	children: ReactNode;
}) => (
	<Tooltip content={label}>
		<button
			type="button"
			aria-label={label}
			className={cn(
				growingButton({ size: "icon-sm" }),
				"floating relative rounded-full shadow-card",
			)}
			onMouseDown={(event) => event.preventDefault()}
			onClick={onClick}
		>
			{children}
		</button>
	</Tooltip>
);
