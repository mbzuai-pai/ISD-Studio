// Files of sequences that were made up, and a stand-in for the service that reads them.
import {
	type Entry,
	type FindInSequences,
	foundIn,
	type Hit,
	isSameTurned,
	type Kind,
	type ReadSequences,
	reversed,
	type SequencePage,
} from "../sequence";

/** The same numbers each time. */
function chances(seed: number) {
	let n = seed >>> 0;
	return () => {
		n = (n + 0x6d2b79f5) >>> 0;
		let t = Math.imul(n ^ (n >>> 15), 1 | n);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
/** One letter of a long record, by its place alone: so that no such record has to be kept. */
const hashed = (seed: number, at: number) => {
	let t = Math.imul(at ^ Math.imul(seed, 0x9e3779b1), 0x85ebca6b);
	t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
	return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
};

type Made = {
	name: string;
	about?: string;
	length: number;
	sequence: (from: number, to: number) => string;
	structure?: string;
};
const whole = (
	name: string,
	letters: string,
	about?: string,
	structure?: string,
): Made => ({
	name,
	about,
	length: letters.length,
	sequence: (from, to) => letters.slice(from, to),
	structure,
});
const some = (letters: string, n: number, chance: () => number) =>
	Array.from(
		{ length: n },
		() => letters[Math.floor(chance() * letters.length)],
	).join("");

/** A library as it is probed: each RNA between the same two ends, with a hairpin that tells them apart. */
function library(): Made[] {
	const chance = chances(7);
	return Array.from({ length: 1402 }, (_, i) => {
		const middle = some("ACGU", 78 + Math.floor(chance() * 31), chance);
		const stem = some("ACGU", 8, chance);
		const motif = i % 9 === 4 ? "GGAUUACA" : "";
		return whole(
			`RNA-${String(i + 1).padStart(3, "0")}`,
			`GGGAACGACUCGAGUAGAGUCGAAAA${middle.slice(0, 40)}${motif}${middle.slice(40)}${stem}UUCG${reversed(stem)}AAAAGAAACAACAACAACAAC`,
			i % 3 === 0 ? "probed with 2A3" : undefined,
		);
	});
}

const STEMS = [
	[0, 71, 7],
	[9, 24, 4],
	[26, 42, 5],
	[48, 64, 5],
] as const;
/** tRNAs of one shape, each with letters of its own where a base pair is kept. */
function aligned(): Made[] {
	const chance = chances(21);
	const usual =
		"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";
	return Array.from({ length: 64 }, (_, i) => {
		const letters = [...usual];
		for (const [from, to, n] of STEMS)
			for (let k = 0; k < n; k++)
				if (chance() < 0.45) {
					const pair = ["GC", "CG", "AU", "UA", "GU"][Math.floor(chance() * 5)];
					[letters[from + k], letters[to - k]] = pair;
				}
		for (const at of [16, 19, 44, 45, 46])
			if (chance() < 0.5) letters[at] = some("ACGU", 1, chance);
		if (chance() < 0.35) letters[17] = "-";
		if (chance() < 0.3) letters[20] = "-";
		if (chance() < 0.2) letters.splice(73, 3, "-", "-", "-");
		return whole(
			`${["Ala", "Phe", "Gly", "Lys", "Met", "Val"][i % 6]}-${["AGC", "GAA", "GCC", "UUU", "CAU", "AAC"][i % 6]}-${i + 1}`,
			letters.join(""),
			["Escherichia coli", "Saccharomyces cerevisiae", "Homo sapiens"][i % 3],
		);
	});
}

function folded(): Made[] {
	const chance = chances(5);
	return Array.from({ length: 24 }, (_, i) => {
		const parts = Array.from({ length: 2 + Math.floor(chance() * 2) }, () => {
			const stem = some("ACGU", 5 + Math.floor(chance() * 6), chance);
			const loop = some("ACGU", 4 + Math.floor(chance() * 5), chance);
			const free = some("ACGU", 2 + Math.floor(chance() * 6), chance);
			return [
				`${stem}${loop}${reversed(stem)}${free}`,
				`${"(".repeat(stem.length)}${".".repeat(loop.length)}${")".repeat(stem.length)}${".".repeat(free.length)}`,
			];
		});
		return whole(
			`hairpins_${i + 1}`,
			`GGA${parts.map(([letters]) => letters).join("")}`,
			undefined,
			`...${parts.map(([, brackets]) => brackets).join("")}`,
		);
	});
}

/** Three chromosomes of some hundred million letters; what repeats is in small ones, and the ends are not known. */
const genome = (): Made[] =>
	[
		["chr1", 248_956_422],
		["chr2", 242_193_529],
		["chrM", 16_569],
	].map(([name, size], i) => {
		const length = Number(size);
		const letterAt = (at: number) => {
			if (length > 1e6 && (at < 10_000 || at >= length - 10_000)) return "N";
			// Some stretches are rich in G and C.
			const isRich = hashed(i + 40, Math.floor(at / 900)) < 0.25;
			const n = hashed(i, at);
			const letter = isRich
				? "GCGCGCAT"[Math.floor(n * 8)]
				: "ATATATGC"[Math.floor(n * 8)];
			return hashed(i + 80, Math.floor(at / 310)) < 0.45
				? letter.toLowerCase()
				: letter;
		};
		return {
			name: String(name),
			about: "Homo sapiens, made up",
			length,
			sequence: (from: number, to: number) => {
				let all = "";
				for (let at = from; at < Math.min(to, length); at++)
					all += letterAt(at);
				return all;
			},
		};
	});

const proteins = (): Made[] => {
	const chance = chances(12);
	return [
		"Hfq",
		"CsrA",
		"ProQ",
		"RNase E",
		"RNase III",
		"PNPase",
		"RhlB",
		"CspA",
	].map((name) =>
		whole(
			name.replace(" ", "_"),
			`M${some("AAGGLLLVVIIEEDDKKRRSSTTNNQQPPFFYYHWCM", 70 + Math.floor(chance() * 420), chance)}*`,
			`${name}, RNA-binding protein of Escherichia coli`,
		),
	);
};

/** Single strands of DNA, as they are ordered. */
const primers = (): Made[] => {
	const chance = chances(33);
	return Array.from({ length: 24 }, (_, i) =>
		whole(
			`p${String(i + 1).padStart(2, "0")}_${i % 2 ? "rev" : "fwd"}`,
			`${some("ACGT", 9, chance)}${i % 3 ? "" : "TTAG"}${some("ACGT", 9, chance)}`,
			`${i % 2 ? "reverse" : "forward"} primer, 60 °C`,
		),
	);
};

/** An alignment that is wider than what is read at a time: most of its columns are gaps, as where many are aligned. */
const wide = (): Made[] => {
	const chance = chances(17);
	return Array.from({ length: 700 }, (_, i) => {
		const begin = some("ACGU", 62, chance);
		const end = some("ACGU", 760, chance);
		// What belongs together is parted by what only the last one has.
		const between = i === 11 ? some("ACGU", 40, chance) : "-".repeat(40);
		return whole(
			`wide_${i + 1}`,
			`${begin}GGAU${between}UACA${end}${"-".repeat(7_130)}`,
		);
	});
};

/** Very many short ones, whose names are not equally long, in the order of a sequencer. */
const reads = (): Made[] => {
	const chance = chances(41);
	return Array.from({ length: 40_000 }, (_, i) =>
		whole(
			`read_${40_000 - i}`,
			`${some("ACG", 20 + (i % 5), chance)}${i === 6 || i === 39_000 ? "UUUUUUUU" : ""}`,
		),
	);
};

const FILES: Record<
	string,
	{ kind: Kind; isAligned?: boolean; make: () => Made[] }
> = {
	library: { kind: "rna", make: library },
	aligned: { kind: "rna", isAligned: true, make: aligned },
	folded: { kind: "rna", make: folded },
	genome: { kind: "dna", make: genome },
	proteins: { kind: "protein", make: proteins },
	primers: { kind: "dna", make: primers },
	wide: { kind: "rna", isAligned: true, make: wide },
	reads: { kind: "rna", make: reads },
	/** As Rfam has them: the brackets that all of them share are a record of their own. */
	shared: {
		kind: "rna",
		isAligned: true,
		make: () => [
			whole("one/1-16", "GG-GAAACUUCGGU-UUCCC"),
			whole("two/5-20", "GGAG-AACUUCGGUU-UCCC"),
			whole("SS_cons", "<<<<<<<<....>>>>>>>>"),
		],
	},
	/** Whole genomes under each other, longer than what an answer holds: every tenth column is a gap in the first one. */
	genomes: {
		kind: "dna",
		isAligned: true,
		make: () => [
			...[0.1, 0].map((share, i) => ({
				name: `genome_${i + 1}`,
				length: 1_200_000,
				sequence: (from: number, to: number) => {
					let all = "";
					for (let at = from; at < Math.min(to, 1_200_000); at++)
						all +=
							share > 0 && at % 10 === 9
								? "-"
								: "ACGT"[Math.floor(hashed(at, 3) * 4)];
					return all;
				},
			})),
			{
				name: "SS_cons",
				length: 1_200_000,
				// What folds is further away than what is read at first.
				sequence: (from: number, to: number) =>
					`${".".repeat(6000)}<<<<<....>>>>>`
						.padEnd(1_200_000, ".")
						.slice(from, to),
			},
		],
	},
	/** Names that look like places, and some that differ only in how large their letters are. */
	named: {
		kind: "dna",
		make: () => {
			const chance = chances(9);
			return [
				["chr1", 3000],
				["17", 4000],
				["u6", 120],
				["U6", 130],
				["chr1:27915-28215", 301],
				["HLA-A*01:09", 900],
				["none", 0],
			].map(([name, n]) =>
				whole(String(name), some("ACGT", Number(n), chance)),
			);
		},
	},
	/** As a script numbers them. */
	numbered: {
		kind: "rna",
		make: () => {
			const chance = chances(3);
			return Array.from({ length: 1402 }, (_, i) =>
				whole(`seq_${i + 1}`, some("ACGU", 50, chance)),
			);
		},
	},
	one: {
		kind: "rna",
		make: () => [
			whole(
				"16S",
				some("ACGUGCGA", 1542, chances(3)),
				"ribosomal RNA, made up",
			),
		],
	},
	wordy: {
		kind: "rna",
		make: () => [
			whole("short", "GGAUCC", "from a plate"),
			whole("long", "GGAUCCAA", `from ${"another plate, ".repeat(200)}`),
		],
	},
	odd: {
		kind: "rna",
		make: () => [
			whole("", "GGAUCC"),
			whole("same", "GGAUCCNNNNAUGryGAUCC", "the first of two with this name"),
			whole("same", "ggaucccaugg-augcc", "and the second"),
			whole("empty", ""),
			whole(
				"a_name_that_goes_on_and_on_as_some_programs_write_them|ref|NM_000546.6|len=2512",
				"AUGGAGGAGCCGCAGUCAGAUCCUAGC",
			),
			whole("strange", "GGA?CC*AUGU", "with a letter that is none"),
			whole("12", "GGAUCC"),
		],
	},
};
export const isFile = (name: string) => name in FILES;

export function standIn(
	name: string,
	{
		wait,
		state,
		notes,
		version,
		before = () => 0,
	}: {
		wait: number;
		state: SequencePage["state"];
		notes: string[];
		version: () => number;
		/** So many others stand before its records. */
		before?: () => number;
	},
): { read: ReadSequences; find: FindInSequences } {
	const { kind, isAligned = false, make } = FILES[name];
	const own = make();
	let all = own;
	const now = () => {
		const n = before();
		if (all.length !== own.length + n)
			all = [
				...Array.from({ length: n }, (_, i) => whole(`new_${i + 1}`, "GGAUCC")),
				...own,
			];
		return all;
	};
	const uri = () => `isd://studio/sequences?v=${version()}`;
	const waits = () => new Promise((done) => setTimeout(done, wait));
	const entryOf = (
		{ name, about = "", length, sequence, structure }: Made,
		nth: number,
		left: number,
		across: number,
	): Entry => {
		const letters = length < 100_000 ? sequence(0, length) : "";
		const isBases = kind !== "protein";
		return {
			nth,
			name,
			// As the service gives it, and it says so.
			about: about.slice(0, 2000),
			...(about.length > 2000 && { cut: true }),
			length,
			gc: isBases ? (letters.match(/[GC]/gi)?.length ?? 0) : null,
			known: isBases ? (letters.match(/[ACGUT]/gi)?.length ?? 0) : null,
			folded: structure !== undefined,
			sequence: sequence(left, left + across),
			structure: structure?.slice(left, left + across) ?? null,
		};
	};
	return {
		read: async ({ from, limit, left, across, find = "" }) => {
			await waits();
			const all = now();
			const lengths = all.map(({ length }) => length);
			const words = find.toLowerCase().split(/\s+/).filter(Boolean);
			const has = (text: string) =>
				words.every((word) => text.toLowerCase().includes(word));
			const left_ = all
				.map((made, i) => ({ made, nth: i + 1 }))
				.filter(({ made }) => has(`${made.name} ${made.about ?? ""}`));
			const most = across ? Math.max(Math.floor(1_000_000 / across), 1) : limit;
			return {
				ref: { uri: uri() },
				state,
				notes,
				letters: kind,
				aligned: isAligned,
				records: all.length,
				total: left_.length,
				named: find ? left_.filter(({ made }) => has(made.name)).length : null,
				shortest: Math.min(...lengths),
				longest: Math.max(...lengths),
				sum: lengths.reduce((a, b) => a + b, 0),
				from,
				rows: left_
					.slice(from, from + Math.min(limit, most))
					.map(({ made, nth }) => entryOf(made, nth, left, across)),
			};
		},
		find: async ({ what, both, nth, after, until, limit }) => {
			await waits();
			const all = now();
			const end = until?.split(":").map(Number);
			const isBefore = ({ nth, from }: Hit) =>
				!end || nth < end[0] || (nth === end[0] && from < end[1]);
			const begin = (after ?? `${nth ?? 0}:0`).split(":").map(Number);
			const hits: Hit[] = [];
			/** So many letters are looked through for an answer. */
			let room = 3_000_000;
			let next: string | null = null;
			const asked = [
				what,
				...(both && !isSameTurned(what) ? [reversed(what)] : []),
			];
			const last = nth ?? all.length;
			for (let i = Math.max(begin[0] - 1, 0); i < last && !next; i++) {
				const start = i === begin[0] - 1 ? begin[1] : 0;
				for (let at = start; at < all[i].length && !next; at += 100_000) {
					const letters = all[i].sequence(at, at + 100_000 + 200);
					const all_ = asked
						.flatMap((motif, way) =>
							foundIn(letters, motif, kind, isAligned).map(
								([from, to]): Hit => ({
									nth: i + 1,
									from: at + from + 1,
									to: at + to + 1,
									strand: way === 0 ? "+" : "-",
								}),
							),
						)
						.filter(({ from }) => from <= at + 100_000)
						.sort((a, b) => a.from - b.from);
					const here = all_.filter(isBefore);
					hits.push(...here);
					const isOver =
						here.length < all_.length ||
						(end &&
							(i + 1 > end[0] || (i + 1 === end[0] && at + 100_000 >= end[1])));
					if (isOver && hits.length <= limit)
						return {
							ref: { uri: uri() },
							hits,
							counted: hits.length,
							whole: false,
							next: null,
						};
					room -= Math.min(100_000, all[i].length);
					if (hits.length >= limit) {
						const last = hits[limit - 1];
						next = `${last.nth}:${last.from}`;
						hits.length = limit;
					} else if (room <= 0) next = `${i + 1}:${at + 100_000}`;
				}
			}
			return {
				ref: { uri: uri() },
				hits,
				counted: hits.length,
				whole: next === null,
				next,
			};
		},
	};
}
