// Where a motif stands in a file. The places come in parts: all of them where they are not too many, and of a genome those around where
// somebody is.
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { type FindInSequences, type Hit, isSameTurned } from "./sequence";

/** So many places are asked for at a time, and so many are counted. */
const LIMIT = 1000;
const COUNTED = 100_000;
/** Nobody has typed for so long, in ms. */
export const RESTS = 150;
/** Before a place it is looked through so many letters first, and then through more and more of them. */
const BEHIND = 20_000;
const MORE = 8;

export type Looked = {
	motif: string;
	/** The other strand too. */
	isBoth: boolean;
	/** In one record only. */
	nth?: number;
};
export type Found = {
	of: Looked;
	hits: readonly Hit[];
	/** That is all of them. */
	isAll: boolean;
};
/** A letter of a record, both from 1. */
type At = { nth: number; at: number };
/** Where somebody is: at one that was found, or at a letter. */
export type Stands = { hit: Hit; i?: number } | At;
/** One of them, and the how many-th it is, where that is known. */
export type Next = { hit: Hit; i?: number };

/** Where both strands have it at the same place, the other one comes second. */
const atOf = ({ from, strand }: Hit) => from + (strand === "-" ? 0.5 : 0);
const isBefore = (hit: Hit, { nth, at }: At) =>
	hit.nth < nth || (hit.nth === nth && atOf(hit) < at);

export function useHits(
	looked: Looked | undefined,
	find: FindInSequences,
	/** How many letters a record has. */
	lengthOf: (nth: number) => Promise<number>,
	onSay: (why: string) => void,
	/** There is another strand. */
	hasOther: boolean,
) {
	const [found, setFound] = useState<Found>();
	/** What could not be looked for. */
	const [failed, setFailed] = useState<Looked>();
	/** The same at once, for whoever goes on before it is drawn. */
	const now = useRef<Found>(undefined);
	const latest = useRef<Looked>(undefined);
	const isWanted = (of: Looked) => latest.current === of;
	/** A part of a large file can have none: then the next one is looked through, as long as somebody wants to know. */
	const asks = async (of: Looked, after?: string, until?: string) => {
		for (let from = after; ; ) {
			const { hits, next } = await find({
				what: of.motif,
				both: of.isBoth,
				nth: of.nth,
				after: from,
				until,
				limit: LIMIT,
			});
			if (hits.length > 0 || !next || !isWanted(of)) return { hits, next };
			from = next;
		}
	};
	const counts = useEffectEvent(async (of: Looked) => {
		let all: readonly Hit[] = [];
		let after: string | undefined;
		do {
			const { hits, next } = await asks(of, after);
			if (!isWanted(of)) return;
			all = [...all, ...hits];
			now.current = { of, hits: all, isAll: !next };
			setFound(now.current);
			after = next ?? undefined;
		} while (after && all.length < COUNTED);
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: once for what is looked for
	useEffect(() => {
		latest.current = looked;
		now.current = undefined;
		if (!looked) return setFound(undefined);
		const timer = setTimeout(
			() =>
				counts(looked).catch((error: Error) => {
					if (!isWanted(looked)) return;
					setFailed(looked);
					onSay(error.message);
				}),
			RESTS,
		);
		return () => {
			clearTimeout(timer);
			// Who has gone elsewhere wants none of them.
			latest.current = undefined;
		};
	}, [looked]);

	const nextOf = async (of: Looked, place: At) => {
		// A record by itself has a beginning of its own.
		for (
			let after: string | null = `${place.nth}:${Math.floor(place.at) - 1}`;
			after;
		) {
			const { hits, next } = await asks(of, after);
			const hit = hits.find((hit) => !isBefore(hit, place));
			if (hit || !isWanted(of)) return hit;
			after = next;
		}
		return (await asks(of)).hits[0];
	};
	/** The last one between these two places. */
	const lastIn = async (of: Looked, from: string, place: At) => {
		let last: Hit | undefined;
		for (let after: string | null = from; after; ) {
			const until = `${place.nth}:${Math.ceil(place.at)}`;
			const { hits, next } = await asks(of, after, until);
			if (!isWanted(of)) return undefined;
			const own = hits.filter((hit) => isBefore(hit, place));
			last = own.at(-1) ?? last;
			after = own.length < hits.length ? null : next;
		}
		return last;
	};
	const lastBefore = async (of: Looked, place: At) => {
		const first = of.nth ?? 1;
		/** So many records at once: one by one it would be a request for each of a million. */
		let many = 1;
		for (let { nth, at } = place; ; ) {
			let begin = nth;
			if (at > BEHIND || nth === place.nth)
				for (let far = BEHIND; ; far *= MORE) {
					const from = Math.max(Math.ceil(at) - 1 - far, 0);
					const last = await lastIn(of, `${nth}:${from}`, { nth, at });
					if (last) return last;
					if (from === 0 || !isWanted(of)) break;
				}
			else {
				begin = Math.max(nth - many + 1, first);
				many *= MORE;
				const last = await lastIn(of, `${begin}:0`, { nth, at });
				if (last) return last;
			}
			nth = begin - 1;
			// By now all of them can be known.
			if (nth < first || !isWanted(of) || now.current?.isAll) return undefined;
			at = (await lengthOf(nth)) + 1;
		}
	};
	/** The next one, or the one before: round the end where all of them are known. */
	const step = async (
		of: Looked,
		from: Stands,
		way: 1 | -1,
	): Promise<Next | "first" | undefined> => {
		if (!isWanted(of)) return undefined;
		const { hits, isAll } = now.current ?? { hits: [], isAll: false };
		const place: At =
			"hit" in from
				? { nth: from.hit.nth, at: atOf(from.hit) + (way > 0 ? 0.25 : 0) }
				: from;
		let i = "hit" in from && from.i !== undefined ? from.i + way : undefined;
		if (i === undefined) {
			const next = hits.findIndex((hit) => !isBefore(hit, place));
			// Behind what is known there can be others between.
			if (next >= 0 || isAll)
				i = (next < 0 ? hits.length : next) - (way > 0 ? 0 : 1);
		}
		if (i !== undefined && hits[i]) return { hit: hits[i], i };
		if (isAll) {
			const end = way > 0 ? 0 : hits.length - 1;
			return hits[end] && { hit: hits[end], i: end };
		}
		// Before the first one there is none that would be found soon.
		if (i === -1) return "first";
		const hit = await (way > 0 ? nextOf : lastBefore)(of, place);
		if (!isWanted(of)) return undefined;
		if (!hit && now.current?.isAll) return step(of, from, way);
		if (hit) return { hit };
		return way < 0 && now.current?.hits.length ? "first" : undefined;
	};
	const known = found?.of === looked ? found : undefined;
	// Who looks on one strand for what only the other one has is told of it.
	const [others, setOthers] = useState<{
		of: Looked;
		n: number;
		isAll: boolean;
	}>();
	const isOnlyOne =
		known?.isAll === true &&
		known.hits.length === 0 &&
		!known.of.isBoth &&
		hasOther &&
		!isSameTurned(known.of.motif);
	const looksThere = useEffectEvent(async (of: Looked) => {
		for (let after: string | undefined; ; ) {
			const { hits, next } = await find({
				what: of.motif,
				both: true,
				nth: of.nth,
				after,
				limit: LIMIT,
			});
			if (!isWanted(of)) return;
			if (hits.length > 0)
				return setOthers({ of, n: hits.length, isAll: !next });
			if (!next) return;
			after = next;
		}
	});
	useEffect(() => {
		// That it could not be looked for is none of their business: they have not asked for it.
		if (isOnlyOne && looked) looksThere(looked).catch(() => {});
	}, [isOnlyOne, looked]);
	return {
		found: known,
		/** What the other strand has, where this one has nothing. */
		others: others?.of === looked ? others : undefined,
		/** More can still be found. */
		isBusy:
			looked !== undefined &&
			failed !== looked &&
			!known?.isAll &&
			(known?.hits.length ?? 0) < COUNTED,
		step,
	};
}
