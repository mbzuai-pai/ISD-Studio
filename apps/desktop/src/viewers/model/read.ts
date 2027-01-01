// What Studio answers about a structure file, as the views take it (docs/design/workspace-protocol-details.md, "Structures").
import type {
	ModelResidue,
	ModelStructure,
	SecondaryStructure as SecondaryAnswer,
} from "../../workspace-protocol/types";
import type { Range, SecondaryStructure } from "../structure/elements";
import { begun } from "../structure/say";
import { joined } from "../structure/selection";
import { chainsText, chainText, listed } from "./file";
import type { Linked, Residue } from "./model";

/** Two letters at the head of an atom's name that are no carbon or boron with a letter of its place: "CL1", "BR" of a modified base. */
const HALOGEN = /^(CL|BR)/;

/**
 * The element of an atom that the file gives none for, as many programs that predict a structure do not: by its name. In a base or
 * an amino acid the first letter tells it ("H5'", "1HB", "OP1"); an ion has its element's name; and in a ligand "CA" is a carbon.
 */
function elementOf(name: string, { kind, name: of, atoms }: ModelResidue) {
	const letters = name.toUpperCase().replace(/^[^A-Z]+/, "");
	const [halogen] = HALOGEN.exec(letters) ?? [];
	if (kind === "nucleotide" || kind === "amino")
		return halogen ?? (letters.startsWith("SE") ? "SE" : letters.slice(0, 1));
	if (atoms.length === 1 && of.toUpperCase().startsWith(letters))
		return letters.replace(/[^A-Z].*$/, "");
	return halogen ?? letters.slice(0, 1);
}

const residueOf = (found: ModelResidue): Residue => ({
	number: found.number,
	name: found.name,
	// The service gives none for water and the like, and the viewer writes "N" for what is not known.
	letter: found.letter || "N",
	kind:
		found.kind === "nucleotide"
			? "nucleotide"
			: found.kind === "amino"
				? "amino"
				: "other",
	isModified: found.modified,
	isWater: found.water,
	atoms: found.atoms.map(([name, element, x, y, z]) => ({
		name,
		element: element || elementOf(name, found),
		x,
		y,
		z,
	})),
});

/** The model of an answer, with the position in the record of each of its residues. */
export function linkedOf(answer: ModelStructure): Linked {
	const positions: (number | undefined)[] = [];
	const unlinked = new Set<number>();
	const lacking = new Set<number>();
	const uncompared: string[] = [];
	const compared = new Map(answer.map?.chains.map((one) => [one.chain, one]));
	const chains = answer.chains.flatMap(({ id, residues }) => {
		// A residue that the file only names as missing has no atoms, and so has none of those that are listed apart. The viewer takes
		// as missing every position that no residue of a copy has, so these are no residues of the model.
		const there = residues.filter(({ atoms }) => atoms.length > 0);
		const told = compared.get(id);
		if (answer.map && !told && there.some(({ kind }) => kind === "nucleotide"))
			uncompared.push(id);
		// What fits in more than one way is left out as well.
		const open = new Set(told?.left_out);
		for (const one of there) {
			const { position, number } = one;
			if (!position && open.has(number)) unlinked.add(positions.length);
			if (lacksAtoms(one)) lacking.add(positions.length);
			positions.push(position ?? undefined);
		}
		return there.length > 0 ? [{ id, residues: there.map(residueOf) }] : [];
	});
	const file = answer.ref.label || undefined;
	return {
		model: { name: file ?? "model", file, chains },
		positions,
		lacking,
		...(answer.map && { unlinked, uncompared }),
	};
}

type Named = { name: string; sequence: string };
/** Where a base of the file is another one than that of the record, with both of them. */
type Other = { position: number; letter: string };
const FEW = 3;
/** Also where nobody knows one of them, as with many modified bases: that is no difference. */
const isSameBase = (a: string, b: string) =>
	[a, b].some((one) => one.toUpperCase() === "N") ||
	a.toUpperCase().replace("T", "U") === b.toUpperCase().replace("T", "U");
const counted = (n: number, what: string, many: string) =>
	`${n.toLocaleString("en")} ${n === 1 ? what : many}`;
/** "2 bases differ from HP-001: C5 is G in the file and A9 is U" */
function differText(all: readonly Other[], { name, sequence }: Named) {
	const [first, ...others] = all.map(
		({ position, letter }) =>
			[`${sequence[position - 1]}${position} is ${letter}`] as const,
	);
	const isFew = all.length <= FEW;
	const some = [`${first} in the file`, ...(isFew ? others : []).flat()];
	return `${counted(all.length, "base differs", "bases differ")} from ${name}${isFew ? ":" : ", the first:"} ${listed(some)}`;
}

/** The structure of an answer as the two-dimensional views draw it, or why they cannot draw it over the record. */
export function drawnOf(
	answer: SecondaryAnswer,
	record?: Named,
): { structure: SecondaryStructure } | { why: string } {
	if (answer.matches === false) {
		const others =
			record && answer.sequence?.length === record.sequence.length
				? [...answer.sequence].flatMap((letter, i): Other[] =>
						isSameBase(letter, record.sequence[i])
							? []
							: [{ position: i + 1, letter }],
					)
				: [];
		return {
			why:
				record && others.length > 0
					? `${differText(others, record)}.`
					: // The service writes what differs after what it has to say of the file.
						(answer.notes.at(-1) ?? "It is not the structure of this record."),
		};
	}
	const sequence =
		(answer.matches && record?.sequence) ||
		answer.sequence ||
		"N".repeat(answer.length);
	return { structure: { sequence, pairs: answer.pairs } };
}

/** What a person must know of a file. */
export type Told = {
	text: string;
	/** What is drawn may not be what they think it is, and they have to check it. */
	isDoubt?: boolean;
	/** What stands beside the name of the file, so that nobody has to open the notes to learn that it is not all of it, or another one: "1 of 20", "other version". */
	part?: string;
	/** It tells only that all is as it should be, or how it came about. */
	isWell?: boolean;
	/** The bases that it tells of, and their chain where it is not each. */
	those?: { ranges: readonly Range[]; chain?: string };
};

/** What the sugar of every nucleotide has, and its base. What only some have, or only those in a strand, is not asked for. */
const SUGAR = ["C1'", "C2'", "C3'", "C4'", "C5'", "O3'", "O4'", "O5'"];
const RING = ["N1", "C2", "N3", "C4", "C5", "C6"];
const RINGS = [...RING, "N7", "C8", "N9"];
const BASE_OF: { [letter: string]: readonly string[] | undefined } = {
	A: [...RINGS, "N6"],
	G: [...RINGS, "O6", "N2"],
	C: [...RING, "O2", "N4"],
	U: [...RING, "O2", "O4"],
	T: [...RING, "O2", "O4"],
};
function lackingOf({ kind, atoms, letter, modified }: ModelResidue) {
	if (kind !== "nucleotide" || atoms.length === 0) return [];
	const there = new Set(atoms.map(([atom]) => atom.replace("*", "'")));
	// A modified base can have another ring.
	const base = (!modified && BASE_OF[letter]) || [];
	return [...base, ...SUGAR].filter((one) => !there.has(one));
}
const lacksAtoms = (one: ModelResidue) => lackingOf(one).length > 0;
/** The ribbon is as smooth where half of a nucleotide is not in the file, and nobody would know it from there. */
function incompleteText({ chains }: ModelStructure) {
	const all = chains.flatMap(({ id, residues }) =>
		residues
			.filter(({ kind, atoms }) => kind === "nucleotide" && atoms.length > 0)
			.map((one) => ({ ...one, id })),
	);
	const lacking = all.filter(lacksAtoms);
	if (lacking.length === 0) return [];
	const some = lacking
		.slice(0, FEW)
		.map(({ id, number }) => (id ? `${id}:${number}` : number));
	const more = lacking.length - some.length;
	const those =
		lacking.length === all.length
			? `${all.length === 1 ? "The nucleotide lacks" : `${all.length === 2 ? "Both" : `All ${all.length.toLocaleString("en")}`} nucleotides lack`} atoms, such as ${listed([...new Set(lacking.flatMap(lackingOf))].slice(0, FEW))}`
			: `${lacking.length.toLocaleString("en")} of ${counted(all.length, "nucleotide", "nucleotides")} ${lacking.length === 1 ? "lacks" : "lack"} atoms, ${listed([...some, ...(more > 0 ? [`${more.toLocaleString("en")} more`] : [])])}`;
	return [`${those}. The ribbon is drawn as if they were there.`];
}

/** The notes of the service that have to be checked. It has no other word for these: they are known by what they say. */
const DOUBTS =
	/has changed since it was added to the project|only the length was compared|not aligned to the record/;

/** The record is an RNA: a chain of the same bases that is DNA has another shape. */
function dnaText({ chains }: ModelStructure, chain: string) {
	const all = (chains.find(({ id }) => id === chain)?.residues ?? []).filter(
		({ position, atoms }) => position && atoms.length > 0,
	);
	// What a modified one has for a sugar is its own affair.
	const plain = all.filter(({ modified }) => !modified);
	const dna = plain.filter(({ name, atoms }) => {
		const has = (one: string) =>
			atoms.some(([atom]) => atom.replace("*", "'") === one);
		return /^D[ACGTU]$/.test(name) || (has("C2'") && !has("O2'"));
	});
	if (dna.length === 0) return [];
	return [
		dna.length === plain.length
			? `${begun(chainText(chain))} is DNA, not RNA`
			: `${dna.length} of ${all.length} nt in ${chainText(chain)} ${dna.length === 1 ? "is" : "are"} DNA`,
	];
}

/** "model 1 of 20", of "The file has 20 models, and only the first is shown." */
function partText(text: string) {
	const [, count, what] =
		/ has ([\d,]+) (model|entrie)s, and only the first/.exec(text) ?? [];
	return count && `${what === "model" ? what : "entry"} 1 of ${count}`;
}

/** Of an answer about the file with this name, against a record: first what to check, then what else there is. */
export function toldOf(
	answer: SecondaryAnswer | ModelStructure,
	file: string,
	record: Named,
): readonly Told[] {
	const versions: string[] = [];
	const doubts = answer.notes
		.filter((text) => DOUBTS.test(text))
		.map((text): Told => ({ text }));
	const others = answer.notes.filter((text) => !DOUBTS.test(text));
	let how: string | undefined;
	if (answer.state === "gone")
		versions.push(
			`This is ${file} as it is now: the version that this record had is no longer there.`,
		);
	if (answer.record_state === "gone")
		versions.push(
			`It is compared with ${record.name} as it is now: the version that the file was linked to is no longer there.`,
		);
	if (answer.kind === "model") {
		for (const { chain, note, differing } of answer.map?.chains ?? []) {
			const of = chainText(chain);
			// The service writes of "the chain" and "the record": here there are several chains, and the record has a name.
			const named = note
				.replaceAll("The chain", begun(of))
				.replaceAll("the chain", of)
				.replaceAll("the record", record.name)
				// It is said next which these are, as far as their numbers tell.
				.replace("is left without positions", "is not matched");
			if (named)
				doubts.push({
					text:
						named.includes(of) || named.includes(begun(of))
							? named
							: `${begun(of)}: ${named}`,
				});
			if (!/T/i.test(record.sequence))
				doubts.push(...dnaText(answer, chain).map((text) => ({ text })));
			if (differing === 0) continue;
			const own = answer.chains.find(({ id }) => id === chain)?.residues ?? [];
			const found = own.flatMap(({ position, letter, atoms }): Other[] =>
				position &&
				atoms.length > 0 &&
				!isSameBase(letter, record.sequence[position - 1] ?? "")
					? [{ position, letter }]
					: [],
			);
			doubts.push({
				text: `${begun(of)}: ${
					found.length === differing
						? differText(found, record)
						: `${counted(differing, "base differs", "bases differ")} from ${record.name}`
				}`,
				...(found.length === differing && {
					those: {
						ranges: joined(
							found.map(({ position }): Range => [position, position]),
						),
						chain: chain || undefined,
					},
				}),
			});
		}
		others.push(...incompleteText(answer));
		const linked = [...new Set(answer.map?.runs.map(({ chain }) => chain))];
		if (linked.length > 0)
			how = `Studio matched ${chainsText(linked)} to ${record.name} by comparing the sequences. Nobody has checked this yet.`;
	}
	// What cannot be drawn over the record is said in the place of the drawing.
	else if (answer.matches === false) others.pop();
	const isDrawn = answer.kind === "model" || answer.matches !== false;
	return [
		...versions.map(
			(text): Told => ({ text, isDoubt: true, part: "other version" }),
		),
		...doubts.map((one): Told => ({ ...one, isDoubt: true })),
		...others.map(
			(text): Told => ({
				text: isDrawn
					? text
					: text.replace("only the first is shown", "only the first was read"),
				part: partText(text),
			}),
		),
		...(how ? [{ text: how, isWell: true }] : []),
	];
}
