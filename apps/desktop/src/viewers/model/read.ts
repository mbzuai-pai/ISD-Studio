// What Studio answers about a structure file, as the views take it (docs/design/workspace-protocol-details.md, "Structures").
import type {
	ModelResidue,
	ModelStructure,
	SecondaryStructure as SecondaryAnswer,
} from "../../workspace-protocol/types";
import type { SecondaryStructure } from "../structure/elements";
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
	const chains = answer.chains.flatMap(({ id, residues }) => {
		// A residue that the file only names as missing has no atoms, and so has none of those that are listed apart. The viewer takes
		// as missing every position that no residue of a copy has, so these are no residues of the model.
		const there = residues.filter(({ atoms }) => atoms.length > 0);
		for (const { position } of there) positions.push(position ?? undefined);
		return there.length > 0 ? [{ id, residues: there.map(residueOf) }] : [];
	});
	return { model: { name: answer.ref.label || "model", chains }, positions };
}

/** The structure of an answer as the two-dimensional views draw it, or why they cannot draw it over the record. */
export function drawnOf(
	answer: SecondaryAnswer,
	record?: { sequence: string },
): { structure: SecondaryStructure } | { why: string } {
	if (answer.matches === false) {
		// The service writes what differs after what it has to say of the file.
		const differs = answer.notes.at(-1) ?? "";
		return {
			why: `The structure cannot be drawn over the record. ${differs}`.trim(),
		};
	}
	const sequence =
		(answer.matches && record?.sequence) ||
		answer.sequence ||
		"N".repeat(answer.length);
	return { structure: { sequence, pairs: answer.pairs } };
}
