// What the file of a model has of a record, and what it calls it: its chains, its own numbers, what it lacks, and what else is in it.
import type { Range, StructureElements } from "../structure/elements";
import {
	begun,
	type FileNames,
	rangesText,
	type Target,
} from "../structure/say";
import { countOf, isSame, joined, positionsIn } from "../structure/selection";
import { type Linked, length, less, type Residue, residuesOf } from "./model";
import {
	atomsTouching,
	type End,
	endsOf,
	type Near,
	nearest,
	ofBase,
	TOUCHING,
	touching,
} from "./near";
import { baseOf, tintsIn } from "./shape";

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

/** A chain that is the record. A file can hold the same RNA more than once. */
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
	/** It is a distance that the person has asked for. */
	isFar?: boolean;
	/** The bases that it is about, where one would want to go there, and their chain where it is not each. */
	ranges?: readonly Range[];
	chain?: string;
	/** What it is about and is not the record. */
	site?: Site;
};

/**
 * What a person looks at that is not the record, to know how near it comes: a small molecule, an ion, some of a protein or all of it.
 * It holds the residues themselves, which are the same whatever of the file is hidden.
 */
export type Site = {
	residues: readonly Residue[];
	/** "BNZ 201", "chain P" */
	text: string;
	/** "BNZ 201 in chain L" */
	place: string;
	/** Where several of them are looked at together: each of them. */
	parts?: readonly Site[];
};
/** A base in one copy of the record. */
export type BaseIn = { chain: string; position: number };
/** What touches a residue, and where the two are nearest to each other. */
type Touch = { text: string; far: number; near: Near };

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
/** What a line of the copied distances is. */
const NEAREST = "nearest atoms";
/** Two atoms that are nearer than this, and neither of them a metal, are bound to each other, or one of them is not where the model has it. */
const BOND = 2.2;
const BOUND = "a bond or a clash";
const TOO_NEAR = ` (${BOUND})`;
const JOINED = " (the backbone joins them)";
const WITHIN = `within ${TOUCHING} Å`;
/** And from backbone to backbone. */
const BACKBONE = [
	["P", "P to P"],
	["C1'", "C1′ to C1′"],
] as const;
/** Of so many bases it is said one by one how near they are. */
const EACH_NEAR = 3;
/** And so many have a line in the drawing. */
const LINES = 6;
/** Of more kinds of small molecules than this not each has a line, or a name in the drawing. */
const KINDS = 8;

export const chainText = (id: string) =>
	id ? `chain ${id}` : "the chain without a name";
export const listed = (all: readonly string[]) =>
	all.length < 2
		? (all[0] ?? "")
		: `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
export const chainsText = (ids: readonly string[]) =>
	ids.length > 1 && ids.every(Boolean)
		? `chains ${listed(ids)}`
		: listed(ids.map(chainText));
/** Why a range cannot begin or end there. */
export const RUN = "a range goes from base to base";
/** The names that water has: the same as those that Studio's reader knows. */
const WATER = new Set(["HOH", "DOD", "WAT", "SOL", "H2O", "TIP", "TIP3"]);
/** Who read the file may know that it has another name for it. */
const isWater = ({ name, isWater }: Residue) => isWater ?? WATER.has(name);
/** As it is written on paper: "C1′" */
const atomName = (atom: string) => atom.replace(/['*]/g, "′");
const atomText = ({ atom }: End) => atomName(atom);
/** "2.1 Å": as finely as a model from a crystal knows it. */
export const farText = (far: number) => `${far.toFixed(1)} Å`;
/** Just beyond the limit it is written so finely that it is seen to be so: "4.03 Å" */
const beyondText = (far: number) =>
	Number(far.toFixed(1)) > TOUCHING ? farText(far) : `${far.toFixed(2)} Å`;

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

/** What is selected, the copy that it is meant in, and what else is that is not the record; and of bases that were selected one by one where each of them is. */
type Measured = [
	ranges: readonly Range[],
	main?: string,
	site?: Site,
	spots?: readonly BaseIn[],
];

export type ModelFile = ReturnType<typeof fileOf>;
/** With more atoms than this, single ones could not be told apart, and the window would not keep up. */
const ATOMS = 40_000;

export function fileOf(
	{ model, positions }: Linked,
	{
		name,
		sequence,
		elements,
	}: { name: string; sequence: string; elements?: StructureElements },
	/**
	 * Some of the file is hidden: whether all of it has more than one chain, whether a copy of the record is hidden, and whether a residue
	 * touches the record there, also where that is hidden.
	 */
	whole?: {
		hasChains: boolean;
		isLessCopies: boolean;
		isTouched?: (residue: Residue) => boolean;
	},
) {
	const hasChains = whole?.hasChains ?? model.chains.length > 1;
	const residues = residuesOf(model);
	const chainAt = model.chains.flatMap(({ residues }, i) =>
		residues.map(() => i),
	);
	/** The first residue of each chain, and after the last one of all. */
	const starts = [0];
	for (const { residues } of model.chains)
		starts.push(starts[starts.length - 1] + residues.length);
	const chainOf = (residue: number) => model.chains[chainAt[residue]];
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
	/** Then it is always said which copy is meant, also while the others are hidden. */
	const isSeveral = copies.length > 1 || (whole?.isLessCopies ?? false);
	const isPolymer = ({ kind }: Residue) => kind !== "other";
	const isAmino = ({ kind }: Residue) => kind === "amino";
	/**
	 * One residue goes on in the next of its chain. Where a file lacks one of the two atoms that join them, as in a model of a few points
	 * for each base, their numbers tell it.
	 */
	const goesOn = (one: number, next: number) => {
		if ((nearest(atomsOf([one]), atomsOf([next]))?.far ?? BOND) < BOND)
			return true;
		const [a, b] = [residues[one], residues[next]];
		const has = ({ atoms }: Residue, called: string) =>
			atoms.some(({ name }) => name === called);
		const isTold = has(a, "O3'") && has(b, "P");
		return (
			!isTold && a.kind === b.kind && Number(a.number) + 1 === Number(b.number)
		);
	};
	/** Not of the record, but where its strand goes on: the next residue is bound to it, and does not touch it. */
	let flanks: ReadonlySet<number> | undefined;
	const isFlank = (residue: number) => {
		flanks ??= new Set(
			copies.flatMap(({ at }) =>
				[...at.values()].flatMap((own) =>
					[own - 1, own + 1].filter(
						(next) =>
							chainAt[next] === chainAt[own] &&
							positions[next] === undefined &&
							isPolymer(residues[next]) &&
							goesOn(Math.min(own, next), Math.max(own, next)),
					),
				),
			),
		);
		return flanks.has(residue);
	};
	const isElse = (residue: number) =>
		positions[residue] === undefined && !isFlank(residue);
	/** What is told of the record as something that touches it. Water does so everywhere, and is only told of where somebody asks for it. */
	const isBeside = (residue: number) =>
		isElse(residue) && !isWater(residues[residue]);
	/**
	 * All that a residue is a part of, from its first residue on, and how many these are: of protein its whole chain. Where a chain has
	 * the record and protein, as in a file without names of chains, it is what lies between its bases and is not one.
	 */
	const stretchOf = (residue: number): readonly [number, number] => {
		const chain = chainAt[residue];
		if (!byChain[chain])
			return [starts[chain], model.chains[chain].residues.length];
		const isIn = (i: number) =>
			chainAt[i] === chain &&
			positions[i] === undefined &&
			residues[i].kind === residues[residue].kind;
		let [first, last] = [residue, residue];
		while (isIn(first - 1)) first -= 1;
		while (isIn(last + 1)) last += 1;
		return [first, last - first + 1];
	};

	/** The base that the record has there, where the file has another one that is not only a modified one of it. */
	const insteadOf = (residue: number) => {
		const { letter, isModified } = residues[residue];
		const base = sequence[(positions[residue] ?? 0) - 1];
		const [there, here] = [letter, base ?? ""].map((one) =>
			one.toUpperCase().replace("T", "U"),
		);
		return !isModified && /^[ACGU]{2}$/.test(there + here) && there !== here
			? base
			: undefined;
	};
	/** What the file calls a residue, where that is not only its position: "PSU 108", "A 102 instead of G" */
	const calledAt = (residue: number) => {
		const { name, number, isModified } = residues[residue];
		const base = insteadOf(residue);
		if (base) return `${name} ${number} instead of ${base}`;
		if (isModified) {
			const [, called] = MODIFIED_BASES[name] ?? [];
			return `${name} ${number}${called ? ` (${called})` : ""}`;
		}
		return number === `${positions[residue]}` ? "" : number;
	};
	/** Of a residue that the record does not have, where only a base will do. */
	const why = (
		residue: number,
		because = "it has no partner, stem or loop there",
	) => `${calledIn(residue)} is not part of ${name}: ${because}`;
	/** "Chain P is protein, 10 residues" */
	const whatIs = (chain: number) => {
		const { id, residues } = model.chains[chain];
		const own = residues.filter(isPolymer);
		return `${begun(chainText(id))} is ${own.some(isAmino) ? "protein" : `not ${name}`}, ${own.length} residue${own.length === 1 ? "" : "s"}`;
	};
	/** From its first base to its last one, whatever the file lacks between them: the copy is a copy of these. */
	const spanOf = ({ at }: Copy): Range => [
		Math.min(...at.keys()),
		Math.max(...at.keys()),
	];
	/** This residue and no other, "PSU 108 in chain A", and which of its atoms the pointer is on. */
	const placeOf = (residue: number, atom?: string) => {
		const { id } = chainOf(residue);
		const called = (atom: string | undefined) =>
			atom === undefined ? "" : ` atom ${atomName(atom)}`;
		const position = positions[residue];
		if (position === undefined) {
			const touched = allTouches()
				.get(residue)
				?.map(({ near }) => near);
			const near =
				!touched &&
				isElse(residue) &&
				!whole?.isTouched?.(residues[residue]) &&
				nearest(recordAtoms(), atomsOf([residue]));
			return [
				`${calledIn(residue)}${called(atom)}${hasChains ? ` in ${chainText(id)}` : ""}`,
				touched ? contactsText(touched) : `not part of ${name}`,
				near && `${beyondText(near.far)} from ${baseAt(near.from.residue)}`,
			]
				.filter(Boolean)
				.join(" · ");
		}
		const known = calledAt(residue);
		const copy = copies.find(({ at }) => at.get(position) === residue);
		const own = hasChains
			? [known, chainText(id)].filter(Boolean).join(" in ")
			: known && `${known} in the file`;
		return [
			called(atom).trim(),
			own,
			copy && awayFrom([copy], position, own ? "" : "in the model"),
			touchAt(residue),
		]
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

	// ---- What is near to what ----
	const numberOf = new Map(residues.map((residue, i) => [residue, i]));
	const atomsOf = (those: readonly number[]) => endsOf(residues, those);
	/** Every atom of the record, once somebody asks for it. */
	let ofRecord: readonly End[] | undefined;
	const recordAtoms = () => {
		ofRecord ??= atomsOf(copies.flatMap(({ at }) => [...at.values()]));
		return ofRecord;
	};
	/** "LEU 4" */
	const calledIn = (residue: number) =>
		`${residues[residue].name} ${residues[residue].number}`;
	const calls = new Map<string, number>();
	residues.forEach((_, i) => {
		if (positions[i] === undefined)
			calls.set(calledIn(i), (calls.get(calledIn(i)) ?? 0) + 1);
	});
	/** "LEU 4 in chain P", where the file has another one of this name and number. */
	const knownAs = (residue: number) =>
		(calls.get(calledIn(residue)) ?? 0) > 1
			? `${calledIn(residue)} in ${chainText(chainOf(residue).id)}`
			: calledIn(residue);
	const siteOf = (first: number, count = 1): Site => {
		const { id, residues: own } = chainOf(first);
		// A ligand can stand between the bases of one chain: they are no part of it. And a protein's chain can have water and ligands.
		const others = residues
			.slice(first, first + count)
			.filter((_, i) => positions[first + i] === undefined);
		const polymer = others.filter(isPolymer);
		const those = polymer.length > 0 ? polymer : others;
		const isAll = count > 1 && count === own.length;
		const text = isAll
			? chainText(id)
			: count > 1
				? `${those[0].number}–${those[those.length - 1].number} of ${hasChains ? chainText(id) : "the file"}`
				: knownAs(first);
		return {
			residues: those,
			text,
			place:
				count > 1 || !hasChains
					? begun(text)
					: `${calledIn(first)} in ${chainText(id)}`,
		};
	};
	/** Several of them looked at together; one that shares something with a later one gives way to it. */
	const siteOfAll = (all: readonly Site[]): Site => {
		const parts = all
			.flatMap((site) => site.parts ?? [site])
			.filter(
				({ residues }, i, those) =>
					!those
						.slice(i + 1)
						.some((later) =>
							residues.some((one) => later.residues.includes(one)),
						),
			);
		if (parts.length === 1) return parts[0];
		const ending = hasChains
			? parts[0].place.slice(parts[0].text.length)
			: undefined;
		// "BNZ 201 and MG 202 in chain L"
		const isInOne =
			ending !== undefined &&
			parts.every(({ text, place }) => ending && place === text + ending);
		return {
			residues: parts.flatMap(({ residues }) => residues),
			text: listed(parts.map(({ text }) => text)),
			place: isInOne
				? `${listed(parts.map(({ text }) => text))}${ending}`
				: listed(
						parts.map(({ place }, i) =>
							i > 0 ? place.replace(/^Chain /, "chain ") : place,
						),
					),
			parts,
		};
	};
	/** Between two that are looked at together. */
	const between = ({ parts = [] }: Site) =>
		parts.length === 2
			? nearest(atomsOf(whereIs(parts[0])), atomsOf(whereIs(parts[1])))
			: undefined;
	/** Where its residues are now: none where they are hidden. */
	const whereIs = (site: Site) =>
		site.residues.flatMap((residue) => numberOf.get(residue) ?? []);
	/** "A33", and where the file has it more than once "A33 in chain A" */
	const baseAt = (residue: number, withChain = isSeveral) => {
		const position = positions[residue] as number;
		return `${sequence[position - 1]}${position}${withChain ? ` in ${chainText(chainOf(residue).id)}` : ""}`;
	};
	/** Every base of the record and residue of it that touch each other, where they are nearest; the nearest two first. */
	/** What of it is measured: of water one alone, or everything would be near to everything. */
	const partsOf = (site: Site) => {
		const own = whereIs(site);
		return own.filter(own.length === 1 ? isElse : isBeside);
	};
	const measured = new WeakMap<Site, readonly Near[]>();
	const contactsOf = (site: Site) => {
		const found =
			measured.get(site) ?? touching(recordAtoms(), atomsOf(partsOf(site)));
		measured.set(site, found);
		return found;
	};
	/** Each base of the record that touches it, once. */
	const touchedBy = (site: Site) => {
		const known = new Set<number>();
		return contactsOf(site).filter(({ from: { residue } }) => {
			const isNew = !known.has(residue);
			known.add(residue);
			return isNew;
		});
	};
	const nearestTo = new WeakMap<Site, { near?: Near }>();
	const nearestOf = (site: Site) => {
		const [touched] = touchedBy(site);
		if (touched) return touched;
		const found = nearestTo.get(site) ?? {
			near: nearest(recordAtoms(), atomsOf(partsOf(site))),
		};
		nearestTo.set(site, found);
		return found.near;
	};
	/** What it touches is hidden: then nothing that is seen is the nearest. */
	const isTouchedOutOfSight = (site: Site) =>
		touchedBy(site).length === 0 &&
		site.residues.some((residue) => whole?.isTouched?.(residue));
	/** Atoms are what is measured between, and which these are has to be known: a carbon beside an ion does not hold it. */
	const nearestAtoms = (near: Near) =>
		`between the nearest atoms, ${atomText(near.from)} and ${atomText(near.to)}${isTooNear(near) ? TOO_NEAR : ""}`;
	const isTooNear = ({ from, to, far }: Near) =>
		far < BOND && !isIon(from.residue) && !isIon(to.residue);
	/** By the copies of the record that these are in, the one that is nearest first: a crystal can have something between two of them. */
	const byCopy = (all: readonly Near[]) =>
		copies
			.map(({ id, at }) => {
				const own = new Set(at.values());
				return { id, all: all.filter(({ from }) => own.has(from.residue)) };
			})
			.filter(({ all }) => all.length > 0)
			.sort((a, b) => a.all[0].far - b.all[0].far);
	const inCopy = (id: string) => (isSeveral ? ` in ${chainText(id)}` : "");
	/**
	 * "within 4 Å in chain A: A21 3.3 Å (its C5 to BNZ C2) and C22 3.4 Å (its C4 to BNZ C6)": of one residue, each base that it touches,
	 * and whose atom each is. There can be more atoms of the same two that touch: these are in what is copied.
	 */
	const contactsText = (touched: readonly Near[]) => {
		const those = byCopy(touched);
		/** An ion is one atom, whose name says nothing more. */
		const farOf = ({ far, from, to }: Near) =>
			`${baseAt(from.residue, false)} ${farText(far)} (its ${atomText(from)}${isIon(to.residue) ? "" : ` to ${residues[to.residue].name} ${atomText(to)}`}${isTooNear({ from, to, far }) ? `, ${BOUND}` : ""})`;
		const textIn = ({ id, all }: (typeof those)[number]) =>
			`${inCopy(id)}: ${
				all.length > EACH_NEAR
					? `${all.length} nt, the nearest ${farOf(all[0])}`
					: `${listed(all.map(farOf))}${numbersOf(all)}`
			}`;
		return `within ${TOUCHING} Å${those.map(textIn).join(";")}`;
	};
	/** "LEU 4, ASP 7 and GLY 8 are within 4 Å of C40 and C41 in chain A, the nearest LEU 4 CD1 to C40 C5′, 2.9 Å": of several residues, which of them it is. */
	const sidesText = (site: Site) => {
		const touched = touchedBy(site);
		const near = new Set(contactsOf(site).map(({ to }) => to.residue));
		const own = whereIs(site).filter((residue) => near.has(residue));
		const each = (all: readonly string[], what: string) =>
			all.length > EACH_NEAR ? `${all.length} ${what}` : listed(all);
		const bases = byCopy(touched).map(
			({ id, all }) =>
				`${each(
					all.map(({ from }) => baseAt(from.residue, false)),
					"nt",
				)}${inCopy(id)}`,
		);
		const [{ from, to, far }] = touched;
		return `${each(own.map(site.parts ? knownAs : calledIn), "residues")} ${own.length === 1 ? "is" : "are"} within ${TOUCHING} Å of ${bases.join(", ")}, the nearest ${calledIn(to.residue)}${isIon(to.residue) ? "" : ` ${atomText(to)}`} to ${baseAt(from.residue, false)} ${atomText(from)}, ${farText(far)}${isTooNear(touched[0]) ? TOO_NEAR : ""}`;
	};
	/** What is selected, and which bases it touches. */
	const siteText = (site: Site) => {
		if (whereIs(site).length === 0) return `${site.place} · hidden`;
		const apart = between(site);
		if (apart)
			return `${site.place} · ${farText(apart.far)} ${nearestAtoms(apart)}`;
		if (partsOf(site).length === 0)
			return `${site.place} · not part of ${name}`;
		const touched = touchedBy(site);
		if (touched.length === 0) {
			const near = nearestOf(site);
			return `${site.place} · nothing of ${name} within ${TOUCHING} Å${near ? `: the nearest is ${baseAt(near.from.residue)}, ${beyondText(near.far)} away` : ""}`;
		}
		return `${site.place} · ${site.residues.length > 1 ? sidesText(site) : contactsText(touched)}`;
	};
	/** ", 121 and 122 in the file", where the file counts otherwise */
	const numbersOf = (all: readonly Near[]) => {
		const those = all.map(({ from }) => from.residue);
		const isSame = those.every((i) => residues[i].number === `${positions[i]}`);
		return isSame
			? ""
			: `, ${listed(those.map((i) => residues[i].number))} in the file`;
	};
	const rangesOf = (all: readonly Near[]) =>
		joined(
			all.map(({ from }): Range => {
				const position = positions[from.residue] as number;
				return [position, position];
			}),
		);
	/** The bases that touch it, and the copy that they are in where they are all in one. */
	const besideIt = (site: Site) => {
		const touched = touchedBy(site);
		const those = byCopy(touched);
		const ranges = rangesOf(touched);
		const [first] = touched;
		return {
			ranges,
			nearest: first && (positions[first.from.residue] as number),
			count: countOf(ranges),
			chain: isSeveral && those.length === 1 ? those[0].id : undefined,
		};
	};
	/** One atom, and none of those that others are made of. */
	const isIon = (residue: number) => {
		const [only, ...more] = residues[residue].atoms;
		return (
			only !== undefined &&
			more.length === 0 &&
			!/^[CNOPS]$/i.test(only.element)
		);
	};
	/**
	 * For a spreadsheet: every two atoms of it and of the record that touch each other, and what else is measured in the drawing; of two
	 * bases also from backbone to backbone, as others measure it. The last column says what each line is: those that the drawing shows are
	 * between the nearest atoms, and what is near is called so in every line of it, for whoever looks for that alone. Nothing where there is
	 * nothing to measure.
	 */
	const distancesOf = (...asked: Measured): string | undefined => {
		const [, , site] = asked;
		const all = new Map<string, { near: Near; what: string }>();
		/** What was found first says what it is. */
		const adds = (near: Near, what: string) => {
			const { from, to } = near;
			const key = [from.residue, from.atom, to.residue, to.atom].join(" ");
			if (!all.has(key)) all.set(key, { near, what });
		};
		for (const near of site ? [] : measuresOf(...asked)) {
			adds(near, isNext(near) ? "nearest atoms of the bases" : NEAREST);
			for (const [name, what] of BACKBONE) {
				const [a, b] = [near.from, near.to].map(({ residue }) =>
					atomsOf([residue]).filter(
						({ atom }) => atom.replace("*", "'") === name,
					),
				);
				const one = nearest(a, b);
				if (one) adds(one, what);
			}
		}
		if (site && hasOthers) {
			const own = whereIs(site);
			for (const residue of own)
				for (const { near } of allTouches().get(residue) ?? [])
					adds(near, `${WITHIN}, ${NEAREST}`);
			for (const near of atomsTouching(recordAtoms(), atomsOf(partsOf(site))))
				adds(near, WITHIN);
		}
		if (site) for (const near of measuresOf(...asked)) adds(near, NEAREST);
		if (all.size === 0) return undefined;
		const cellsOf = ({ residue, atom }: End) => {
			const { name, number, isModified } = residues[residue];
			const base = positions[residue] && baseAt(residue, false);
			return [
				base
					? `${base}${isModified || insteadOf(residue) ? ` (${name})` : ""}`
					: name,
				chainOf(residue).id,
				number,
				atom,
			];
		};
		const lines = [...all.values()]
			.sort((a, b) => a.near.far - b.near.far)
			.map(({ near: { from, to, far }, what }) => [
				name,
				...cellsOf(from),
				...cellsOf(to),
				far.toFixed(2),
				what,
			]);
		const headOf = (end: string) => [
			end,
			...["chain", "number in the file", "atom"].map(
				(what) => `${end} ${what}`,
			),
		];
		const head = [
			"Record",
			...headOf("From"),
			...headOf("To"),
			"Å",
			"Measured",
		];
		return [head, ...lines].map((line) => line.join("\t")).join("\n");
	};
	/** A base that is selected alone, in this copy or in each. */
	const aloneIn = (ranges: readonly Range[], main?: string) => {
		const [[from, to] = [0, 1]] = ranges;
		return ranges.length === 1 && from === to
			? copies.flatMap(({ id, at }) =>
					main === undefined || id === main ? (at.get(from) ?? []) : [],
				)
			: [];
	};
	/** These are the bases that were selected, one after the other and each in its copy. */
	const areThose = (ranges: readonly Range[], spots: readonly BaseIn[]) =>
		spots.length > 0 &&
		isSame(
			joined(spots.map(({ position }): Range => [position, position])),
			ranges,
		);
	/** Two of them are in two copies: of these it is not asked in each copy. */
	const isAcross = (ranges: readonly Range[], spots: readonly BaseIn[]) =>
		spots.length === 2 &&
		spots[0].chain !== spots[1].chain &&
		areThose(ranges, spots);
	const isSeen = (chain: string) => copies.some(({ id }) => id === chain);
	/** One of them is hidden: the base of that number in another copy is not the one that was meant. */
	const isOutOfSight = (
		ranges: readonly Range[],
		spots: readonly BaseIn[] = [],
	) => areThose(ranges, spots) && !spots.every(({ chain }) => isSeen(chain));
	/** These two, where both are to be seen. */
	const acrossOf = (
		ranges: readonly Range[],
		spots: readonly BaseIn[],
	): readonly number[] | undefined => {
		if (!isAcross(ranges, spots)) return undefined;
		const [a, b] = spots.map(({ chain, position }) =>
			copies.find(({ id }) => id === chain)?.at.get(position),
		);
		return a !== undefined && b !== undefined ? [a, b] : undefined;
	};
	/**
	 * What is measured of what is selected: from something that is not the record to each base that touches it, and to the one that is
	 * selected; without it between two bases that are.
	 */
	const measuresOf = (...asked: Measured): readonly Near[] => {
		if (lastly?.asked.every((one, i) => one === asked[i])) return lastly.all;
		lastly = {
			asked: [asked[0], asked[1], asked[2], asked[3]],
			all: measures(...asked),
		};
		return lastly.all;
	};
	/** It is asked for again and again while something else moves. */
	let lastly: { asked: Measured; all: readonly Near[] } | undefined;
	const measures = (
		...[ranges, main, site, spots]: Measured
	): readonly Near[] => {
		if (site) {
			const own = whereIs(site);
			if (own.length === 0) return [];
			const apart = between(site);
			const some = touchedBy(site).slice(0, LINES);
			// Of what touches nothing it is shown where the record begins; of two it is the way from one to the other that is asked for.
			const all =
				some.length > 0 || site.parts || isTouchedOutOfSight(site)
					? some
					: [nearestOf(site) ?? []].flat();
			const alone = isOutOfSight(ranges, spots) ? [] : aloneIn(ranges, main);
			const isShown = all.some(({ from }) => alone.includes(from.residue));
			// Of several copies it is the nearest one that is measured to.
			const base =
				!isShown && alone.length > 0 && nearest(atomsOf(alone), atomsOf(own));
			return [...all, ...(base ? [base] : []), ...(apart ? [apart] : [])];
		}
		const across = acrossOf(ranges, spots ?? []);
		if (across) {
			const [a, b] = across.map((residue) => atomsOf([residue]));
			return [nearest(a, b) ?? []].flat();
		}
		if (isOutOfSight(ranges, spots)) return [];
		const [one, other, ...more] = positionsIn(
			ranges.length < 3 ? ranges : [],
		).slice(0, 3);
		if (other === undefined || more.length > 0) return [];
		return copies.flatMap(({ id, at }) => {
			const [a, b] = [at.get(one), at.get(other)];
			if (a === undefined || b === undefined) return [];
			if (main !== undefined && id !== main) return [];
			const all = [atomsOf([a]), atomsOf([b])];
			// A base is bound to the next one: what is asked is how near the bases are, where the file has both.
			const bases = other - one === 1 ? all.map(ofBase) : [];
			const [from, to] =
				bases.length > 0 && bases.every(({ length }) => length > 0)
					? bases
					: all;
			return nearest(from, to) ?? [];
		});
	};
	/** Two bases that follow each other in the same chain. */
	const areJoined = ({ from, to }: Near) => {
		const [a, b] = [from, to].map(({ residue }) => positions[residue]);
		return (
			a !== undefined &&
			b !== undefined &&
			Math.abs(a - b) === 1 &&
			chainOf(from.residue) === chainOf(to.residue)
		);
	};
	/** And that are measured without their backbone. */
	const isNext = (near: Near) =>
		areJoined(near) &&
		[near.from, near.to].every(
			({ residue }) => ofBase(atomsOf([residue])).length > 0,
		);
	/** "U8 to G45: 9.8 Å between the nearest atoms, O4 and N7", of the lines that no note tells yet. */
	const measureNotes = (...asked: Measured): readonly Note[] => {
		const [ranges, main, site, spots] = asked;
		const all = measuresOf(...asked);
		if (site || acrossOf(ranges, spots ?? [])) {
			const alone = new Set(aloneIn(ranges, main));
			const isBase = ({ residue }: End) => positions[residue] !== undefined;
			// It is one copy of several that is measured to: which one that is has to be known.
			const nameOf = (end: End) =>
				isBase(end) ? baseAt(end.residue) : knownAs(end.residue);
			return all
				.filter(({ from }) => !site || alone.has(from.residue) || !isBase(from))
				.map((one) => ({
					text: `${nameOf(one.from)} to ${nameOf(one.to)}: ${farText(one.far)} ${nearestAtoms(one)}`,
					isFar: true,
				}));
		}
		if (all.length === 0) return [];
		const [first] = all;
		/** Of the next base it is not the bond to it, or every two would be as near as any others. */
		const atoms = (one: Near) =>
			isNext(one)
				? `between the nearest atoms of the bases, ${atomText(one.from)} and ${atomText(one.to)}${isTooNear(one) ? TOO_NEAR : JOINED}`
				: areJoined(one) && isTooNear(one)
					? `between the nearest atoms, ${atomText(one.from)} and ${atomText(one.to)}${JOINED}`
					: nearestAtoms(one);
		const isAlike = all.every(
			(one) =>
				farText(one.far) === farText(first.far) && atoms(one) === atoms(first),
		);
		const own = (one: Near) =>
			`${farText(one.far)} in ${chainText(chainOf(one.from.residue).id)} ${atoms(one)}`;
		const told = !isAlike
			? all.map(own).join("; ")
			: [
					farText(first.far),
					// Also where it is only one: whoever has the same RNA there twice does not know which.
					isSeveral &&
						` in ${chainsText(all.map((one) => chainOf(one.from.residue).id))}`,
					` ${atoms(first)}`,
				]
					.filter(Boolean)
					.join("");
		return [
			{
				text: `${baseAt(first.from.residue, false)} to ${baseAt(first.to.residue, false)}: ${told}`,
				isFar: true,
			},
		];
	};
	/** What is drawn atom by atom also in a ribbon: a line that ends nowhere tells nothing. */
	const closeOf = (...asked: Measured): readonly number[] => {
		const [, , site] = asked;
		const own = new Set(site && whereIs(site));
		return [
			...new Set([
				...measuresOf(...asked).flatMap(({ from, to }) => [
					from.residue,
					to.residue,
				]),
				...(site ? touchedBy(site) : []).flatMap(({ from }) => [
					from.residue,
					...(allTouches().get(from.residue) ?? []).flatMap(({ near }) =>
						own.has(near.to.residue) ? near.to.residue : [],
					),
				]),
			]),
		];
	};
	/**
	 * What touches these bases, each with where that is nearest: "BNZ 201 within 4 Å: 3.3 Å from A21 in chain A". Of protein it is the
	 * whole chain that is told of. Where the person means one copy, what touches only the others is left out.
	 */
	const besideThem = (
		ranges: readonly Range[],
		main?: string,
		spots: readonly BaseIn[] = [],
	): readonly { site: Site; text: string; copy: string }[] => {
		if (!hasOthers || countOf(ranges) === sequence.length) return [];
		const found = new Map<number, Near>();
		const isEach = isAcross(ranges, spots);
		for (const { id, at } of copies) {
			if (main !== undefined && main !== id) continue;
			// Of two bases in two copies each is meant in its own.
			const asked = isEach
				? spots.flatMap(({ chain, position }) =>
						chain === id ? [position] : [],
					)
				: positionsIn(ranges);
			for (const position of asked)
				for (const { near } of allTouches().get(at.get(position) ?? -1) ?? []) {
					const { residue } = near.to;
					const key = isPolymer(residues[residue])
						? -1 - stretchOf(residue)[0]
						: residue;
					if (near.far < (found.get(key)?.far ?? Infinity))
						found.set(key, near);
				}
		}
		return [...found]
			.sort(([, a], [, b]) => a.far - b.far)
			.map(([key, { from, far }]) => {
				const site = key < 0 ? siteOf(...stretchOf(-1 - key)) : siteOf(key);
				return {
					site,
					copy: chainOf(from.residue).id,
					text: `${begun(site.text)} within ${TOUCHING} Å: ${farText(far)} from ${baseAt(from.residue)}`,
				};
			});
	};
	/** In which copies something touches these bases. */
	const touchedIn = (ranges: readonly Range[]) =>
		copies.filter(({ at }) =>
			positionsIn(ranges).some((position) =>
				allTouches().has(at.get(position) ?? -1),
			),
		);
	/** "Nothing within 4 Å in chain B": where it is another copy that something touches nobody would know it otherwise. */
	const freeOf = (ranges: readonly Range[], main?: string) => {
		if (!hasOthers || countOf(ranges) === sequence.length) return undefined;
		const touched = touchedIn(ranges);
		const free = copies.filter(
			(copy) =>
				!touched.includes(copy) &&
				(main === undefined || copy.id === main) &&
				positionsIn(ranges).some((position) => copy.at.has(position)),
		);
		if (touched.length === 0) return undefined;
		// Somebody may see the water there.
		const isWet = ({ at }: Copy) =>
			positionsIn(ranges).some((position) =>
				nearWater().has(at.get(position) ?? -1),
			);
		const isIn = (what: string, those: readonly Copy[]) =>
			those.length > 0 &&
			`${what} within ${TOUCHING} Å in ${chainsText(those.map(({ id }) => id))}`;
		return (
			[
				isIn(
					"Nothing",
					free.filter((copy) => !isWet(copy)),
				),
				isIn("Only water", free.filter(isWet)),
			]
				.filter(Boolean)
				.join(" · ") || undefined
		);
	};
	/** "measured in chain A": the bases that are selected are in every copy, and what is told of them is not. */
	const measuredIn = (...asked: Measured) => {
		const those = new Set(
			measuresOf(...asked).flatMap(({ from }) =>
				positions[from.residue] === undefined ? [] : [chainOf(from.residue).id],
			),
		);
		return isSeveral && those.size > 0
			? `measured in ${chainsText([...those])}`
			: undefined;
	};
	/** What stands on the line of it: the base that it leads to as well, where there may be several, and its atom. */
	const measureText = ({ from, to, far }: Near) =>
		(positions[from.residue] === undefined) ===
		(positions[to.residue] === undefined)
			? farText(far)
			: `${baseAt(from.residue, false)} (${atomText(from)}) ${farText(far)}`;
	/** Whether there is anything in the file that a base can touch. */
	const hasOthers = residues.some((_, i) => isBeside(i));
	/** What touches each base, and which bases touch each of the others, the nearest first; water is left out. */
	let touches: ReadonlyMap<number, readonly Touch[]> | undefined;
	const allTouches = () => {
		if (!touches) {
			const others = residues.flatMap((_, i) => (isBeside(i) ? [i] : []));
			const found = new Map<number, Touch[]>();
			const adds = (residue: number, one: Touch) =>
				found.set(residue, [...(found.get(residue) ?? []), one]);
			for (const near of touching(recordAtoms(), atomsOf(others))) {
				const { from, to, far } = near;
				adds(from.residue, { text: knownAs(to.residue), far, near });
				adds(to.residue, { text: baseAt(from.residue, false), far, near });
			}
			touches = found;
		}
		return touches;
	};
	/** How near water is to each base, and to each water a base: that is only looked for where it is asked for. */
	let wet: ReadonlyMap<number, number> | undefined;
	const nearWater = () => {
		if (!wet) {
			const found = new Map<number, number>();
			const water = residues.flatMap((residue, i) =>
				isElse(i) && isWater(residue) ? [i] : [],
			);
			for (const { from, to, far } of touching(recordAtoms(), atomsOf(water)))
				for (const { residue } of [from, to])
					found.set(residue, Math.min(far, found.get(residue) ?? Infinity));
			wet = found;
		}
		return wet;
	};
	const hasTouches = () => hasOthers && allTouches().size > 0;
	/** For a table: "BNZ 201 (3.3), LYS 2 (3.9)" */
	const touchesOf = (residue: number) =>
		(hasOthers ? (allTouches().get(residue) ?? []) : [])
			.map(({ text, far }) => `${text} (${far.toFixed(1)})`)
			.join(", ");
	/** "2.9 Å from LEU 4 and 3.1 Å from GLY 8": what touches this base */
	const touchAt = (residue: number) => {
		const all = (hasOthers && allTouches().get(residue)) || [];
		const some = all.slice(0, all.length > NAMED ? NAMED - 1 : NAMED);
		return listed([
			...some.map(({ text, far }) => `${farText(far)} from ${text}`),
			...(some.length < all.length
				? [`${all.length - some.length} more within ${TOUCHING} Å`]
				: []),
		]);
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

	const toSite = (site: Site): Target => ({
		site,
		ranges: [],
		cursor: [1, 1],
	});
	/** "protein", "ligand" and "ion": of one it is known which one is meant. */
	const kindAs = (text: string): Target | { why: string } | undefined => {
		const asked = text.trim().toLowerCase();
		const isOther = (i: number) =>
			positions[i] === undefined && !isWater(residues[i]);
		const found =
			asked === "protein"
				? residues.flatMap((residue, i) => {
						if (!isAmino(residue) || positions[i] !== undefined) return [];
						const [first, count] = stretchOf(i);
						// Each once: from its first amino acid.
						const isFirst = !residues.slice(first, i).some(isAmino);
						return isFirst ? [siteOf(first, count)] : [];
					})
				: asked === "ligand" || asked === "ion"
					? residues.flatMap(({ kind }, i) =>
							kind === "other" && isOther(i) && isIon(i) === (asked === "ion")
								? siteOf(i)
								: [],
						)
					: [];
		if (found.length < 2) return found[0] && toSite(found[0]);
		const some = found.slice(0, NAMED).map(({ text }) => text);
		return {
			why: `Which one? ${found.length > NAMED ? `${some.join(", ")} and ${found.length - NAMED} more` : `${some.slice(0, -1).join(", ")} or ${some.at(-1)}`}`,
		};
	};
	/** "MG", "BNZ 201", "LYS 2 in chain P": what is in the file and is not the record. "A" is a base. */
	const namedAs = (text: string): Target | { why: string } | undefined => {
		const [, called = text, id] =
			/^(.+?)\s+in\s+(?:chain\s+)?(\S{1,16})\s*$/i.exec(text) ?? [];
		const asked = called.replace(/\s/g, "").toUpperCase();
		if (/^[ACGUTN]?$/.test(asked)) return undefined;
		// "21–22 of the file", as it is called where no chain has a name.
		const [, from, to] =
			/^\s*(-?\d+[a-z]?)\s*(?:[-–—]|\.\.|to\b)\s*(-?\d+[a-z]?)\s+of\s+the\s+file\s*$/i.exec(
				text,
			) ?? [];
		if (from && !hasChains) {
			const [first, last] = [from, to].map((number) =>
				residues.findIndex(
					(one, i) =>
						positions[i] === undefined &&
						one.number.toUpperCase() === number.toUpperCase(),
				),
			);
			if (first >= 0 && last >= first)
				return toSite(siteOf(first, last - first + 1));
		}
		// "P" is the chain of that name.
		const chain = model.chains.findIndex((one) => one.id === text.trim());
		if (chain >= 0) return targetOf(`chain ${text}`);
		const kind = kindAs(text);
		if (kind) return kind;
		// "PSU": every one of them.
		const modified = joined(
			residues.flatMap(({ name, isModified }, i): Range[] => {
				const position = positions[i];
				return isModified && position && name.toUpperCase() === asked
					? [[position, position]]
					: [];
			}),
		);
		if (modified.length > 0)
			return { cursor: [modified[0][0], modified[0][0]], ranges: modified };
		const all = residues.flatMap(({ name, number, kind }, i) => {
			const isIt =
				asked === `${name}${number}`.toUpperCase() ||
				(kind === "other" && asked === name.toUpperCase()) ||
				(asked === "WATER" && isWater(residues[i]));
			const isThere = !id || chainOf(i).id.toUpperCase() === id.toUpperCase();
			return positions[i] === undefined && isIt && isThere ? [i] : [];
		});
		if (all.length < 2)
			return all.length === 0 ? undefined : toSite(siteOf(all[0]));
		const each = all.map((i) =>
			chainOf(i).id
				? `${chainOf(i).id}:${residues[i].number}`
				: residues[i].number,
		);
		const isMany = each.length > NAMED;
		return {
			why: `There are ${all.length} of ${residues[all[0]].name}: ${isMany ? `${each.slice(0, NAMED).join(", ")} and ${each.length - NAMED} more` : listed(each)}`,
		};
	};

	const targetOf: FileNames["targetOf"] = (asked) => {
		// "145 in chain B" is B:145.
		const text = asked
			.replace(
				/^\s*(-?\d+[a-z]?(?:\s*(?:[-–—]|\.\.|to\b)\s*-?\d+[a-z]?)?)\s+(?:in|of)\s+(chain\s+[^\s:/]{1,16}|[^\s:/]{1,4})\s*$/i,
				"$2:$1",
			)
			// "A:130-A:135"
			.replace(
				/^(\s*(?:chain\s+)?([^\s:/]{1,16})\s*[:/]\s*-?\d+[a-z]?\s*(?:[-–—]|\.\.|to\b)\s*)(?:chain\s+)?\2\s*[:/]\s*/i,
				"$1",
			);
		const [, chainOnly] = /^\s*chain\s+([^\s:/]{1,16})\s*$/i.exec(text) ?? [];
		const [, id = chainOnly, ...ends] =
			/^\s*(?:chain\s+)?([^\s:/]{1,16})\s*[:/]\s*(-?\d+[a-z]?)\s*(?:(?:[-–—]|\.\.|to\b)\s*(-?\d+[a-z]?)\s*)?$/i.exec(
				text,
			) ?? [];
		const isLike = (a: string, b: string) =>
			a.toUpperCase() === b.toUpperCase();
		if (!id) return namedAs(asked);
		const ids = model.chains.map((chain) => chain.id);
		const exact = ids.indexOf(id);
		const chain = exact < 0 ? ids.findIndex((one) => isLike(one, id)) : exact;
		// "small:1" is the name of a record: only what is as short as most chains are, or is called one, was meant as a chain.
		if (chain < 0 && id.length > 4 && !/^\s*chain\s/i.test(text))
			return undefined;
		if (chain < 0)
			return {
				why: `The file has no chain ${id}: it has ${chainsText(ids)}`,
			};
		if (chainOnly) {
			const copy = byChain[chain];
			if (!copy)
				return toSite(
					siteOf(starts[chain], model.chains[chain].residues.length),
				);
			const all = spanOf(copy);
			return { cursor: [all[0], all[0]], ranges: [all], chain: ids[chain] };
		}
		const found: number[] = [];
		const others: number[] = [];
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
			if (position === undefined) others.push(starts[chain] + at);
			else found.push(position);
		}
		if (others.length > 0) {
			if (found.length > 0) return { why: why(others[0], RUN) };
			const first = Math.min(...others);
			return toSite(siteOf(first, Math.max(...others) - first + 1));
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
			const touched = copies.flatMap(({ id, at }) => {
				const text = touchAt(at.get(position) ?? -1);
				return text
					? [copies.length > 1 ? `in ${chainText(id)} ${text}` : text]
					: [];
			});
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
				...touched,
			]
				.filter(Boolean)
				.join(" · ");
		},
		// What touches what is only looked for once somebody copies a table.
		columnsOf: () => {
			return copies.flatMap((copy) => {
				const { id, at } = copy;
				const where = hasChains ? chainText(id) : "the model";
				return [
					{
						head: `Number in ${where}`,
						cellOf: (position: number) =>
							residues[at.get(position) ?? -1]?.number ?? "missing",
					},
					// Only where one of them is another: else it says what stands in the second column.
					...([...at.values()].some(
						(residue) =>
							residues[residue].isModified || insteadOf(residue) !== undefined,
					)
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
						cellOf: (position: number) =>
							farIn(copy, position)?.toFixed(1) ?? "",
					},
					...(hasTouches()
						? [
								{
									head: `Within ${TOUCHING} Å in ${where}${whole ? ", without what is hidden" : ""}`,
									// Nothing stands where the copy lacks the base.
									cellOf: (position: number) => {
										const residue = at.get(position);
										if (residue === undefined) return "";
										const water = nearWater().get(residue);
										return (
											[
												touchesOf(residue),
												water !== undefined && `water (${water.toFixed(1)})`,
											]
												.filter(Boolean)
												.join(", ") || "none"
										);
									},
								},
							]
						: []),
				];
			});
		},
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
			if (found) {
				const all = id
					? [found.id]
					: copies.flatMap(({ id, at }) =>
							[...at.values()].some((i) => residues[i].number === number)
								? [id]
								: [],
						);
				return all.length > NAMED
					? `Residue ${number} is in ${all.length} chains of the file: it takes the chain too, as in ${found.id}:${number}`
					: `Residue ${number} of the file is ${listed(all.map((one) => `${one}:${number}`))}`;
			}
			const others = id
				? []
				: residues.flatMap((residue, i) =>
						positions[i] === undefined && residue.number === number
							? siteOf(i).place
							: [],
					);
			if (others.length > 0 && others.length <= NAMED)
				return `${number} in the file is ${listed(others)}`;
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
			return {
				id: copy.id,
				apart,
				all: told.length,
				far: told.flatMap((at) => farIn(copy, at) ?? []),
			};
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
			{ id, apart, all, far }: (typeof found)[number],
			where: string,
			chain?: string,
		): Note[] => {
			if (all === 0) return [];
			if (apart.length === 0) {
				const lacking = pairs.length - all;
				const those =
					pairs.length === 1
						? "The pair"
						: lacking > 0
							? `${all} of ${pairs.length} pairs`
							: `${all === 2 ? "Both" : `All ${all}`} pairs`;
				const [least, most] = [Math.min(...far), Math.max(...far)].map((one) =>
					one.toFixed(1),
				);
				const rest =
					lacking > 0
						? `, ${lacking} ${lacking === 1 ? "lacks" : "lack"} a base`
						: "";
				// Whether they are pairs there nobody has looked: "all is well" would be too much.
				return [
					{
						text: `${those} in ${where}: base centres ${least === most ? least : `${least}–${most}`} Å apart${rest} · hydrogen bonds not checked`,
						isWell: true,
					},
				];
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
					{ ...first, far: found.flatMap(({ far }) => far) },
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
		const called = isWater(residue) ? "Water" : residue.name;
		small.set(called, [...(small.get(called) ?? []), i]);
	});
	const kinds = [...small].filter(([called]) => called !== "Water");
	names.others = [
		...kinds.slice(0, NAMED).map(([called]) => called),
		...ofChains
			.filter(({ copy }) => copy === undefined)
			.slice(0, 1)
			.map(({ text }) => text.replace("Chain", "chain")),
	];
	names.together = siteOfAll;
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
		// Protein in the chain of a copy: that chain is told of as the record.
		const proteins = model.chains.flatMap(({ id, residues: own }, chain) => {
			const count = byChain[chain] ? own.filter(isAmino).length : 0;
			return count > 0
				? `protein (${count} ${count > 1 ? "residues" : "residue"})${hasChains ? ` in ${chainText(id)}` : ""}`
				: [];
		});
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
			small.size + proteins.length > 0 &&
				`Also in the file: ${listed([...proteins, ...[...small.keys()].map((called) => (called === "Water" ? "water" : called))])}`,
			...notesOn([[1, sequence.length]]).map(({ text }) => text),
		]
			.filter(Boolean)
			.join(". ");
	};

	return {
		name,
		/** Some of the file is hidden. */
		isLess: whole !== undefined,
		residues,
		copies,
		/** The other chains that are not only small molecules, each with its first residue. */
		others: model.chains.flatMap(({ id, residues }, chain) =>
			!byChain[chain] && residues.filter(isPolymer).length > 1
				? [
						{
							id,
							first: starts[chain],
							length: residues.length,
							what: whatIs(chain),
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
		whereAre: (
			ranges: readonly Range[],
			chain?: string,
			spots: readonly BaseIn[] = [],
		) => {
			// "45 in chain B, 62 in chain A"
			if (isAcross(ranges, spots))
				return spots
					.map(({ chain, position }) => {
						return `${position} in ${chainText(chain)}${isSeen(chain) ? "" : " (hidden)"}`;
					})
					.join(", ");
			const isGone = isOutOfSight(ranges, spots);
			if (!isSeveral) return "";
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
			// Bases that were selected in one copy, which is hidden now.
			if (isGone)
				return [
					`in ${chainText(spots[0].chain)} (hidden)`,
					found.length > 0 && `also ${textOf(found, !found.every(isWhole))}`,
				]
					.filter(Boolean)
					.join(", ");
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
		siteOf,
		siteOfAll,
		whereIs,
		siteText,
		besideThem,
		besideIt,
		/** The copies that it touches. */
		copiesBeside: (site: Site) => byCopy(touchedBy(site)).map(({ id }) => id),
		/** Whether this residue touches the record, or is touched by something. */
		isTouched: (residue: Residue) =>
			(hasOthers && allTouches().has(numberOf.get(residue) ?? -1)) ||
			(isWater(residue) && nearWater().has(numberOf.get(residue) ?? -1)),
		/** Of several waters at once nothing is told but that they are none of it. */
		isWater: (site: Site) =>
			site.residues.length > 1 && site.residues.every(isWater),
		insteadOf,
		freeOf,
		isAcross,
		isOutOfSight,
		/** How somebody could write it who types it. */
		writtenAs: ({ text, residues: own }: Site): readonly string[] => {
			const [first, last] = [own[0], own[own.length - 1]];
			const { id } = chainOf(numberOf.get(first) ?? 0);
			const ends = own.length > 1 ? [first, last] : [first];
			const inChain = `${id}:${ends.map(({ number }) => number).join("-")}`;
			// "3–7 of chain P" has a dash that is on no key.
			const typed = text.replace("–", "-");
			if (!id) return [typed];
			return typed === text ? [text, inChain] : [inChain, typed];
		},
		measuredIn,
		distancesOf,
		touchedBy,
		measuresOf,
		measureNotes,
		measureText,
		closeOf,
		acrossOf,
		touchesOf,
		/** Whether anything but water touches the record. */
		hasTouches,
		/** Ligands and ions that have a name in the drawing: where there are many kinds, none. */
		small: kinds.length > KINDS ? [] : kinds.map(([, all]) => all[0]),
		/** Why its atoms cannot be shown one by one. */
		noSticks:
			residues.reduce((sum, { atoms }) => sum + atoms.length, 0) > ATOMS
				? "This model has too many atoms to show each of them"
				: undefined,
		tints: tintsIn(model),
		/** Of what is not the record, and in a ribbon only of what is drawn atom by atom there: the colours that no value has. */
		otherTints: (isRibbon: boolean, close: ReadonlySet<number>) => {
			const those = residues.filter(
				(residue, i) =>
					positions[i] === undefined &&
					(!isRibbon || !isPolymer(residue) || close.has(i)),
			);
			const found = tintsIn({ name, chains: [{ id: "", residues: those }] });
			return found.some(([called]) => called !== "C" && called !== "metal")
				? found
				: [];
		},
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
