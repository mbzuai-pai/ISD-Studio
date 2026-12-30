import { expect, test } from "@playwright/test";
import { type Cited, citing } from "../src/design-system/components/citing";
import {
	allSaid,
	saying,
	sourceSaid,
} from "../src/design-system/components/saying";
import { markdown } from "../src/design-system/markdown";
import {
	asHtml,
	tableAsCells,
	tableAsHtml,
} from "../src/design-system/markdownCopy";

// How a thing of the project is said among the agent's words, and what is pasted of it (src/design-system/components/citing.ts and
// saying.ts); no page is needed.

const record = (name: string, more: Partial<Cited> = {}): Cited => ({
	kind: "record",
	name,
	within: "riboswitch-set",
	state: "current",
	...more,
});
const RECORD = record("RNA-003");
const REGION = record("RNA-012", { kind: "region", range: "35–52" });
const PAIR = record("RNA-004", {
	kind: "pair",
	range: "3–21",
	bases: ["G", "C"],
});
const thing = (name: string): Cited => ({
	kind: "artifact",
	name,
	state: "current",
});
const FIGURE = thing("Figure-2");
const GENOME = record(
	"NZ_CP009273.1_Escherichia_coli_BW25113_chromosome_4631469-4640942",
);
const TO = "isd://p/dataset/1/record/x";
/** What stands there: the chip in brackets, and in it, behind "!", where it leads if that is another thing, and what became of it. */
const page = (words: string, cited: Cited) => {
	const { before, label, after, is, isOther } = citing(words, TO, cited);
	return `${before}[${label}${isOther ? " !" : is ? " ·" : ""}${is ? ` ${is}` : ""}]${after}`;
};

test("a chip takes the place of the name in the agent's words", () => {
	for (const [words, cited, stands] of [
		["RNA-003", RECORD, "[RNA-003]"],
		["rna 003", RECORD, "[RNA-003]"],
		["RNA-3", RECORD, "[RNA-003]"],
		["ＲＮＡ－００３", RECORD, "[RNA-003]"],
		["003", RECORD, "[RNA-003]"],
		["record RNA-003", RECORD, "record [RNA-003]"],
		["RNA-003 hairpin", RECORD, "[RNA-003] hairpin"],
		["RNA-002 and RNA-003", RECORD, "RNA-002 and [RNA-003]"],
		["the RNA-003-like fold", RECORD, "the [RNA-003]-like fold"],
		// A shorter word and other zeros are the same name.
		["Fig. 2", FIGURE, "[Figure-2]"],
		["Figure 02", FIGURE, "[Figure-2]"],
		["Figure 2a", FIGURE, "[Figure-2]a"],
		["Exp. 4", thing("Experiment-004"), "[Experiment-004]"],
		["Experiment 4", thing("Experiment-004"), "[Experiment-004]"],
		["riboswitch-set", thing("riboswitch-set"), "[riboswitch-set]"],
		["riboswitch-set", RECORD, "[riboswitch-set/RNA-003]"],
		["the riboswitch set", thing("riboswitch-set"), "the [riboswitch-set]"],
		["Clone 7", record("Clone 7 of plate B"), "[Clone 7 of plate B]"],
		["图2", thing("图2"), "[图2]"],
		// Where the agent says which of two it means, the chip does, by whichever of the dataset's names.
		["riboswitch-set/RNA-003", RECORD, "[riboswitch-set/RNA-003]"],
		["Dataset-1/RNA-003", RECORD, "[riboswitch-set/RNA-003]"],
		[
			"screen/RNA-003",
			{ ...RECORD, within: "screen.csv" },
			"[screen.csv/RNA-003]",
		],
		[
			"in my set/RNA-003",
			{ ...RECORD, within: "my set" },
			"in [my set/RNA-003]",
		],
		// The chip says more than they do.
		["RNA-012", REGION, "[RNA-012:35–52]"],
		["35-52", REGION, "[RNA-012:35–52]"],
		["nucleotides 35–52", REGION, "nucleotides [RNA-012:35–52]"],
		["RNA-012:35-52", REGION, "[RNA-012:35–52]"],
		["RNA-012:35..52", REGION, "[RNA-012:35–52]"],
		["RNA-012 (35 to 52)", REGION, "[RNA-012:35–52]"],
		["RNA-012, positions 35–52", REGION, "[RNA-012:35–52]"],
		["RNA-012 3 times", REGION, "[RNA-012:35–52] 3 times"],
		["RNA-012:35", { ...REGION, range: "35" }, "[RNA-012:35]"],
		["RNA-004:3-21 pair", PAIR, "[RNA-004 pair G3·C21]"],
		["RNA-004 pair 21·3", PAIR, "[RNA-004 pair G3·C21]"],
		["the G3–C21 pair", PAIR, "the [RNA-004 pair G3·C21] pair"],
		["RNA-012 from 35 to 52", REGION, "[RNA-012:35–52]"],
		["RNA-012 (nt 35–52)", REGION, "[RNA-012:35–52]"],
		["35–52 nt", REGION, "[RNA-012:35–52]"],
		["nucleotides 35-52 of RNA-012", REGION, "nucleotides [RNA-012:35–52]"],
		[
			"in all of the sequences that were aligned to the family, nucleotides 35-52 of RNA-012",
			REGION,
			"in all of the sequences that were aligned to the family, nucleotides [RNA-012:35–52]",
		],
		["RNA-012: 18 nt hairpin", REGION, "[RNA-012:35–52]: 18 nt hairpin"],
		["RNA-012 (18 nt)", REGION, "[RNA-012:35–52] (18 nt)"],
		["RNA-012, 5-7 pairs", REGION, "[RNA-012:35–52], 5-7 pairs"],
		// What says more in its brackets stays whole.
		["RNA-012 (35-52, stem 3)", REGION, "[RNA-012:35–52] (35-52, stem 3)"],
		[
			"16S:1,035-1,052",
			record("16S", { range: "1035–1052" }),
			"[16S:1035–1052]",
		],
		[
			"NC_000913:4631469-4640942",
			record("NC_000913.3", { range: "4631469–4640942" }),
			"[NC_000913.3:4631469–4640942]",
		],
		["RNA-012 5' end", { ...REGION, range: "5" }, "[RNA-012:5] 5' end"],
		["position 5", { ...REGION, range: "5" }, "position [RNA-012:5]"],
		["the C21-G3 pair", PAIR, "the [RNA-004 pair G3·C21] pair"],
		["pair 3-21", { ...PAIR, bases: undefined }, "pair [RNA-004 pair 3·21]"],
		// What stands before a slash is no dataset where it is a record.
		["RNA-002/RNA-003", RECORD, "RNA-002/[RNA-003]"],
		["records/RNA-003", RECORD, "records/[RNA-003]"],
		["(riboswitch-set/RNA-003)", RECORD, "([riboswitch-set/RNA-003])"],
		["hsa-miR-21", record("hsa-mir-21"), "[hsa-mir-21]"],
		["RNA-003²", RECORD, "[RNA-003]²"],
		["RNA-003's 5' end", RECORD, "[RNA-003]'s 5' end"],
		["Figure 2D", FIGURE, "[Figure-2]D"],
		["RNA-003b", RECORD, "[RNA-003]b"],
		["RNA-012:3D model", REGION, "[RNA-012:35–52]:3D model"],
		["RNA-004 G3 with C21", PAIR, "[RNA-004 pair G3·C21] G3 with C21"],
		["RNA-012 and RNA-012:35-52", REGION, "RNA-012 and [RNA-012:35–52]"],
		// Its own number is no count of what follows.
		[
			"Experiment 4 results",
			thing("Experiment-004"),
			"[Experiment-004] results",
		],
		["Figure 2 clusters", FIGURE, "[Figure-2] clusters"],
		["Figure 2 of 5", FIGURE, "[Figure-2] of 5"],
		["Figure 2 h", FIGURE, "[Figure-2] h"],
		["Experiment 4 day 2", thing("Experiment-004"), "[Experiment-004] day 2"],
		["Sample B replicates", thing("Sample-B"), "[Sample-B] replicates"],
		["nt 30–34, then nt 35–52", REGION, "nt 30–34, then nt [RNA-012:35–52]"],
		["RNA-012: 2–3 stems", REGION, "[RNA-012:35–52]: 2–3 stems"],
		["RNA-012 [2-4]", REGION, "[RNA-012:35–52] [2-4]"],
		["ＲＮＡ－０１２：３５－５２", REGION, "[RNA-012:35–52]"],
		["RNA‑003", RECORD, "[RNA-003]"],
		[
			"E\u0301chantillon 2",
			record("\u00c9chantillon-2"),
			"[\u00c9chantillon-2]",
		],
		["RNA-012 10-20 nt", REGION, "[RNA-012:35–52] 10-20 nt"],
		[
			"RNA-012 positions 30–33 and 56–60",
			REGION,
			"[RNA-012:35–52] positions 30–33 and 56–60",
		],
		["RNA-012:35‑52", REGION, "[RNA-012:35–52]"],
		["positions 35 through 52", REGION, "positions [RNA-012:35–52]"],
		["RNA-012 at positions 35–52", REGION, "[RNA-012:35–52]"],
		["RNA-012:35-52的发夹", REGION, "[RNA-012:35–52]的发夹"],
		["RNA-012（35–52）", REGION, "[RNA-012:35–52]"],
		["第35-52位", REGION, "第[RNA-012:35–52]位"],
		["记录RNA-003", RECORD, "记录[RNA-003]"],
		// A place inside the one it leads to is no other, and the bases of a region are more than the chip says.
		["RNA-012 position 40", REGION, "[RNA-012:35–52] position 40"],
		[
			"RNA-012 with positions 35–40 removed",
			REGION,
			"[RNA-012:35–52] with positions 35–40 removed",
		],
		["RNA-012 G35–C52", REGION, "[RNA-012:35–52] G35–C52"],
		["P6", record("P4-P6"), "[P4-P6]"],
		// They name a part of what it leads to.
		["RNA-003:35-52", RECORD, "[RNA-003]:35-52"],
	] as const)
		expect(page(words, cited), words).toBe(stands);
	for (const words of ["", "…", TO])
		expect(page(words, FIGURE), words).toBe("[Figure-2]");
});

test("words that name another thing stand in the chip, and it says where they lead", () => {
	const leads = "the link says RNA-003";
	for (const [words, cited, stands] of [
		["RNA-002", RECORD, `[RNA-002 ! ${leads}]`],
		["record RNA-002", RECORD, `record [RNA-002 ! ${leads}]`],
		["RNA-002 hairpin", RECORD, `[RNA-002 ! ${leads}] hairpin`],
		["RNA-002-like", RECORD, `[RNA-002-like ! ${leads}]`],
		["RNA-002:35-52", RECORD, `[RNA-002:35-52 ! ${leads}]`],
		// Of another dataset the same name is another record.
		[
			"tRNA-controls/RNA-003",
			RECORD,
			"[tRNA-controls/RNA-003 ! the link says riboswitch-set/RNA-003]",
		],
		[
			"Dataset-2/RNA-003",
			RECORD,
			"[Dataset-2/RNA-003 ! the link says riboswitch-set/RNA-003]",
		],
		[
			"riboswitch-set/RNA-002",
			RECORD,
			"[riboswitch-set/RNA-002 ! the link says riboswitch-set/RNA-003]",
		],
		["RNA-013", REGION, "[RNA-013 ! the link says RNA-012:35–52]"],
		["RNA-013:35-52", REGION, "[RNA-013:35-52 ! the link says RNA-012:35–52]"],
		["RNA-012:35-50", REGION, "[RNA-012:35-50 ! the link says RNA-012:35–52]"],
		[
			"RNA-012 (35-50)",
			REGION,
			"[RNA-012 (35-50) ! the link says RNA-012:35–52]",
		],
		["RNA-012:35", REGION, "[RNA-012:35 ! the link says RNA-012:35–52]"],
		["35-50", REGION, "[35-50 ! the link says RNA-012:35–52]"],
		[
			"RNA-005:3-21 pair",
			PAIR,
			"[RNA-005:3-21 pair ! the link says RNA-004 pair G3·C21]",
		],
		[
			"positions 35-50",
			REGION,
			"positions [35-50 ! the link says RNA-012:35–52]",
		],
		[
			"nt 35-50 of RNA-012",
			REGION,
			"nt [35-50 of RNA-012 ! the link says RNA-012:35–52]",
		],
		[
			"RNA-012 (35-50, stem 3)",
			REGION,
			"[RNA-012 (35-50, stem 3) ! the link says RNA-012:35–52]",
		],
		[
			"RNA-012 position 60",
			REGION,
			"[RNA-012 position 60 ! the link says RNA-012:35–52]",
		],
		[
			"RNA-013:1,035-1,052",
			REGION,
			"[RNA-013:1,035-1,052 ! the link says RNA-012:35–52]",
		],
		[
			"the G3-C22 pair",
			PAIR,
			"the [G3-C22 ! the link says RNA-004 pair G3·C21] pair",
		],
		["A3-U21", PAIR, "[A3-U21 ! the link says RNA-004 pair G3·C21]"],
		["Figure 3", FIGURE, "[Figure 3 ! the link says Figure-2]"],
		[
			"35-50 of RNA-012",
			REGION,
			"[35-50 of RNA-012 ! the link says RNA-012:35–52]",
		],
		[
			"the 3-22 pair",
			PAIR,
			"the [3-22 ! the link says RNA-004 pair G3·C21] pair",
		],
		["RNA-002:1,035-1,052", RECORD, `[RNA-002:1,035-1,052 ! ${leads}]`],
		["RNA-012 35–50", REGION, "[RNA-012 35–50 ! the link says RNA-012:35–52]"],
		// The hyphens that no line ends at, and words that nothing stands between.
		[
			"Figure 3 clusters",
			FIGURE,
			"[Figure 3 ! the link says Figure-2] clusters",
		],
		["RNA 2 shows it", RECORD, `[RNA 2 ! ${leads}] shows it`],
		[
			"ＲＮＡ－０１２：３５－５０",
			REGION,
			"[ＲＮＡ－０１２：３５－５０ ! the link says RNA-012:35–52]",
		],
		["RNA-002, 72 nt", RECORD, `[RNA-002 ! ${leads}], 72 nt`],
		["RNA-002, E. coli", RECORD, `[RNA-002 ! ${leads}], E. coli`],
		[
			"RNA-012:60-70, 11 nt",
			REGION,
			"[RNA-012:60-70 ! the link says RNA-012:35–52], 11 nt",
		],
		["RNA\u2015002", RECORD, `[RNA\u2015002 ! ${leads}]`],
		["see Figure‑3", FIGURE, "see [Figure‑3 ! the link says Figure-2]"],
		["nt 35‑50", REGION, "nt [35‑50 ! the link says RNA-012:35–52]"],
		["RNA-002的茎环", RECORD, `[RNA-002 ! ${leads}]的茎环`],
		["如Figure 3所示", FIGURE, "如[Figure 3 ! the link says Figure-2]所示"],
		[
			"Figure 3 shows it",
			FIGURE,
			"[Figure 3 ! the link says Figure-2] shows it",
		],
		["Figure 3's axis", FIGURE, "[Figure 3 ! the link says Figure-2]'s axis"],
		[
			"(tRNA-controls/RNA-003)",
			RECORD,
			"([tRNA-controls/RNA-003 ! the link says riboswitch-set/RNA-003])",
		],
		[
			"record RNA-002",
			record("RNA-003_mut"),
			"record [RNA-002 ! the link says RNA-003_mut]",
		],
		[
			"chr1:100-200:+",
			record("chr1:100-200:-"),
			"[chr1:100-200:+ ! the link says chr1:100-200:-]",
		],
		["ssrA (−)", record("ssrA (+)"), "[ssrA (−) ! the link says ssrA (+)]"],
		["see Fig. 3a", FIGURE, "see [Fig. 3a ! the link says Figure-2]"],
		["图3", thing("图2"), "[图3 ! the link says 图2]"],
		["Sample-A", thing("Sample-B"), "[Sample-A ! the link says Sample-B]"],
		["chrX", thing("chr1"), "[chrX ! the link says chr1]"],
		[
			"hsa-let-7b",
			record("hsa-let-7a"),
			"[hsa-let-7b ! the link says hsa-let-7a]",
		],
		["ssrA (+)", record("ssrA (-)"), "[ssrA (+) ! the link says ssrA (-)]"],
		// What became of it is said as well.
		[
			"RNA-002",
			{ ...RECORD, state: "gone" },
			`[RNA-002 ! ${leads}, that version not kept]`,
		],
		[
			"RNA-002",
			{ ...RECORD, state: "unresolved" },
			`[RNA-002 ! ${leads}, not found in this project]`,
		],
	] as const)
		expect(page(words, cited), words).toBe(stands);
});

test("words that name nothing stay before the chip", () => {
	for (const [words, cited] of [
		["the same hairpin", REGION],
		["Stem 3", FIGURE],
		["the 47 records", FIGURE],
		["47", FIGURE],
		["both", FIGURE],
		["Figures 1 and 2", FIGURE],
		["Fi 3", FIGURE],
		["undefined", FIGURE],
		["the 47", thing("Thermus-2")],
		["pre-RNA-002", RECORD],
		["NA-003", RECORD],
		["RNA-3-2", record("RNA-3")],
		["set1 and set2", record("set1_rna5")],
		["the sample a second time", thing("Sample-B")],
		// A number is no strand.
		["ssrA 2", record("ssrA (-)")],
		// Nor is a number or a letter of a sentence one of a name.
		["the figure I made", FIGURE],
		["the figure (2 panels)", FIGURE],
		["figure 3 days ago", FIGURE],
		["Figure 2–4", FIGURE],
		["Figure S2", FIGURE],
		["the experiment I ran", thing("Experiment-004")],
		["the sample I used", thing("Sample-B")],
		["an RNA 3D model", RECORD],
		["the RNA 5' end", RECORD],
		["the RNA 5′ UTR", RECORD],
		["RNA 4-way junction", RECORD],
		["the RNA G-quadruplex", RECORD],
		["RNA 1 of 47", RECORD],
		["the 3 stems", record("3")],
		["the 5' end", { ...REGION, range: "5" }],
		["5 hairpins", { ...REGION, range: "5" }],
		["the U6 snRNA", { ...REGION, range: "5" }],
		["G3 and C21", PAIR],
		["position 3 with 21", PAIR],
		["an RNA 1.5 Å structure", RECORD],
		["RNA 10 µM", RECORD],
		["RNA 4 helices", RECORD],
		["the experiment 5 plates were from", thing("Experiment-004")],
		["the RNA 3p end", RECORD],
		["the experiment 24 h after transfection", thing("Experiment-004")],
		["the experiment 3 day time course", thing("Experiment-004")],
		["experiment 3 May", thing("Experiment-004")],
		["experiment 4 May", thing("Experiment-004")],
		["experiment 2024", thing("Experiment-004")],
		["experiment 1998", thing("Experiment-004")],
		["experiment 2024-05-01", thing("Experiment-004")],
		// Where there are more of them, one may well be the right one.
		["Figure 3 and 4", FIGURE],
		["Sample A and B", thing("Sample-B")],
		["positions 35 and 52", REGION],
		["bases 35-40 pair with 47-52", REGION],
		["G4-C20 and A5-U19", PAIR],
		["positions 35–40 and 47–52", REGION],
		// A length, a place inside, and bases.
		["10-20 nt", REGION],
		["the 8-nt loop at positions 40–47", REGION],
		["the G35–C52 stem", REGION],
		["35 % of them", { ...REGION, range: "35" }],
		["35 %", { ...REGION, range: "35" }],
		["G4", { ...REGION, range: "35" }],
		["(((((....)))))", REGION],
		["[[..]]", REGION],
		["{{..}}", REGION],
		["<<..>>", REGION],
		// Without a number, or with nothing else, no name tells another.
		["tRNA-Phe", thing("tRNA-Leu")],
		["Lab note", thing("Lab notes 2")],
		["1043", record("1042")],
	] as const) {
		const { label } = citing("", TO, cited);
		expect(page(words, cited), words).toBe(`${words} [${label}]`);
	}
});

test("a long name is what the agent calls it, or keeps both of its ends", () => {
	const short = "NZ_CP009273.1_Escher…631469-4640942";
	expect(page("NZ_CP009273.1", GENOME)).toBe("[NZ_CP009273.1…]");
	expect(page("the NZ_CP009273.1 genome", GENOME)).toBe(
		"the [NZ_CP009273.1…] genome",
	);
	expect(page("this genome", GENOME)).toBe(`this genome [${short}]`);
	// What says less than a name does is none.
	expect(page("coli", GENOME)).toBe(`[${short}]`);
	expect(page("NZ_CP009273.1_K12", GENOME)).toBe(
		`NZ_CP009273.1_K12 [${short}]`,
	);
	expect(page("NZ CP009273.1", GENOME)).toBe(`[${short}]`);
	expect(page("A small hairpin", record(`A-site ${"x".repeat(40)}`))).toMatch(
		/^A small hairpin \[A-site x+…x+\]$/,
	);
	// What Studio has no name for is what the agent says, whole.
	const said = "the comparison of the energies in both of the datasets";
	expect(page(said, { kind: "artifact", state: "unresolved" })).toBe(
		`[${said} · not found in this project]`,
	);
	expect(page("NZ_CP009274.1", GENOME)).toBe(
		`[NZ_CP009274.1 ! the link says ${short}]`,
	);
	expect(citing("this genome", TO, GENOME).whole).toBe(GENOME.name);
	// The other strand is another record.
	const strand = (sign: string) =>
		`NZ_CP009273.1_E_coli:4631469-4640942(${sign})`;
	expect(citing(strand("+"), TO, record(strand("-")))).toMatchObject({
		label: strand("+"),
		isOther: true,
	});
	expect(citing(strand("-"), TO, record(strand("-"))).isOther).toBe(false);
});

test("no character that is not seen gets into a chip from the agent's words", () => {
	expect(page("RNA-002\u202e", RECORD)).toBe(
		"[RNA-002 ! the link says RNA-003]",
	);
	expect(page("RNA-\u200b002 or so", RECORD)).toBe(
		"[RNA-002 ! the link says RNA-003] or so",
	);
	expect(saying("the\u202e one", TO, RECORD)).toBe("the one RNA-003");
	expect(saying("it", TO, record("RNA-\u202e300"))).toBe("it RNA-300");
});

const known = (uri: string) =>
	({
		"isd://p/record/3": RECORD,
		"isd://p/artifact/9": {
			...FIGURE,
			name: undefined,
			state: "unresolved",
		} as Cited,
		"isd://p/genome": GENOME,
		"isd://p/ncbi": record("gi|12345|ref|NC_000913.3|"),
		"isd://p/formula": record("=HYPERLINK(1)"),
		"isd://p/a(b)": FIGURE,
	})[uri];

test("what is pasted says what the page does, with the whole name and without an address", () => {
	expect(saying("RNA-002", TO, RECORD)).toBe("RNA-002 (the link says RNA-003)");
	expect(saying("RNA-002 stem", TO, { ...RECORD, state: "stale" })).toBe(
		"RNA-002 (the link says RNA-003, older version) stem",
	);
	expect(saying("NZ_CP009273.1", TO, GENOME)).toBe(GENOME.name);
	expect(saying("what nobody knows", TO)).toBe("what nobody knows");
	const wrong = "[RNA-002](isd://p/record/3)";
	for (const [around, tag] of [
		["# ", "</h"],
		["> ", "</p>"],
		["- ", "</li>"],
	])
		expect(asHtml(allSaid(markdown(around + wrong), known)), around).toContain(
			`RNA-002 (the link says RNA-003)${tag}`,
		);
	const text = [
		"# On [RNA-003](isd://p/record/3)",
		"",
		"Neither has [**RNA-002**](isd://p/record/3), as *[Figure-9](isd://p/artifact/9)* and [a page](https://rfam.org) say.",
		"",
		"> [RNA-003](isd://p/record/3) is quoted",
		"",
		"- [NZ_CP009273.1](isd://p/genome) and [what nobody knows](isd://p/file/x.csv)",
		"",
		"| Record | n |",
		"| --- | --- |",
		"| [RNA-003](isd://p/record/3) | 5 |",
	].join("\n");
	const html = asHtml(allSaid(markdown(text), known));
	for (const has of [
		">On RNA-003</h",
		"Neither has RNA-002 (the link says RNA-003), as <em>Figure-9 (not found in this project)</em> and",
		'<a href="https://rfam.org">a page</a>',
		"RNA-003 is quoted",
		`<li>${GENOME.name} and what nobody knows</li>`,
		">RNA-003</td>",
	])
		expect(html).toContain(has);
	expect(html).not.toContain("isd:");
	expect(sourceSaid(text, known)).toBe(
		[
			"# On RNA-003",
			"",
			"Neither has RNA-002 (the link says RNA-003), as *Figure-9 (not found in this project)* and [a page](https://rfam.org) say.",
			"",
			"> RNA-003 is quoted",
			"",
			`- ${GENOME.name} and what nobody knows`,
			"",
			"| Record | n |",
			"| --- | --- |",
			"| RNA-003 | 5 |",
		].join("\n"),
	);
});

test("only what is a link is another in the Markdown that is pasted", () => {
	const link = "[RNA-003](isd://p/record/3)";
	for (const same of [
		`\`${link}\``,
		`\`\`\`\n${link}\n\`\`\``,
		`a list\n\n    ${link}`,
		`- one\n\n  \`\`\`\n  ${link}\n  \`\`\``,
		`\\${link}`,
		"isd://p/record/3 by itself",
		"nothing of the project, [a page](https://rfam.org)",
	])
		expect(sourceSaid(same, known), same).toBe(same);
	for (const [one, other] of [
		[`\`${link}\` and ${link}`, `\`${link}\` and RNA-003`],
		["![Figure-2](isd://p/a(b))", "Figure-2"],
		["Look! [Figure-2](isd://p/a(b))", "Look! Figure-2"],
		["Look\\![Figure-2](isd://p/a(b))", "Look\\!Figure-2"],
		["> - [RNA-003\n>   hairpin](isd://p/record/3)", "> - RNA-003 hairpin"],
		[
			"| a |\n| - |\n| [`a\\|b`](isd://p/record/3) |",
			"| a |\n| - |\n| a\\|b RNA-003 |",
		],
		["[*the* 2\\* one](isd://p/record/3)", "the 2\\* one RNA-003"],
		["[\\&lt; 5](isd://p/record/3)", "\\&lt; 5 RNA-003"],
		["[&lt;b> it](isd://p/record/3)", "\\<b> it RNA-003"],
		["[q0z1q0z](isd://p/record/3)", "q0z1q0z RNA-003"],
		["[RNA-003](ISD://p/record/3)", "RNA-003"],
		["[RNA-003]( <isd://p/record/3> 'it is \\' so' )", "RNA-003"],
		['[RNA-003](isd://p/record/3 "a \\" title")', "RNA-003"],
		["[RNA-003\nhairpin](isd://p/record/3), so", "RNA-003 hairpin, so"],
		["> [RNA-003\n> hairpin](isd://p/record/3), so", "> RNA-003 hairpin, so"],
		["[a [b] RNA-003](isd://p/record/3)", "a [b] RNA-003"],
		["[a \\[ RNA-003](isd://p/record/3)", "a [ RNA-003"],
		["[the isd: one](isd://p/record/3)", "the isd: one RNA-003"],
		[`${link}${link}\r\n${link}`, "RNA-003RNA-003\r\nRNA-003"],
	] as const)
		expect(sourceSaid(one, known), one).toBe(other);
});

test("a name from the data breaks no table, and is worked out nowhere", () => {
	const text =
		"| Record | n |\n| --- | --- |\n| [this](isd://p/ncbi) | 5 |\n| [=HYPERLINK(1)](isd://p/formula) | 6 |";
	const source = sourceSaid(text, known);
	expect(source).toContain("| this gi\\|12345\\|ref\\|NC_000913.3\\| | 5 |");
	const [table] = allSaid(markdown(text), known);
	if (table.kind !== "table") throw new Error("no table");
	expect(markdown(source)[0]).toEqual({
		...table,
		rows: markdown(source).flatMap((one) =>
			one.kind === "table" ? one.rows : [],
		),
	});
	expect(tableAsCells(table)).toContain("this gi|12345|ref|NC_000913.3|\t5");
	expect(tableAsCells(table)).toContain("'=HYPERLINK(1)\t6");
	expect(tableAsHtml(table)).toContain(">'=HYPERLINK(1)</td>");
});
