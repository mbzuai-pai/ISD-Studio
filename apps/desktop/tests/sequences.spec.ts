// What the viewer of sequences (src/viewers/sequence) makes of letters, motifs and places, and which letters it asks for. Without a page.
import { expect, test } from "@playwright/test";
import type { Rgb } from "../src/design-system/colour";
import { arrowOf, outlineOf, paintsOf } from "../src/viewers/sequence/paint";
import {
	boxOf,
	columnsOf,
	fastaOf,
	foundIn,
	isQuiet,
	isSameTurned,
	type Kind,
	many,
	motifOf,
	ofNumbered,
	partnerOf,
	pastedAs,
	placeOf,
	reversed,
	runsOf,
	sizeOf,
	sumOf,
	toggled,
	turned,
	unitOf,
} from "../src/viewers/sequence/sequence";
import { ACROSS, ROWS, Sheet } from "../src/viewers/sequence/sheet";

test("what can be a motif is one, and a name that has other signs is none", () => {
	expect(motifOf(" ggaUUaca ", "rna")).toBe("GGAUUACA");
	expect(motifOf("GGNNYR", "dna")).toBe("GGNNYR");
	// What a file has can be looked for as it is copied: inosine in a primer, and selenocysteine.
	expect(motifOf("GGIAC", "dna")).toBe("GGIAC");
	expect(motifOf("SQUGKT", "protein")).toBe("SQUGKT");
	// A part of an alignment with its gaps, and what is masked in it.
	expect(motifOf("GG-GAA..ACUU", "rna")).toBe("GGGAAACUU");
	expect(motifOf("--ggaUUACA", "rna")).toBe("GGAUUACA");
	expect(motifOf("GGAuuryGG", "rna")).toBe("GGAUURYGG");
	// "U-A" is a name, and a place, before it is two letters.
	expect(motifOf("U-A", "rna")).toBeUndefined();
	// As it is pasted: in groups, with its ends, and in lines that begin with a number.
	for (const words of [
		"GGA UUA CA",
		"5'-GGAUUACA-3'",
		"5′ GGAUUACA 3′",
		"  1 ggau  5 uaca",
		"GGAU\nUACA",
	])
		expect(motifOf(words, "rna"), words).toBe("GGAUUACA");
	for (const words of ["G", "", "RNA-7", "GAPDH", "GG-AU", "E2F", "57"])
		expect(motifOf(words, "rna"), words).toBeUndefined();
	expect(motifOf("KRxG", "protein")).toBe("KRXG");
	expect(motifOf("CsrA*", "protein")).toBe("CSRA*");
	expect(motifOf("Bob", "protein")).toBeUndefined();
	expect(motifOf("MKR SKR", "protein")).toBe("MKRSKR");
	// It has nothing but letters of residues.
	expect(motifOf("RNA helicase", "protein")).toBeUndefined();
	// One that is not known is looked for by itself.
	expect(motifOf("n", "dna")).toBe("N");
	expect(motifOf("x", "protein")).toBe("X");
	expect(motifOf("N", "protein")).toBeUndefined();
	// What is neither has letters all the same.
	expect(motifOf("hello", "other")).toBe("HELLO");
	expect(motifOf("he-lo", "other")).toBeUndefined();
});

test("the name of a chromosome is no motif, though each of its letters is a sign for bases", () => {
	for (const words of ["chrM", "ChrM", "Gsk"])
		expect(motifOf(words, "dna"), words).toBeUndefined();
	// Whoever writes in one size means the signs, and bases are bases in both.
	for (const words of ["gantc", "GANTC", "GAUuaca", "Gattaca", "ACGTnnnACGT"])
		expect(motifOf(words, "dna"), words).toBe(words.toUpperCase());
});

test("what is copied from a file is pasted as its letters", () => {
	expect(pastedAs("GGAUUACA")).toBeUndefined();
	expect(pastedAs("GGAU\nUACA\n")).toBe("GGAU UACA");
	expect(pastedAs(">RNA-005/1-8 probed\r\nGGAU\r\nUACA\r\n")).toBe("GGAUUACA");
	// The first one of several, and without the brackets under it.
	expect(pastedAs(">a\nGGAU\n((..\n>b\nCCCC")).toBe("GGAU");
	expect(pastedAs("GGAUUACA\n((....))")).toBe("GGAUUACA");
	expect(pastedAs("GGAUUACA\n((....)) (-12.30)")).toBe("GGAUUACA");
	expect(pastedAs("GGAUUACA\n((.||.)) -1.20")).toBe("GGAUUACA");
	// A record of an alignment has gaps, which are none of its letters.
	expect(pastedAs(">a\nGG-AU\nU..ACA")).toBe("GGAUUACA");
	// The line of a name is the name, and a list of names is none of letters.
	expect(pastedAs(">RNA-005 probed\n")).toBe("RNA-005");
	expect(pastedAs("RNA-005\nRNA-006")).toBe("RNA-005 RNA-006");
	// Small letters in lines are no words, nor is the end of a line a blank.
	const masked = `mkwvtfislllfssaysrgvfrrdahkse${"VAHRFKDLGEENFKALVLIA".repeat(4)}`;
	const lines = masked.match(/.{1,60}/g)?.join("\n");
	expect(motifOf(pastedAs(`>p1\n${lines}\n`) ?? "", "protein")).toBe(
		masked.toUpperCase(),
	);
	// As GenBank and EMBL number them: in groups of ten, before the line or behind it.
	expect(
		motifOf(
			pastedAs(
				"        1 mkwvtfisll lfssaysrgv\n       21 frrdahksev ahrfkdlgee",
			) ?? "",
			"protein",
		),
	).toBe("MKWVTFISLLLFSSAYSRGVFRRDAHKSEVAHRFKDLGEE");
	expect(
		motifOf(
			pastedAs(
				"     mkwvtfisll lfssaysrgv        20\n     frrdahksev ahrfkdlgee        40",
			) ?? "",
			"protein",
		),
	).toBe("MKWVTFISLLLFSSAYSRGVFRRDAHKSEVAHRFKDLGEE");
	expect(motifOf("mkwvtfisll lfssaysrgv frr", "protein")).toBe(
		"MKWVTFISLLLFSSAYSRGVFRR",
	);
	// What is too long to be looked for has a name.
	const long = "ACGU".repeat(1250);
	expect(pastedAs(`>chr1 long\n${long}`)).toBe(long);
	expect(pastedAs(`>chr1 long\n${long}A`)).toBe("chr1");
	expect(pastedAs(`${long}\n${long}`)).toBe(`${long} ${long}`);
});

test("each base finds the one that it pairs with", () => {
	const partners = (brackets: string) =>
		Array.from({ length: brackets.length }, (_, at) =>
			partnerOf((n) => brackets.charAt(n), at),
		);
	const no = undefined;
	expect(partners("((.(.)))")).toEqual([7, 6, no, 5, no, 3, 1, 0]);
	// Pairs that cross others have signs of their own.
	expect(partners("([)].{<}>AB.ab")).toEqual([
		2,
		3,
		0,
		1,
		no,
		7,
		8,
		5,
		6,
		12,
		13,
		no,
		9,
		10,
	]);
	// Where the other one is missing, or its letters have not come, there is none.
	expect(partners("(.(.)")).toEqual([no, no, 4, no, 2]);
	expect(partners("..)")).toEqual([no, no, no]);
});

test("any two colours are told apart without their letters, by who sees no red, no green or no blue too", () => {
	// Machado, Oliveira and Fernandes (2009) for who sees none of them; the distance is that of OKLab, times 100.
	const eyes: Record<string, number[][]> = {
		all: [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1],
		],
		"no green": [
			[0.367322, 0.860646, -0.227968],
			[0.280085, 0.672501, 0.047413],
			[-0.01182, 0.04294, 0.968881],
		],
		"no red": [
			[0.152286, 1.052583, -0.204868],
			[0.114503, 0.786281, 0.099216],
			[-0.003882, -0.048116, 1.051998],
		],
		"no blue": [
			[1.255528, -0.076749, -0.178779],
			[-0.078411, 0.930809, 0.147602],
			[0.004733, 0.691367, 0.3039],
		],
	};
	const times = (rows: number[][], by: number[]) =>
		rows.map((row) => row.reduce((sum, n, i) => sum + n * by[i], 0));
	const labOf = (colour: number, eye: number[][]) => {
		const linear: Rgb = [0, 8, 16].map((by) => {
			const c = ((colour >> by) & 255) / 255;
			return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		}) as unknown as Rgb;
		const seen = times(eye, [...linear]).map((c) =>
			Math.min(Math.max(c, 0), 1),
		);
		const cones = times(
			[
				[0.4122214708, 0.5363325363, 0.0514459929],
				[0.2119034982, 0.6806995451, 0.1073969566],
				[0.0883024619, 0.2817188376, 0.6299787005],
			],
			seen,
		).map(Math.cbrt);
		return times(
			[
				[0.2104542553, 0.793617785, -0.0040720468],
				[1.9779984951, -2.428592205, 0.4505937099],
				[0.0259040371, 0.7827717662, -0.808675766],
			],
			cones,
		);
	};
	for (const [theme, ground] of [
		["dark", [19, 20, 22]],
		["light", [245, 246, 248]],
	] as const)
		for (const [kind, letters] of [
			["rna", "ACGU"],
			["protein", "AFSKDG"],
		] as const) {
			const { strong } = paintsOf(kind, theme, [...ground]);
			for (const [who, eye] of Object.entries(eyes)) {
				const labs = [...letters].map((letter) =>
					labOf(strong[letter.charCodeAt(0)], eye),
				);
				labs.forEach((a, i) => {
					for (const [n, b] of labs.slice(i + 1).entries())
						expect(
							100 * Math.hypot(...a.map((x, k) => x - b[k])),
							`${theme}, ${who}: ${letters[i]} and ${letters[i + 1 + n]}`,
						).toBeGreaterThan(10);
				});
			}
		}
});

test("a motif is found with the codes for several letters, over gaps, and as often as it is there", () => {
	const found = (
		letters: string,
		motif: string,
		kind: Kind = "rna",
		isAligned = true,
	) =>
		foundIn(letters, motif, kind, isAligned).map(
			([from, to]) => `${from}-${to}`,
		);
	expect(found("AAAA", "AA")).toEqual(["0-1", "1-2", "2-3"]);
	expect(found("ggaTTaca", "GGAUUACA")).toEqual(["0-7"]);
	expect(found("GGAUUACA", "GGATTACA", "dna")).toEqual(["0-7"]);
	expect(found("GAUCGUUC", "GWYC")).toEqual(["0-3", "4-7"]);
	// What is not known in the file is met by an N alone.
	expect(found("GGNCC", "GGACC")).toEqual([]);
	expect(found("GGNCC", "GGNCC")).toEqual(["0-4"]);
	expect(found("GGRCC", "GGACC")).toEqual([]);
	expect(found("G--GA-UC", "GGAU")).toEqual(["0-6"]);
	expect(found("--GGAU", "GGAU")).toEqual(["2-5"]);
	expect(found("MKRxKR", "KR", "protein")).toEqual(["1-2", "4-5"]);
	expect(found("MKRSKR", "KX", "protein")).toEqual(["1-2", "4-5"]);
	// Nothing but N is meant as it is written, and each run of them is one.
	expect(found("GGNNNNAUn-NA", "N")).toEqual(["2-5", "8-10"]);
	expect(found("GGNNNNAUn-NA", "NNN")).toEqual(["2-5"]);
	expect(found("NNN", "N")).toEqual(["0-2"]);
	expect(found("MXXK", "X", "protein")).toEqual(["1-2"]);
	// A sign of the file is met by one that stands for as much, as the service has it.
	expect(found("GGRCC", "GGRCC")).toEqual(["0-4"]);
	expect(found("GGRCC", "GGDCC")).toEqual(["0-4"]);
	expect(found("GG?CC*", "GGNCC")).toEqual([]);
	expect(found("MK*", "KX", "protein")).toEqual([]);
	// A gap is passed over in an alignment only.
	expect(found("G--GA-UC", "GGAU", "rna", false)).toEqual([]);
	expect(found("UN-NA", "N", "rna", false)).toEqual(["1-1", "3-3"]);
	// A T is a letter of its own in a protein.
	expect(found("MTU", "MU", "protein")).toEqual([]);
});

test("gaps, small letters and what is not known are quiet, and asparagine is not", () => {
	const quiet = (letters: string, kind: Kind) =>
		[...letters].filter((letter) => isQuiet(letter, kind)).join("");
	expect(quiet("ACGUNgn-.R", "rna")).toBe("Ngn-.");
	expect(quiet("MNXK*x-", "protein")).toBe("Xx-");
});

test("the other strand is written as the file is", () => {
	expect(turned("GATTacaN", "dna")).toBe("NtgtAATC");
	expect(turned("GAUUacaN", "rna")).toBe("NuguAAUC");
	expect(turned("GR-Y", "rna")).toBe("R-YC");
});

test("the other strand is read backwards", () => {
	expect(reversed("GGAUUC")).toBe("GAAUCC");
	expect(reversed("GGATTY")).toBe("RAAUCC");
	for (const motif of ["ACGURYSWKMBDHVN", "GGNNYR"])
		expect(reversed(reversed(motif))).toBe(motif);
	expect(["GAATTC", "GAAUUC", "GGNCC"].map(isSameTurned)).toEqual([
		true,
		true,
		true,
	]);
	expect(isSameTurned("GATTC")).toBe(false);
	// Where a motif is on the one strand, the turned one is on the other.
	const letters = "GGAUCCGAUUACGGCAUUAGC";
	const turned = reversed(letters);
	const places = foundIn(letters, "GAUU", "rna", false).map(
		([, to]) => letters.length - 1 - to,
	);
	expect(
		foundIn(turned, reversed("GAUU"), "rna", false).map(([from]) => from),
	).toEqual(places);
});

test("a place can be written as it is anywhere", () => {
	expect(placeOf("1,200")).toEqual({ from: 1200, to: 1200 });
	for (const words of [
		"1200-1300",
		"1200:1300",
		"1,200–1,300",
		"1200..1300",
		"1300 - 1200",
		"1,200 to 1,300",
		"1200 … 1300",
	])
		expect(placeOf(words), words).toEqual({ from: 1200, to: 1300 });
	for (const words of [
		"RNA-012:35-52",
		"RNA-012: 35-52",
		"RNA-012 35-52",
		"RNA-012:35..52",
	])
		expect(placeOf(words), words).toEqual({
			name: "RNA-012",
			from: 35,
			to: 52,
		});
	expect(placeOf("chr2:1,000,000")).toEqual({
		name: "chr2",
		from: 1e6,
		to: 1e6,
	});
	for (const words of ["RNA-012", "0", "GGAU", "", "35-", "RNA-012:"])
		expect(placeOf(words), words).toBeUndefined();
});

test("what other programs read: a line with the name, and lines of 60 letters", () => {
	expect(fastaOf("a about it", "G".repeat(125))).toBe(
		[">a about it", "G".repeat(60), "G".repeat(60), "GGGGG"].join("\n"),
	);
	expect(fastaOf("empty", "")).toBe(">empty");
	expect(fastaOf("a", "GGAAACC", "((...))")).toBe(">a\nGGAAACC\n((...))");
});

test("no line of it begins with a bracket that is read as the beginning of a record", () => {
	const brackets = `${"<".repeat(50)}....${">".repeat(50)}`;
	const lines = fastaOf("SS_cons", brackets)?.split("\n") ?? [];
	expect(lines.filter((line) => line.startsWith(">"))).toEqual([">SS_cons"]);
	expect(lines.slice(1).join("")).toBe(brackets);
	// A part of one can begin so, and so can the brackets under letters: that is no FASTA any more.
	expect(fastaOf("SS_cons/21-35", ">>>>")).toBeUndefined();
	expect(fastaOf("a/8-10", "GGA", ">>.")).toBeUndefined();
});

test("two numbers are a place in the record that is called like the first of them", () => {
	expect(ofNumbered(" 17:2,000 ")).toEqual({
		name: "17",
		from: 2000,
		to: 2000,
	});
	expect(ofNumbered("17/20")).toMatchObject({ name: "17", isOwn: true });
	for (const words of ["17-20", "17", "17:0", "chr17:20", "17:20-30"])
		expect(ofNumbered(words), words).toBeUndefined();
});

test("the letters of a record that is aligned stand where its gaps leave them", () => {
	for (const words of ["a/3-5", "a/ 3-5", "a / 3-5"])
		expect(placeOf(words)).toEqual({ name: "a", from: 3, to: 5, isOwn: true });
	// A name can have one too, and then it is the name's.
	expect(placeOf("a/1-9 3-5")).toEqual({ name: "a/1-9", from: 3, to: 5 });
	expect(placeOf("a:3-5")).toEqual({ name: "a", from: 3, to: 5 });
	expect(columnsOf("-GG.A--UCA-", 3, 5)).toMatchObject({ from: 5, to: 9 });
	// Where it ends before, it says how many there are.
	expect(columnsOf("-GG.A--UCA-", 5, 90)).toMatchObject({
		from: 9,
		to: 10,
		letters: 6,
	});
	expect(columnsOf("-GG.A--UCA-", 7, 9)).toMatchObject({ from: 0, letters: 6 });
	// However it is parted, it comes to the same.
	for (let at = 1; at < 11; at++) {
		const before = columnsOf("-GG.A--UCA-".slice(0, at), 3, 5);
		const all = columnsOf("-GG.A--UCA-".slice(at), 3, 5, before);
		expect(all).toMatchObject({ from: 5, to: 9, letters: 5 });
	}
});

test("letters are counted without the gaps, and G and C among those that are known", () => {
	expect(sumOf("GG-AU.NC", "rna", true)).toEqual({ letters: 6, gc: 3 / 5 });
	expect(sumOf("NN--", "dna", true)).toEqual({ letters: 2, gc: undefined });
	expect(sumOf("GCGC", "protein", true)).toEqual({
		letters: 4,
		gc: undefined,
	});
	// Of records that do not stand under each other the length has them, and so has each place.
	expect(sumOf("GG-AU.NC", "rna", false)).toEqual({ letters: 8, gc: 3 / 5 });
	expect([
		many(1, unitOf("rna", 90)),
		many(1542, unitOf("rna", 90)),
		many(12, unitOf("dna", 16_569)),
		// A primer has one strand.
		many(21, unitOf("dna", 30)),
		many(7, unitOf("protein", 90)),
		many(1, unitOf("other", 90)),
		many(2, unitOf("other", 90)),
	]).toEqual([
		"1 nt",
		"1,542 nt",
		"12 bp",
		"21 nt",
		"7 aa",
		"1 letter",
		"2 letters",
	]);
});

test("what is taken is the same from whichever corner", () => {
	const [a, b] = [
		{ row: 3, column: 9 },
		{ row: 1, column: 20 },
	];
	const box = { top: 1, foot: 3, left: 9, right: 20 };
	const all = { rows: 8, length: 100 };
	expect(boxOf({ from: a, to: b }, all)).toEqual(box);
	expect(boxOf({ from: b, to: a }, all)).toEqual(box);
	expect(boxOf({ from: a, to: b, isWhole: true }, all)).toEqual({
		...box,
		left: 0,
		right: 99,
	});
});

test("records are taken together and one by one", () => {
	expect(toggled([], [3, 3])).toEqual([[3, 3]]);
	expect(toggled([[3, 3]], [5, 6])).toEqual([
		[3, 3],
		[5, 6],
	]);
	// What meets is one.
	expect(
		toggled(
			[
				[3, 3],
				[5, 6],
			],
			[4, 4],
		),
	).toEqual([[3, 6]]);
	expect(toggled([[3, 6]], [5, 5])).toEqual([
		[3, 4],
		[6, 6],
	]);
	expect(toggled([[3, 6]], [3, 6])).toEqual([]);
	// Some of them were not taken: now all are.
	expect(toggled([[3, 4]], [2, 6])).toEqual([[2, 6]]);
	const taken = {
		from: { row: 2, column: 4 },
		to: { row: 2, column: 9 },
		isThrough: true,
	};
	expect(boxOf(taken, { rows: 64, length: 76 })).toEqual({
		top: 0,
		foot: 63,
		left: 4,
		right: 9,
	});
	expect(sizeOf(runsOf(taken, { rows: 64, length: 76 }))).toBe(64);
});

test("the line round some lines of letters is one, as round marked words", () => {
	const line = (x: number, y: number, width: number) => ({
		x,
		y,
		width,
		height: 20,
	});
	/** The corners, in the order in which they are drawn. */
	const corners = (path: string) => {
		const all: string[][] = [];
		let [x, y] = ["", ""];
		for (const [, sign, a, b] of path.matchAll(
			/([MHVLZ])(-?[\d.]+)?(?: (-?[\d.]+))?/g,
		)) {
			if (sign === "M") all.push([]);
			if (sign === "Z") continue;
			if (sign === "M" || sign === "L") [x, y] = [a, b];
			else if (sign === "H") x = a;
			else y = a;
			all.at(-1)?.push(`${x} ${y}`);
		}
		return all;
	};
	expect(corners(outlineOf([line(10, 0, 50)]))).toEqual([
		["9.25 -0.25", "60.75 -0.25", "60.75 20.25", "9.25 20.25"],
	]);
	const whole = outlineOf([
		line(50, 0, 50),
		line(0, 26, 100),
		line(0, 52, 100),
		line(0, 78, 30),
	]);
	expect(corners(whole)).toEqual([
		[
			"49.25 -0.25",
			"100.75 -0.25",
			"100.75 72.25",
			"30.75 72.25",
			"30.75 98.25",
			"-0.75 98.25",
			"-0.75 25.75",
			"49.25 25.75",
		],
	]);
	// The end of one line and the beginning of the next do not meet.
	expect(corners(outlineOf([line(80, 0, 20), line(0, 26, 30)]))).toHaveLength(
		2,
	);
	expect(outlineOf([])).toBe("");
	expect(arrowOf(line(0, 0, 40), 6)).toContain("L40 10");
	expect(arrowOf(line(0, 0, 40), -6)).toContain("L0 10");
});

// ---- The letters that are here ----
type Asked = Parameters<Sheet["reads"]>[0];
/** What the service would answer in the plainest way, with no more than `most` letters at a time. */
function serves(lengths: readonly number[], most = 1_000_000) {
	const asked: Asked[] = [];
	const state = { fails: false };
	const letterAt = (row: number, column: number) =>
		"ACGU"[(row * 7 + column * 3 + Math.floor(column / 13)) % 4];
	const lettersOf = (row: number, from: number, to: number) =>
		Array.from(
			{ length: Math.max(Math.min(to, lengths[row]) - from, 0) },
			(_, i) => letterAt(row, from + i),
		).join("");
	const reads: Sheet["reads"] = async (ask) => {
		asked.push(ask);
		await Promise.resolve();
		if (state.fails) throw new Error("No.");
		const { from, limit, left, across } = ask;
		const own = across ? Math.max(Math.floor(most / across), 1) : limit;
		return {
			ref: { uri: "" },
			state: "current",
			notes: [],
			letters: "rna",
			aligned: false,
			records: lengths.length,
			total: lengths.length,
			named: null,
			shortest: Math.min(...lengths),
			longest: Math.max(...lengths),
			sum: 0,
			from,
			rows: lengths
				.slice(from, from + Math.min(limit, own))
				.map((length, i) => ({
					nth: from + i + 1,
					name: `r${from + i + 1}`,
					about: "",
					length,
					gc: 0,
					known: 0,
					folded: false,
					sequence: lettersOf(from + i, left, left + across),
					structure: null,
				})),
		};
	};
	return {
		asked,
		state,
		reads,
		lettersOf,
		sheet: new Sheet(lengths.length, Math.max(...lengths), reads),
	};
}
const settled = async (sheet: Sheet) => {
	for (let i = 0; i < 400 && !sheet.isHere() && !sheet.failure; i++)
		await new Promise((go) => setTimeout(go, 1));
};

test("letters are asked for where they are wanted, once, and say what they are", async () => {
	const { sheet, asked, lettersOf } = serves(
		Array.from({ length: 450 }, (_, i) => 12_000 + i),
	);
	const box = { top: 90, foot: 210, left: 4_990, right: 5_020 };
	sheet.wants(box);
	expect(sheet.isHere()).toBe(false);
	expect(sheet.letterAt(95, 4_995)).toBeUndefined();
	await settled(sheet);
	expect(asked.map(({ from, left }) => `${from} ${left}`).sort()).toEqual([
		"0 0",
		"0 5000",
		"100 0",
		"100 5000",
		"200 0",
		"200 5000",
	]);
	for (const row of [90, 199, 200, 210])
		expect(sheet.lettersOf(row, 4_990, 5_020)).toBe(
			lettersOf(row, 4_990, 5_021),
		);
	expect(sheet.letterAt(210, 5_001)).toBe(lettersOf(210, 5_001, 5_002));
	sheet.wants(box);
	sheet.wants({ ...box, top: 100 });
	await settled(sheet);
	expect(asked).toHaveLength(6);
	// Beyond the end there is no letter, and what has not come is a blank.
	expect(sheet.lettersOf(95, 9_998, 10_001)).toBe(
		`${lettersOf(95, 9_998, 10_000)}  `,
	);
	expect(sheet.known(95)?.length).toBe(12_095);
});

test("an answer with fewer records than were asked for is followed by another", async () => {
	const { sheet, asked, lettersOf } = serves(
		Array.from({ length: 30 }, () => 9_000),
		7 * ACROSS,
	);
	sheet.wants({ top: 0, foot: 29, left: 0, right: 10 });
	await settled(sheet);
	expect(asked.map(({ from, limit }) => [from, limit])).toEqual([
		[0, 30],
		[7, 23],
		[14, 16],
		[21, 9],
		[28, 2],
	]);
	for (const row of [0, 6, 7, 28, 29])
		expect(sheet.lettersOf(row, 0, 10)).toBe(lettersOf(row, 0, 11));
});

test("what did not come is asked for again only when somebody wants it", async () => {
	const { sheet, asked, state, lettersOf } = serves([500, 500]);
	state.fails = true;
	const box = { top: 0, foot: 1, left: 0, right: 99 };
	sheet.wants(box);
	await settled(sheet);
	expect(sheet.failure).toBe("No.");
	sheet.wants(box);
	await settled(sheet);
	expect(asked).toHaveLength(1);
	state.fails = false;
	sheet.again();
	await settled(sheet);
	expect(sheet.failure).toBeUndefined();
	expect(sheet.lettersOf(1, 0, 9)).toBe(lettersOf(1, 0, 10));
});

test("who goes through many of them does not keep them all", async () => {
	const { sheet } = serves([3_000_000]);
	for (let i = 0; i < 300; i++) {
		sheet.wants({ top: 0, foot: 0, left: i * ACROSS, right: i * ACROSS + 9 });
		await settled(sheet);
	}
	const here = Array.from(
		{ length: 300 },
		(_, i) => sheet.letterAt(0, i * ACROSS) !== undefined,
	);
	expect(here.at(-1)).toBe(true);
	expect(here[0]).toBe(false);
	expect(here.filter(Boolean).length).toBeLessThanOrEqual(121);
});

test("to copy them all letters of some records are gone through, however long they are", async () => {
	const lengths = [2_500_000, 10, 1_000_000];
	const { sheet, lettersOf } = serves(lengths);
	const all: string[] = [];
	await sheet.each(
		{ top: 0, foot: 2, left: 0, right: 2_499_999 },
		({ sequence }) => all.push(sequence),
	);
	expect(all.map((letters) => letters.length)).toEqual(lengths);
	expect(all[0].slice(999_990, 1_000_010)).toBe(
		lettersOf(0, 999_990, 1_000_010),
	);
	expect(all[0].slice(-5)).toBe(lettersOf(0, 2_499_995, 2_500_000));
	const some: string[] = [];
	const many = serves(Array.from({ length: 2_400 }, () => 900));
	await many.sheet.each(
		{ top: 5, foot: 2_399, left: 10, right: 19 },
		({ sequence }) => some.push(sequence),
	);
	expect(some).toHaveLength(2_395);
	expect(some[1_000]).toBe(many.lettersOf(1_005, 10, 20));
	expect(ROWS).toBe(100);
});
