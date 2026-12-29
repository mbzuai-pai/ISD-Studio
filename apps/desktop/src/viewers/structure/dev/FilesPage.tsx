// The structure page with files: /?structure&files, where a stand-in answers as Studio does, with the recorded answers of
// tests/fixtures/structures. `&files=` takes one or several of `CASES`, with commas.
import { useMemo } from "react";
import type {
	ModelStructure,
	SecondaryStructure,
} from "../../../workspace-protocol/types";
import { type ReadStructure, RecordFiles } from "../RecordFiles";

const RECORD = {
	ref: "isd://studio/record",
	name: "HP-001",
	sequence: "GGCACGAAAGUGCC",
};
const CASES = [
	"slow",
	"no2d",
	"no3d",
	"missing2d",
	"missing3d",
	"broken",
	"differs",
	"gone",
	"doubts",
	"notes",
	"nochains",
	"once",
	"once2d",
	"late",
	"mute",
	"swapped",
	"long",
	"other",
	"wet",
	"unpaired",
	"named",
	"values",
	"short",
	"apart",
] as const;

const VALUES = [
	{
		name: "SHAPE",
		values: Array.from(RECORD.sequence, (_, i) => (i % 5) / 4),
		least: 0,
		most: 1,
	},
];
/** What the file calls the residues that are other bases, and those that fit in more than one way. */
const OTHERS = ["102", "103"];
const AMBIGUOUS = ["112", "113", "114"];
const APART: [number, number][] = [
	[1, 14],
	[2, 7],
	[8, 13],
];
/** Another molecule. */
const TURNED: { [letter: string]: string | undefined } = {
	A: "C",
	C: "G",
	G: "U",
	U: "A",
};

const waits = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function FilesPage({ cases }: { cases: string }) {
	/** The same files, for whatever record they are read. */
	const files = cases.replace(/,?other/, "");
	/** Another version of the model alone leaves the drawing as it is. */
	const flat = files.replace(/,(gone|notes)/g, "");
	const read = useMemo((): ReadStructure => {
		const is = (one: (typeof CASES)[number]) => files.split(",").includes(one);
		let isAgain = false;
		let isDrawnAgain = false;
		return async (asked, of) => {
			// Each file is given for the other one.
			const file = is("swapped")
				? asked.endsWith("model")
					? "flat"
					: "model"
				: asked;
			const answer = await fetch("/tests/fixtures/structures/hairpin.json");
			const recorded: { model: ModelStructure; secondary: SecondaryStructure } =
				await answer.json();
			const isModel = file.endsWith("model");
			await waits(is("slow") ? (isModel ? 12000 : 2000) : 20);
			// The model fails at once, and when it comes the drawing is there.
			if (is("late") && !isModel) await waits(2000);
			if (is("late") && isModel && isAgain) await waits(4000);
			if (is("once2d") && !isModel) {
				const isLate = isDrawnAgain;
				isDrawnAgain = true;
				if (!isLate) throw new Error("The file is missing or cannot be read.");
				await waits(1500);
			}
			if (is("mute")) throw new Error();
			const isLost =
				is(isModel ? "missing3d" : "missing2d") ||
				(isModel && is("once") && !isAgain);
			isAgain ||= isModel;
			if (isLost) throw new Error("The file is missing or cannot be read.");
			if (!isModel) {
				const { secondary } = recorded;
				if (is("differs")) return secondary;
				return {
					...secondary,
					matches: true,
					notes: secondary.notes.slice(0, 1),
					...(is("unpaired") && { pairs: [] }),
					// Of another fold than the model: only the first pair is one of its own.
					...(is("apart") && { pairs: APART }),
				};
			}
			if (is("broken"))
				throw new Error(
					"Line 212: the atom line is cut short before the end of z.",
				);
			const { model } = recorded;
			if (is("wet")) {
				// Its water has a chain of its own, as in many files.
				const [first] = model.chains;
				const water = first.residues.filter(({ water }) => water);
				model.chains.push({
					...first,
					id: "W",
					residues: [401, 402, 403].flatMap((number) =>
						water.map((one) => ({ ...one, number: `${number}` })),
					),
				});
			}
			// Both chains end before the record does.
			if (is("short"))
				for (const chain of model.chains)
					chain.residues = chain.residues.filter(
						({ position }) => !position || position < 13,
					);
			const isUnlike = is("nochains") || of !== RECORD.ref;
			const [first, ...others] = model.map?.chains ?? [];
			return {
				...model,
				state: is("gone") ? "gone" : model.state,
				notes: is("notes")
					? [
							"The file has 20 models, and only the first is shown.",
							"The file has no list of the residues that are missing.",
							"The file has more than one location or name for A:105, A:106 and 3 more residues. Of each, the one with the highest mean occupancy is shown, or the first of equals.",
						]
					: model.notes,
				chains: isUnlike
					? model.chains.map((chain) => ({
							...chain,
							residues: chain.residues.map((one) => {
								const turned =
									one.kind === "nucleotide" ? TURNED[one.name] : undefined;
								return {
									...one,
									...(turned && { letter: turned, name: turned }),
									position: null,
								};
							}),
						}))
					: is("doubts")
						? model.chains.map((chain, i) => ({
								...chain,
								// Two bases of the first chain are others than those of the record.
								residues: chain.residues.map((one) =>
									i > 0
										? one
										: OTHERS.includes(one.number)
											? { ...one, letter: "A", name: "A" }
											: AMBIGUOUS.includes(one.number)
												? { ...one, position: null }
												: one,
								),
							}))
						: model.chains,
				map: isUnlike
					? {
							by: "proposed",
							runs: [],
							chains: (model.map?.chains ?? []).map((one) => ({
								...one,
								note: "The chain does not match the record.",
							})),
						}
					: is("doubts") && model.map
						? {
								...model.map,
								chains: [
									{
										...first,
										note: "Part of the chain fits the record in more than one way, so that part is left without positions.",
										left_out: AMBIGUOUS,
										ambiguous: AMBIGUOUS,
										differing: OTHERS.length,
									},
									...others,
								],
							}
						: model.map,
			};
		};
	}, [files]);
	const has = (one: string) => cases.split(",").includes(one);
	const called = has("long")
		? "hairpin_with_benzene_model_3_relaxed_2026-12-29_final_version.pdb"
		: "hairpin.pdb";
	return (
		<RecordFiles
			record={
				has("other")
					? { ...RECORD, ref: "other", name: "HP-002" }
					: has("named")
						? { ...RECORD, name: "SAM-I riboswitch, aptamer domain, G3C" }
						: RECORD
			}
			secondary={
				has("no2d") ? undefined : { ref: `${flat}/flat`, name: "hairpin.dbn" }
			}
			model={has("no3d") ? undefined : { ref: `${files}/model`, name: called }}
			read={read}
			tracks={has("values") ? VALUES : undefined}
		/>
	);
}
