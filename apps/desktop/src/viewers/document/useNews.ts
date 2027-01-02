// The marks on what has come into a document, or gone from it, while somebody has it open.
import {
	type RefObject,
	useEffect,
	useEffectEvent,
	useRef,
	useState,
} from "react";
import { wordsIn } from "./changed";
import { marks, type Passage, passagesOf } from "./finding";

/** So long it is marked once it is in sight, and after so long nobody has to be led to it any more, in ms. */
const NEW = 6000;
const MET = 1000;

/** Words of a block that are new, from one up to and with another; or the one before which some are gone. */
let keys = 0;
export const nextKey = () => ++keys;
export type New = { key: number; at: number } & (
	| { span: readonly [number, number] }
	| { gap: number }
);
/** One of them, with what there is of it on the page. */
type Mark = {
	of: New;
	ranges: readonly Range[];
	/** Since when it has been in sight, and whether it has been long enough to be known. */
	since?: number;
	isMet?: boolean;
};

/** The words of a block as it is drawn. */
export const wordsOf = (block: Element) =>
	passagesOf(block).flatMap((passage) =>
		wordsIn(passage.text).map((word) => ({ ...word, passage })),
	);
function rangesOf(words: ReturnType<typeof wordsOf>, one: New) {
	if ("gap" in one) {
		const [before, after] = [words[one.gap - 1], words[one.gap]];
		if (before && before.passage === after?.passage) {
			const space = before.passage.between(before.to, after.from);
			// At the end of a line there is nothing to see of it.
			if (space.getBoundingClientRect().width > 1) return [space];
		}
		if (before) return [before.passage.between(before.to - 1, before.to)];
		return after ? [after.passage.between(after.from, after.from + 1)] : [];
	}
	// One for each passage that they stand in.
	const ranges = new Map<Passage, [number, number]>();
	for (const { passage, from, to } of words.slice(one.span[0], one.span[1] + 1))
		ranges.set(passage, [ranges.get(passage)?.[0] ?? from, to]);
	return [...ranges].map(([{ between }, [from, to]]) => between(from, to));
}

/** What is new is marked until somebody has had it before them for a while, wherever they were when it came. */
export function useNews(
	page: RefObject<HTMLElement | null>,
	view: RefObject<HTMLElement | null>,
	/** Something lies over all of it: nobody sees what is new. */
	isCovered: boolean,
) {
	const [news, setNews] = useState<readonly New[]>([]);
	const all = useRef<Mark[]>([]);
	/** Where there is something that nobody has seen yet, out of sight. */
	const [off, setOff] = useState<"above" | "below">();
	const sideOf = ({ ranges }: Mark) => {
		const box = ranges[0]?.getBoundingClientRect();
		const its = view.current?.getBoundingClientRect();
		if (!box || !its) return undefined;
		return box.bottom <= its.top
			? "above"
			: box.top >= its.bottom
				? "below"
				: "here";
	};
	const looks = useEffectEvent((): number | undefined => {
		const now = performance.now();
		const isSeen = !isCovered && !document.hidden;
		for (const one of all.current) {
			one.since =
				isSeen && sideOf(one) === "here" ? (one.since ?? now) : undefined;
			if (one.since !== undefined && now - one.since >= MET) one.isMet = true;
		}
		const lasts = ({ since }: Mark) => since === undefined || now - since < NEW;
		if (!all.current.every(lasts)) {
			const left = all.current.filter(lasts);
			setNews(left.map(({ of }) => of));
		}
		const sides = all.current.filter((one) => !one.isMet).map(sideOf);
		setOff(
			sides.includes("above")
				? "above"
				: sides.includes("below")
					? "below"
					: undefined,
		);
		const waits = all.current.flatMap(({ since, isMet }) =>
			since === undefined ? [] : [since + (isMet ? NEW : MET) - now],
		);
		return waits.length > 0 ? Math.max(Math.min(...waits), 0) : undefined;
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: what is uncovered is seen from then on
	useEffect(() => {
		const blocks = [...(page.current?.children ?? [])];
		const words = new Map<number, ReturnType<typeof wordsOf>>();
		const had = new Map(all.current.map((one) => [one.of.key, one]));
		all.current = news.map((of) => {
			if (!words.has(of.at))
				words.set(of.at, blocks[of.at] ? wordsOf(blocks[of.at]) : []);
			return {
				...had.get(of.key),
				of,
				ranges: rangesOf(words.get(of.at) ?? [], of),
			};
		});
		if (news.length === 0) return setOff(undefined);
		const lets = (["new", "gone"] as const).map((name) =>
			marks(
				name,
				all.current.flatMap(({ of, ranges }) =>
					"gap" in of === (name === "gone") ? ranges : [],
				),
			),
		);
		let timer: ReturnType<typeof setTimeout>;
		const again = () => {
			clearTimeout(timer);
			const wait = looks();
			if (wait !== undefined) timer = setTimeout(again, wait + 1);
		};
		again();
		const at = view.current;
		at?.addEventListener("scroll", again, { passive: true });
		document.addEventListener("visibilitychange", again);
		const watches = new ResizeObserver(again);
		if (page.current) watches.observe(page.current);
		return () => {
			clearTimeout(timer);
			at?.removeEventListener("scroll", again);
			document.removeEventListener("visibilitychange", again);
			watches.disconnect();
			for (const one of lets) one();
		};
	}, [news, page, view, isCovered]);
	return {
		setNews,
		/** Something of the page is drawn by other elements now. */
		marksAgain: () => {
			if (all.current.some(({ ranges }) => ranges.some((one) => one.collapsed)))
				setNews((news) => [...news]);
		},
		off,
		/** The nearest of them that is out of sight, and nobody is led there again. */
		next: () => {
			// As they stand in the document: what came later can stand before what came first.
			const there = all.current
				.filter((one) => !one.isMet && sideOf(one) === off)
				.sort(
					(a, b) =>
						a.ranges[0].getBoundingClientRect().top -
						b.ranges[0].getBoundingClientRect().top,
				);
			const one = there[off === "above" ? there.length - 1 : 0];
			if (one) one.isMet = true;
			return one?.ranges[0];
		},
	};
}
