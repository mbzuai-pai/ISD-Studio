// What the file of a model has of a record, and what it calls it: its chains, its own numbers, what it lacks, and what else is in it.
import type { Range, StructureElements } from "../structure/elements";
import { type FileNames, rangesText } from "../structure/say";
import { joined, positionsIn } from "../structure/selection";
import { type Linked, length, less, type Residue, residuesOf } from "./model";
import { baseOf } from "./shape";

/** A chain that is the record. A file can hold the same RNA more than once. */
/** The modified bases that are met most, by their name in the file: as they are written, and as they are called. */
const MODIFIED_BASES: { [name: string]: readonly [string, string] } = {
	PSU: ["Ψ", "pseudouridine"],
	"5MU": ["m⁵U", "5-methyluridine"],
	H2U: ["D", "dihydrouridine"],
	"4SU": ["s⁴U", "4-thiouridine"],
	OMU: ["Um", "2′-O-methyluridine"],
	"5MC": ["m⁵C", "5-methylcytidine"],
	OMC: ["Cm", "2′-O-methylcytidine"],
	"1MA": ["m¹A", "1-methyladenosine"],
	"6MZ": ["m⁶A", "N⁶-methyladenosine"],
	A2M: ["Am", "2′-O-methyladenosine"],
	"1MG": ["m¹G", "1-methylguanosine"],
	"2MG": ["m²G", "N²-methylguanosine"],
	M2G: ["m²₂G", "N²,N²-dimethylguanosine"],
	"7MG": ["m⁷G", "7-methylguanosine"],
	OMG: ["Gm", "2′-O-methylguanosine"],
	YYG: ["yW", "wybutosine"],
};
/** "Ψ (PSU)", or only the name that the file has for it. */
export const signOf = (name: string) =>
	MODIFIED_BASES[name] ? `${MODIFIED_BASES[name][0]} (${name})` : name;

export type Copy = {
	/** Its chain. */
	id: string;
	/** The residue that it has for a position, by its number in the whole model. */
	at: ReadonlyMap<number, number>;
};
/** A residue of the file, or a position that a copy of the record lacks. */
export type Row = {
	chain: string;
	/** By its number in the whole model. */
	index?: number;
	residue?: Residue;
	position?: number;
	/** Of a position that the copy lacks: the number that it would have, where that is known. */
	number?: number;
};
/** Between these two residues of a chain the file lacks some of the record. */
export type Gap = {
	from: number;
	to: number;
	range: Range;
	/** "Not in chain A: 17–19 (117–119 in the file)" */
	text: string;
};
/** What a person has to know of some bases in the model. */
export type Note = {
	text: string;
	/** It tells only that all is as it should be. */
	isWell?: boolean;
	/** The bases that it is about, where one would want to go there, and their chain where it is not each. */
	ranges?: readonly Range[];
	chain?: string;
};

/** Something in the file that can be shown or hidden: a chain, or all of one kind of small molecule. */
export type Part = {
	key: string;
	/** "Chain A" */
	text: string;
	/** "RNA-001"; "protein, 10 residues" */
	what?: string;
	/** Where it is the record: its chain. */
	copy?: string;
	/** By their number in the whole model. */
	residues: readonly number[];
};
/** The bases of a pair are no further apart than this, from the middle of one to that of the other, in ångströms. */
export const PAIRED = 12;
/** So many stems are named in one line. */
const NAMED = 3;
/** Of more kinds of small molecules than this not each has a line, or a name in the drawing. */
const KINDS = 8;

export const chainText = (id: string) =>
	id ? `chain ${id}` : "the chain without a name";
const listed = (all: readonly string[]) =>
	all.length < 2
		? (all[0] ?? "")
		: `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
export const chainsText = (ids: readonly string[]) =>
	ids.length > 1 && ids.every(Boolean)
		? `chains ${listed(ids)}`
		: listed(ids.map(chainText));
export const begun = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);
const WATER = ["HOH", "DOD", "WAT"];

/** The model without these residues. */
export function withoutThose(
	{ model, positions }: Linked,
	hidden: ReadonlySet<number>,
): Linked {
	let next = 0;
	const kept: (number | undefined)[] = [];
	const chains = model.chains.flatMap((chain) => {
		const residues = chain.residues.filter(() => {
			const at = next++;
			if (hidden.has(at)) return false;
			kept.push(positions[at]);
			return true;
		});
		return residues.length > 0 ? [{ ...chain, residues }] : [];
	});
	return { model: { ...model, chains }, positions: kept };
}

/**
 * How a person comes to a copy: with the cursor alone, by adding something there to what is selected, or led there by the view, which has
 * room for one; else by selecting something in it.
 */
export type Going = "cursor" | "beside" | "led";

/** Of the copies that are out of the pane the one after those that are in it, and after the last one the first. */
export const nextOf = (
	ids: readonly string[],
	here: readonly string[],
	away: readonly string[],
) => {
	const last = ids.indexOf(here.at(-1) ?? "");
	return ids.find((id, i) => i > last && away.includes(id)) ?? away[0];
};

export type ModelFile = ReturnType<typeof fileOf>;
export function fileOf(
	{ model, positions }: Linked,
	{
		name,
		sequence,
		elements,
	}: { name: string; sequence: string; elements?: StructureElements },
	/** Some of the file is hidden: whether all of it has more than one chain, and whether a copy of the record is hidden. */
	whole?: { hasChains: boolean; isLessCopies: boolean },
) {
	const hasChains = whole?.hasChains ?? model.chains.length > 1;
	const residues = residuesOf(model);
	/** The first residue of each chain, and after the last one of all. */
	const starts = [0];
	for (const { residues } of model.chains)
		starts.push(starts[starts.length - 1] + residues.length);
	const chainOf = (residue: number) =>
		model.chains[starts.findIndex((start) => start > residue) - 1];
	const copyOf = (chain: number): Copy | undefined => {
		const at = new Map<number, number>();
		for (let i = starts[chain]; i < starts[chain + 1]; i++) {
			const position = positions[i];
			if (position !== undefined) at.set(position, i);
		}
		return at.size > 0 ? { id: model.chains[chain].id, at } : undefined;
	};
	const byChain = model.chains.map((_, chain) => copyOf(chain));
	const copies = byChain.filter((copy) => copy !== undefined);

	/** What the file calls a residue, where that is not only its position: "PSU 108" */
	const calledAt = (residue: number) => {
		const { name, number, isModified } = residues[residue];
		if (isModified) {
			const [, called] = MODIFIED_BASES[name] ?? [];
			return `${name} ${number}${called ? ` (${called})` : ""}`;
		}
		return number === `${positions[residue]}` ? "" : number;
	};
	/** Of a residue that the record does not have. */
	const why = (residue: number) =>
		`${residues[residue].name} ${residues[residue].number} is not in ${name}, and cannot be selected here`;
	const whyChain = (chain: number) => {
		const { id, residues } = model.chains[chain];
		return `${begun(chainText(id))} is ${residues[0].kind === "amino" ? "protein" : `not ${name}`}. Only bases of ${name} can be selected here`;
	};
	/** From its first base to its last one, whatever the file lacks between them: the copy is a copy of these. */
	const spanOf = ({ at }: Copy): Range => [
		Math.min(...at.keys()),
		Math.max(...at.keys()),
	];
	/** This residue and no other: "PSU 108 in chain A" */
	const placeOf = (residue: number) => {
		const { id } = chainOf(residue);
		const position = positions[residue];
		if (position === undefined)
			return `${residues[residue].name} ${residues[residue].number}${hasChains ? ` in ${chainText(id)}` : ""} · not in ${name}`;
		const called = calledAt(residue);
		const copy = copies.find(({ at }) => at.get(position) === residue);
		const own = hasChains
			? [called, chainText(id)].filter(Boolean).join(" in ")
			: called && `${called} in the file`;
		return [own, copy && awayFrom([copy], position, own ? "" : "in the model")]
			.filter(Boolean)
			.join(" · ");
	};
	const partnerOf = (position: number) =>
		elements?.at(position).partner ?? undefined;
	/** How far a base of this copy is from the one that it is paired with in the record, in ångströms, from the middle of one to that of the other; nothing where one of them is not there. */
	const farIn = ({ at }: Copy, position: number) => {
		const [one, other] = [position, partnerOf(position)].map((base) => {
			const residue = base && at.get(base);
			return typeof residue === "number"
				? baseOf(residues[residue])
				: undefined;
		});
		return one && other && length(less(one, other));
	};
	const isApart = (copy: Copy, position: number) =>
		(farIn(copy, position) ?? 0) > PAIRED;
	/** "41 Å from C18 in the model", where that is too far for a pair: in one of these copies, or in several. */
	const awayFrom = (of: readonly Copy[], position: number, where: string) => {
		const far = of
			.filter((copy) => isApart(copy, position))
			.map((copy) => Math.round(farIn(copy, position) ?? 0));
		if (far.length === 0) return "";
		const [least, most] = [Math.min(...far), Math.max(...far)];
		const partner = partnerOf(position) as number;
		return [
			`${least === most ? least : `${least}–${most}`} Å from ${sequence[partner - 1]}${partner}`,
			where,
		]
			.filter(Boolean)
			.join(" ");
	};

	/** The first base of the record with this number in the file, in any chain or in this one. */
	const numbered = (number: string, chain?: string) => {
		const isLike = ({ id }: Copy) => id.toUpperCase() === chain?.toUpperCase();
		// Chains "A" and "a" can be in one file: the one that is written so comes first.
		const those = chain
			? [
					...copies.filter(({ id }) => id === chain),
					...copies.filter((one) => one.id !== chain && isLike(one)),
				]
			: copies.filter(({ id }) => id);
		for (const { id, at } of those)
			for (const [position, residue] of at)
				if (residues[residue].number === number) return { id, position };
	};

	const targetOf: FileNames["targetOf"] = (asked) => {
		// "145 in chain B" is B:145.
		const text = asked
			.replace(
				/^\s*(-?\d+[a-z]?(?:\s*(?:[-–—]|\.\.|to\b)\s*-?\d+[a-z]?)?)\s+in\s+(?:chain\s+)?([^\s:/]{1,4})\s*$/i,
				"$2:$1",
			)
			// "A:130-A:135"
			.replace(
				/^(\s*(?:chain\s+)?([^\s:/]{1,4})\s*[:/]\s*-?\d+[a-z]?\s*(?:[-–—]|\.\.|to\b)\s*)(?:chain\s+)?\2\s*[:/]\s*/i,
				"$1",
			);
		const [, chainOnly] = /^\s*chain\s+([^\s:/]{1,4})\s*$/i.exec(text) ?? [];
		const [, id = chainOnly, ...ends] =
			/^\s*(?:chain\s+)?([^\s:/]{1,4})\s*[:/]\s*(-?\d+[a-z]?)\s*(?:(?:[-–—]|\.\.|to\b)\s*(-?\d+[a-z]?)\s*)?$/i.exec(
				text,
			) ?? [];
		const isLike = (a: string, b: string) =>
			a.toUpperCase() === b.toUpperCase();
		if (!id) {
			// "MG" is in the file, and the person should hear that it is; "A" is a base.
			const other = residues.findIndex(
				(residue, i) =>
					positions[i] === undefined &&
					residue.kind !== "nucleotide" &&
					residue.name.length > 1 &&
					isLike(residue.name, text.trim()),
			);
			return other < 0 ? undefined : { why: why(other) };
		}
		const ids = model.chains.map((chain) => chain.id);
		const exact = ids.indexOf(id);
		const chain = exact < 0 ? ids.findIndex((one) => isLike(one, id)) : exact;
		if (chain < 0)
			return {
				why: `The file has no chain ${id}: it has ${chainsText(ids)}`,
			};
		if (chainOnly) {
			const copy = byChain[chain];
			if (!copy) return { why: whyChain(chain) };
			const all = spanOf(copy);
			return { cursor: [all[0], all[0]], ranges: [all], chain: ids[chain] };
		}
		const found: number[] = [];
		const isRun = Boolean(ends[0] && ends[1]);
		for (const number of ends) {
			if (!number) continue;
			const at = model.chains[chain].residues.findIndex((residue) =>
				isLike(residue.number, number),
			);
			if (at < 0) {
				// Another copy may have it: then it is known which base it would be.
				const position = numbered(number)?.position;
				// A run may begin or end in what is missing there: the rest of it is meant.
				if (
					isRun &&
					position !== undefined &&
					byChain[chain]?.at.has(position) === false
				) {
					found.push(position);
					continue;
				}
				return {
					why: [
						`${begun(chainText(ids[chain]))} has no residue ${number}`,
						position !== undefined &&
							byChain[chain]?.at.has(position) === false &&
							`it would be position ${position}, which is missing there`,
						position === undefined && positionAs(chain, number),
					]
						.filter(Boolean)
						.join(": "),
				};
			}
			const position = positions[starts[chain] + at];
			if (position === undefined) return { why: why(starts[chain] + at) };
			found.push(position);
		}
		const range: Range = [Math.min(...found), Math.max(...found)];
		const here = byChain[chain];
		if (here && !positionsIn([range]).some((position) => here.at.has(position)))
			return {
				why: `${rangesText([range])} (${ends.join("–")} in the file) is missing in ${chainText(ids[chain])}`,
			};
		return {
			cursor: range,
			ranges: [range],
			chain: ids[chain],
		};
	};
	/** Whoever counts as the record does is told how this chain counts. */
	const positionAs = (chain: number, number: string) => {
		const residue = byChain[chain]?.at.get(Number(number));
		return (
			residue !== undefined &&
			`position ${number} is ${residues[residue].number} there`
		);
	};
	/** "145 in chains A and B": where there is more than one chain it is always said which. */
	const inThose = (called: string, ids: readonly string[]) =>
		hasChains && (called || copies.length > 1)
			? `${called && `${called} `}in ${chainsText(ids)}`
			: called && `${called} in the file`;
	const names: FileNames = {
		textOf: (position) => {
			const known = copies.flatMap(({ id, at }) => {
				const residue = at.get(position);
				return residue === undefined ? [] : [{ id, called: calledAt(residue) }];
			});
			if (known.length === 0) return "not in the model";
			const isSame = known.every(({ called }) => called === known[0].called);
			const without = copies.filter(({ at }) => !at.has(position));
			const told = copies.filter((copy) => farIn(copy, position) !== undefined);
			const apart = told.filter((copy) => isApart(copy, position));
			return [
				isSame
					? inThose(
							known[0].called,
							known.map(({ id }) => id),
						)
					: known
							.map(
								({ id, called }) => `${called || position} in ${chainText(id)}`,
							)
							.join(", "),
				without.length > 0 &&
					`not in ${chainsText(without.map(({ id }) => id))}`,
				awayFrom(
					apart,
					position,
					apart.length === told.length
						? "in the model"
						: `in ${chainsText(apart.map(({ id }) => id))}`,
				),
			]
				.filter(Boolean)
				.join(" · ");
		},
		columns: copies.flatMap((copy) => {
			const { id, at } = copy;
			const where = hasChains ? chainText(id) : "the model";
			return [
				{
					head: `Number in ${where}`,
					cellOf: (position: number) =>
						residues[at.get(position) ?? -1]?.number ?? "",
				},
				// Only where one of them is modified: else it says what stands in the second column.
				...([...at.values()].some((residue) => residues[residue].isModified)
					? [
							{
								head: `Residue in ${where}`,
								cellOf: (position: number) =>
									residues[at.get(position) ?? -1]?.name ?? "",
							},
						]
					: []),
				{
					head: `Å between base centres in ${where}`,
					cellOf: (position: number) => farIn(copy, position)?.toFixed(1) ?? "",
				},
			];
		}),
		targetOf,
		meantBy: (text) => {
			const [, id, from, to = ""] =
				/^\s*(?:chain\s+)?([a-z0-9]*[a-z])\s*(-?\d+)\s*((?:[-–—]|\.\.|to\b)\s*\d+)?\s*$/i.exec(
					text,
				) ?? [];
			const found = from && numbered(from, id);
			if (!found) return undefined;
			const target = targetOf(`${found.id}:${from}${to}`);
			return target && !("why" in target) ? target : undefined;
		},
		hintFor: (text) => {
			const [, id, number] =
				/^\s*(?:chain\s+)?(?:([a-z0-9]*[a-z])\s*)?(-?\d+)\s*$/i.exec(text) ??
				[];
			// "Stem 9" is no residue 9, but a stem that is not there.
			const isOfChain =
				!id ||
				/^\s*chain\s/i.test(text) ||
				copies.some((copy) => copy.id.toUpperCase() === id.toUpperCase());
			if (!number || !isOfChain) return undefined;
			const found = numbered(number, id) ?? numbered(number);
			if (found)
				return `Residue ${number} of the file is ${found.id}:${number}`;
			// "B45": there is a chain B, and it is known why this is not in it.
			const target = id && targetOf(`${id}:${number}`);
			return target && "why" in target ? target.why : undefined;
		},
	};
	const [known] = copies;
	const other =
		known?.id &&
		[...known.at].find(([at, i]) => residues[i].number !== `${at}`);
	if (other) {
		const { number } = residues[other[1]];
		names.example = `${known.id}:${number} is ${number} in the file`;
	}

	/** The number that the file would have for a base that this copy lacks, as its neighbours are numbered: where they do not agree, or are not there, nobody knows. */
	const numberFor = ({ at }: Copy, position: number) => {
		const stepOf = (way: 1 | -1) => {
			for (let one = position; one >= 1 && one <= sequence.length; one += way) {
				const residue = at.get(one);
				if (residue === undefined) continue;
				const { number } = residues[residue];
				return /^-?\d+$/.test(number) ? Number(number) - one : Number.NaN;
			}
		};
		const [before, after] = [stepOf(-1), stepOf(1)];
		const step = before ?? after;
		return step === undefined || Number.isNaN(step) || step !== (after ?? step)
			? undefined
			: position + step;
	};
	const textOf = (all: readonly number[]) =>
		rangesText(joined(all.map((position): Range => [position, position])));
	/** What someone would look for in another program, where the file counts otherwise. */
	const inFile = (copy: Copy, all: readonly number[]) => {
		const numbers = all.map((position) => numberFor(copy, position));
		return numbers.some((number) => number === undefined) ||
			numbers.every((number, i) => number === all[i])
			? ""
			: ` (${textOf(numbers as number[])} in the file)`;
	};
	const notIn = (copy: Copy, all: readonly number[]) =>
		`Not in ${hasChains ? chainText(copy.id) : "the model"}: ${textOf(all)}${inFile(copy, all)}`;
	/** What of these positions the model lacks, or one of its copies: "Not in chain A: 17–19 (117–119 in the file)" */
	const missingIn = (ranges: readonly Range[]): readonly Note[] => {
		const asked = positionsIn(ranges);
		const without = copies.map(({ at }) =>
			asked.filter((position) => !at.has(position)),
		);
		// A chain that is hidden may have what is not here.
		const everywhere = whole?.isLessCopies
			? []
			: asked.filter((position) => copies.every(({ at }) => !at.has(position)));
		const isEverywhere = new Set(everywhere);
		return [
			...(everywhere.length > 0
				? [
						{
							text: `Not in the model: ${textOf(everywhere)}${copies[0] && new Set(copies.map((copy) => inFile(copy, everywhere))).size === 1 ? inFile(copies[0], everywhere) : ""}`,
						},
					]
				: []),
			...without.flatMap((one, i) => {
				const own = one.filter((position) => !isEverywhere.has(position));
				return own.length > 0 ? [{ text: notIn(copies[i], own) }] : [];
			}),
		];
	};

	/**
	 * Whether the model has the pairs of the record of which both bases are among these: "Far apart in the model: 4 of 10 pairs", and
	 * also where it has all of them, or nobody would know that it was looked at.
	 */
	const pairsIn = (ranges: readonly Range[]): readonly Note[] => {
		const asked = new Set(positionsIn(ranges));
		const pairs = [...asked].filter((position) => {
			const partner = partnerOf(position);
			return partner && position < partner && asked.has(partner);
		});
		if (pairs.length === 0) return [];
		const found = copies.map((copy) => {
			const told = pairs.filter((at) => farIn(copy, at) !== undefined);
			const apart = told.filter((at) => isApart(copy, at));
			return { id: copy.id, apart, all: told.length };
		});
		const helicesOf = (positions: readonly number[]) => [
			...new Set(
				positions.flatMap((at) => {
					const { element, pseudoknot } = elements?.at(at) ?? {};
					return (pseudoknot ?? element)?.name ?? [];
				}),
			),
		];
		// Where not only one stem was asked for it is said which it is.
		const isMany = helicesOf(pairs).length > 1;
		const noteOf = (
			{ id, apart, all }: (typeof found)[number],
			where: string,
			chain?: string,
		): Note[] => {
			if (all === 0) return [];
			if (apart.length === 0) {
				const lacking = pairs.length - all;
				const close =
					pairs.length === 1
						? "The pair is close together"
						: lacking > 0
							? `${all} of ${pairs.length} pairs ${all === 1 ? "is" : "are"} close together`
							: `${all === 2 ? "Both" : `All ${all}`} pairs are close together`;
				const rest =
					lacking > 0
						? `, ${lacking} ${lacking === 1 ? "lacks" : "lack"} a base`
						: "";
				return [{ text: `${close} in ${where}${rest}`, isWell: true }];
			}
			const of = isMany ? helicesOf(apart) : [];
			const which =
				of.length > 0 && of.length <= NAMED ? ` (${listed(of)})` : "";
			const count =
				all === 1
					? "the pair"
					: apart.length === all
						? `${all === 2 ? "both" : `all ${all}`} pairs`
						: `${apart.length} of ${all} pairs${which}`;
			return [
				{
					text: `Far apart in ${where}: ${count}`,
					chain: chain ?? (copies.length === 1 && hasChains ? id : undefined),
					ranges: joined(
						apart.flatMap((position): Range[] => {
							const partner = partnerOf(position) as number;
							return [
								[position, position],
								[partner, partner],
							];
						}),
					),
				},
			];
		};
		const [first] = found;
		const isAlike =
			!whole?.isLessCopies &&
			new Set(found.map(({ apart, all }) => `${all}: ${apart}`)).size === 1;
		return isAlike && first
			? noteOf(
					first,
					found.length > 1
						? chainsText(found.map(({ id }) => id))
						: "the model",
				)
			: found.flatMap((one) => noteOf(one, chainText(one.id), one.id));
	};
	/** What a person has to know of these bases in the model. */
	const notesOn = (ranges: readonly Range[]): readonly Note[] => [
		...missingIn(ranges),
		...pairsIn(ranges),
	];

	/** Every residue in the order of the file, and where a copy lacks some of the record, a row for each of these. */
	const rows = model.chains.flatMap(({ id, residues }, chain): Row[] => {
		const own = residues.map((residue, i) => ({
			chain: id,
			residue,
			index: starts[chain] + i,
			position: positions[starts[chain] + i],
		}));
		const copy = byChain[chain];
		if (!copy) return own;
		const lacks = (from: number, to: number) =>
			positionsIn(from > to ? [] : [[from, to]])
				.filter((position) => !copy.at.has(position))
				.map(
					(position): Row => ({
						chain: id,
						position,
						number: numberFor(copy, position),
					}),
				);
		const last = Math.max(...copy.at.values()) - starts[chain];
		let next = 1;
		return own.flatMap((row, i) => {
			const { position } = row;
			const before = position === undefined ? [] : lacks(next, position - 1);
			if (position !== undefined) next = Math.max(next, position + 1);
			// What comes after the record in its chain, as water does, is after what is lacking at its end.
			const after = i === last ? lacks(next, sequence.length) : [];
			return [...before, row, ...after];
		});
	});

	const gaps = copies.flatMap((copy) => {
		const all = [...copy.at].sort(([a], [b]) => a - b);
		return all.slice(1).flatMap(([position, to], i): Gap[] => {
			const [before, from] = all[i];
			if (position === before + 1) return [];
			const range: Range = [before + 1, position - 1];
			return [{ from, to, range, text: notIn(copy, positionsIn([range])) }];
		});
	});

	const isPolymer = ({ kind }: Residue) => kind !== "other";
	const kindOf = (own: readonly Residue[]) =>
		`${own[0].kind === "amino" ? "protein" : "nucleic acid"}, ${own.length} residue${own.length === 1 ? "" : "s"}`;
	const ofChains = model.chains.flatMap(({ id }, chain): Part[] => {
		const own = positionsIn([[starts[chain], starts[chain + 1] - 1]]).filter(
			(i) => positions[i] !== undefined || isPolymer(residues[i]),
		);
		if (own.length === 0) return [];
		const isCopy = byChain[chain] !== undefined;
		return [
			{
				key: `chain ${chain}`,
				text: begun(chainText(id)),
				what: isCopy ? name : kindOf(own.map((i) => residues[i])),
				copy: isCopy ? id : undefined,
				residues: own,
			},
		];
	});
	/** What is in no chain of its own: ligands, ions and water, by their names. */
	const small = new Map<string, number[]>();
	residues.forEach((residue, i) => {
		if (positions[i] !== undefined || isPolymer(residue)) return;
		const called = WATER.includes(residue.name) ? "Water" : residue.name;
		small.set(called, [...(small.get(called) ?? []), i]);
	});
	const kinds = [...small].filter(([called]) => called !== "Water");
	const ofSmall = [
		...(kinds.length > KINDS
			? [["Small molecules", kinds.flatMap(([, all]) => all)] as const]
			: kinds),
		...(small.has("Water")
			? [["Water", small.get("Water") ?? []] as const]
			: []),
	].map(
		([called, all]): Part => ({
			key: called,
			text: called,
			what: all.length > 1 ? `${all.length}` : undefined,
			residues: all,
		}),
	);

	/** "Chains A and B are RNA-001. Chain P: protein, 10 residues. Also in the file: BNZ, MG and water. Not in chain A: 17–19" */
	const contents = () => {
		const ids = copies.map(({ id }) => id);
		const isAlone = !hasChains && small.size === 0;
		const isWhole = copies.every(({ at }) => at.size === sequence.length);
		return [
			ids.length > 0 &&
				isAlone &&
				isWhole &&
				`All ${sequence.length} nt are in the model`,
			!isAlone &&
				ids.length > 0 &&
				`${begun(chainsText(ids))} ${ids.length > 1 ? "are" : "is"} ${name}`,
			...ofChains
				.filter(({ copy }) => copy === undefined)
				.map(({ text, what }) => `${text}: ${what}`),
			small.size > 0 &&
				`Also in the file: ${listed([...small.keys()].map((called) => (called === "Water" ? "water" : called)))}`,
			...notesOn([[1, sequence.length]]).map(({ text }) => text),
		]
			.filter(Boolean)
			.join(". ");
	};

	return {
		name,
		residues,
		copies,
		/** The other chains that are not only small molecules, each with its first residue. */
		others: model.chains.flatMap(({ id, residues }, chain) =>
			!byChain[chain] && residues.length > 1 && residues[0].kind !== "other"
				? [
						{
							id,
							first: starts[chain],
							length: residues.length,
							why: whyChain(chain),
						},
					]
				: [],
		),
		spanOf,
		/** What this chain has for these positions: "110 in chain B"; nothing where it is no copy of the record. */
		placeIn: (chain: string, [from, to]: Range) => {
			const at = copies.find(({ id }) => id === chain)?.at;
			if (!at || !hasChains) return undefined;
			const there = positionsIn([[from, to]]).flatMap(
				(position) => at.get(position) ?? [],
			);
			if (there.length === 0) return `not in ${chainText(chain)}`;
			if (from === to) return placeOf(there[0]);
			const numbers = there.map((residue) => residues[residue].number);
			const isCounted = numbers.every((number) => /^\d+$/.test(number));
			const text = isCounted
				? rangesText(
						joined(
							numbers.map((number): Range => [Number(number), Number(number)]),
						),
					)
				: `${numbers[0]}–${numbers.at(-1)}`;
			return `${text} in ${chainText(chain)}`;
		},
		/**
		 * "in chains A and B", "7 of 10 in chain A, all in chain B": where these bases are, if the file has the record more than once. The
		 * copy that the person is on comes first, and is told from the others: "in chain B, also 7 of 10 in chain A".
		 */
		whereAre: (ranges: readonly Range[], chain?: string) => {
			if (copies.length < 2) return "";
			const all = positionsIn(ranges);
			const found = copies.flatMap(({ id, at }) => {
				const there = all.filter((position) => at.has(position)).length;
				return there > 0 ? [{ id, there }] : [];
			});
			const isWhole = ({ there }: { there: number }) => there === all.length;
			const textOf = (those: typeof found, isBesideSome: boolean) => {
				const whole = those.filter(isWhole);
				return those
					.flatMap((one) => {
						if (!isWhole(one))
							return [`${one.there} of ${all.length} in ${chainText(one.id)}`];
						const text = `in ${chainsText(whole.map(({ id }) => id))}`;
						return one === whole[0]
							? [isBesideSome ? `all ${text}` : text]
							: [];
					})
					.join(", ");
			};
			const own = found.filter(({ id }) => id === chain);
			const others = found.filter(({ id }) => id !== chain);
			if (own.length === 0) return textOf(found, !found.every(isWhole));
			const first = textOf(own, false);
			return others.length > 0
				? `${first}, also ${textOf(others, !own.every(isWhole))}`
				: first;
		},
		/** Of the copies the one that these bases are looked at in; none where the person is on none of them, or it has nothing of them. */
		mainOf: (ranges: readonly Range[], chain?: string) =>
			copies.length > 1 &&
			copies.some(
				({ id, at }) =>
					id === chain &&
					positionsIn(ranges).some((position) => at.has(position)),
			)
				? chain
				: undefined,
		/** The base that this one is paired with in the record, and how far away it is in this chain, in ångströms: nothing where it is not there. */
		partnerIn: (chain: string, position: number) => {
			const partner = partnerOf(position);
			if (partner === undefined) return undefined;
			const copy = copies.find(({ id }) => id === chain);
			return {
				text: `${sequence[partner - 1]}${partner}`,
				away: copy && farIn(copy, position),
				isApart: copy !== undefined && isApart(copy, position),
			};
		},
		/** The copy of the record that a residue is of. */
		copyOf: (residue: number) =>
			copies.find(({ at }) => at.get(positions[residue] ?? 0) === residue)?.id,
		/** Ligands and ions that have a name in the drawing: where there are many kinds, none. */
		small: kinds.length > KINDS ? [] : kinds.map(([, all]) => all[0]),
		parts: [...ofChains, ...ofSmall],
		hasChains,
		rows,
		gaps,
		names,
		placeOf,
		why,
		notesOn,
		/** Of the whole record, before anything is selected: what is missing is seen in the model. */
		notesOnAll: () => pairsIn([[1, sequence.length]]),
		contents,
	};
}
