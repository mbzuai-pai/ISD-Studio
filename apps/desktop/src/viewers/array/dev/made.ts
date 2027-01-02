// Files of arrays as scripts and models write them, made here, and a stand-in that gives their values as Studio's service does.
import type {
	ArrayCells,
	ArrayEntry,
	ArrayFile,
	ArraySummary,
	ReadArray,
} from "../array";

/** A number between 0 and 1 that is always the same for this place. */
const chance = (n: number) => {
	const at = Math.sin(n * 127.1 + 311.7) * 43758.5453;
	return at - Math.floor(at);
};
/** And one around 0, as a model has them. */
const normal = (n: number) =>
	(chance(n) + chance(n + 0.1) + chance(n + 0.2) + chance(n + 0.3) - 2) * 1.73;
const KINDS = ["tRNA", "lncRNA", "snoRNA", "miRNA", "riboswitch"];

type Made = {
	name: string;
	dtype: string;
	shape: number[];
	/** By its place in the whole array, that on each axis, and the version of the file. */
	value: (
		nth: number,
		at: readonly number[],
		version: number,
	) => number | string | boolean;
	/** Why there is no summary of it, where the service has a reason of its own. */
	why?: string;
	/** So many more the next version of the file has of it on its first axis, or fewer. */
	grows?: number;
};
const BYTES: Record<string, number> = {
	float64: 8,
	int64: 8,
	float32: 4,
	float16: 2,
	bfloat16: 2,
	int8: 1,
	uint8: 1,
	bool: 1,
	complex64: 8,
};
/** So many bits of a number each kind keeps. */
const BITS: Record<string, number> = { float32: 24, float16: 11, bfloat16: 8 };
/** What is left of it in so many bits. */
const keptIn = (bits: number, value: number) => {
	if (value === 0) return value;
	const unit = 2 ** (Math.floor(Math.log2(Math.abs(value))) - bits + 1);
	return Math.round(value / unit) * unit;
};
/** As it is written: with no more digits than tell it apart from the others of its kind. */
const short = (exact: number, bits = BITS.float32) => {
	const value = keptIn(bits, exact);
	for (let digits = 1; digits < 10; digits++) {
		const text = Number(value.toPrecision(digits));
		if (keptIn(bits, text) === value) return text;
	}
	return value;
};
const textOf = (value: number | string | boolean, dtype: string) => {
	if (dtype === "bool") return String(Boolean(value));
	if (typeof value !== "number" || !/float/.test(dtype)) return String(value);
	if (!Number.isFinite(value))
		return Number.isNaN(value) ? "nan" : value < 0 ? "-inf" : "inf";
	const n = dtype === "float64" ? value : short(value, BITS[dtype]);
	return Number.isInteger(n) ? `${n}.0` : String(n);
};

const LONG = 64;
/** How near two bases of a stem are, as a model sees them. */
const pairs = (i: number, j: number) => {
	const stems = [
		[4, 58, 7],
		[14, 30, 6],
		[36, 52, 5],
	];
	const isPaired = stems.some(([a, b, n]) =>
		Array.from({ length: n }, (_, k) => k).some(
			(k) => (i === a + k && j === b - k) || (j === a + k && i === b - k),
		),
	);
	return isPaired
		? 0.72 + 0.27 * chance(i * LONG + j)
		: 0.06 * chance(i * LONG + j) ** 3;
};
const reactivity = (n: number) =>
	chance(n + 7) < 0.08 ? Number.NaN : Math.max(0, chance(n) ** 3 * 2.1);

const FILES = {
	embeddings: [
		{
			name: "embeddings",
			dtype: "float32",
			shape: [1402, 512],
			value: (n, [, c]) => normal(n) * (0.4 + chance(c) * 1.6),
		},
		{
			name: "ids",
			dtype: "text",
			shape: [1402],
			value: (n) => `RNA-${String(n + 1).padStart(3, "0")}`,
		},
		{
			name: "labels",
			dtype: "int64",
			shape: [1402],
			value: (n) => Math.floor(chance(n) * 5),
		},
		{
			name: "length",
			dtype: "int32",
			shape: [1402],
			value: (n) => 24 + Math.floor(chance(n + 3) * 400),
		},
		{
			name: "reactivity",
			dtype: "float64",
			shape: [1402, 120],
			value: reactivity,
		},
		{
			name: "attention",
			dtype: "float16",
			shape: [12, 16, LONG, LONG],
			value: (n, [l, h, i, j]) =>
				pairs(i, j) * (chance(l * 16 + h) + 0.1) +
				(i === j ? 0.2 : 0) +
				0.02 * chance(n),
		},
		{
			name: "mask",
			dtype: "bool",
			shape: [1402, 120],
			value: (_, [r, c]) => c < 24 + chance(r) * 96,
		},
		{ name: "threshold", dtype: "float64", shape: [], value: () => 0.1763 },
	],
	pairs: [
		{
			name: "",
			dtype: "float32",
			shape: [LONG, LONG],
			value: (_, [i, j]) => pairs(i, j),
		},
	],
	profile: [{ name: "", dtype: "float64", shape: [1534], value: reactivity }],
	// What is written down while a model is trained.
	training: [
		{
			name: "loss",
			dtype: "float32",
			shape: [20_000],
			value: (n) =>
				0.31 + 4.2 * Math.exp(-n / 900) + 0.05 * (1 + normal(n) / 2),
		},
		{
			name: "learning_rate",
			dtype: "float64",
			shape: [20_000],
			value: (n) =>
				3e-4 *
				Math.min(1, (n + 1) / 1000) *
				(0.5 + 0.5 * Math.cos((Math.PI * n) / 20_000)),
		},
		{
			name: "grad_norm",
			dtype: "float32",
			shape: [20_000],
			value: (n) =>
				n % 7001 === 4200 ? 1e4 : 0.8 + 0.3 * Math.abs(normal(n + 0.5)),
		},
		{
			name: "validation_f1",
			dtype: "float64",
			shape: [40],
			value: (n) =>
				n === 23
					? Number.NaN
					: 0.86 - 0.62 * Math.exp(-n / 7) + 0.01 * normal(n),
		},
		{ name: "step", dtype: "int64", shape: [20_000], value: (n) => n * 10 },
		{
			name: "signal",
			dtype: "float32",
			shape: [3_000_000],
			value: (n) => Math.sin(n / 40_000) + 0.1 * normal(n),
		},
	],
	// More of them than there are pixels, and what somebody looks for is one of them.
	needles: [
		{
			name: "trace",
			dtype: "float32",
			shape: [2_000_000],
			value: (n) =>
				n === 1_234_567
					? 5
					: n === 300_077
						? -4
						: n >= 1_500_000 && n < 1_500_010
							? Number.NaN
							: 0.2 * normal(n),
		},
		{
			name: "contacts",
			dtype: "float32",
			shape: [1500, 1500],
			value: (n, [i, j]) =>
				i === 1100 && j === 200
					? Number.NaN
					: i + j === 1300 && Math.abs(i - 400) < 6
						? 0.95
						: 0.04 * chance(n),
		},
		{
			name: "similar",
			dtype: "float32",
			shape: [1500, 1500],
			value: (n, [i, j]) =>
				i === 700 && j === 310 ? 0.1 : 0.9 + 0.05 * chance(n),
		},
	],
	// Nothing but noise, and a slow change that is less than it; and many names.
	noise: [
		{
			name: "values",
			dtype: "float32",
			shape: [60_000, 64],
			value: (n, [row]) => normal(n) + (row >= 30_000 ? 1 : 0),
		},
		{
			name: "ids",
			dtype: "text",
			shape: [60_000],
			value: (n) => `cell-${n + 1}`,
		},
	],
	// Each of them is a line that is hard to draw.
	lines: [
		{
			name: "two",
			dtype: "float32",
			shape: [2],
			value: (n) => 1 + 2 * n,
		},
		{ name: "nine", dtype: "float32", shape: [9], value: (n) => n * n },
		// One alone among many that are none.
		{
			name: "alone",
			dtype: "float32",
			shape: [300],
			value: (n) =>
				n !== 150 && Math.abs(n - 150) < 60 ? Number.NaN : n === 150 ? 100 : n,
		},
		{
			name: "strand",
			dtype: "int8",
			shape: [20_000],
			value: (n) => n % 2,
		},
		{
			name: "coverage",
			dtype: "float32",
			shape: [50_000],
			value: (n) => (n === 31_234 ? 40 : 10 + chance(n)),
		},
		{
			name: "read_ids",
			dtype: "text",
			shape: [50_000],
			value: (n) => `read-${n}`,
		},
	],
	// One that stands so far out that all others are in the first bar.
	outlier: [
		{
			name: "high",
			dtype: "float32",
			shape: [300, 200],
			value: (n) => (n === 20_077 ? 1000 : normal(n)),
		},
		{
			name: "low",
			dtype: "float32",
			shape: [300, 200],
			value: (n) => (n === 20_077 ? -1000 : normal(n)),
		},
	],
	// Real ones as an instrument or a table has them: near to each other and far from nothing, with gaps, and with none but gaps and nothing.
	real: [
		{
			name: "pressure",
			dtype: "float64",
			shape: [4000],
			value: (n) => 1013.25 + 0.0005 * normal(n),
		},
		{
			name: "position",
			dtype: "float64",
			shape: [3000],
			value: (n) => (n === 7 ? Number.NaN : 48_123_456 + 37 * n),
		},
		{
			name: "same",
			dtype: "float64",
			shape: [20, 30],
			value: () => 12345.678,
		},
		{
			name: "nearly",
			dtype: "float64",
			shape: [20, 30],
			value: (n) => (n === 77 ? Number.NaN : 12345.678),
		},
		// Every other one is missing, and the others are 10 and 20 by turns.
		{
			name: "gaps",
			dtype: "float32",
			shape: [8000],
			value: (n) => (n % 2 ? Number.NaN : n % 4 ? 10 : 20),
		},
		{
			name: "nothing",
			dtype: "float32",
			shape: [40, 50],
			value: (n) => (n % 7 === 0 ? Number.NaN : 0),
		},
		{
			name: "genes",
			dtype: "text",
			shape: [50],
			value: (n) => `gene-${n}`,
		},
		{
			name: "samples",
			dtype: "text",
			shape: [50],
			value: (n) => `sample-${n}`,
		},
		{
			name: "similarity",
			dtype: "float32",
			shape: [50, 50],
			value: (n) => chance(n),
		},
	],
	// The next version has fewer of some of them.
	fewer: [
		{
			name: "first",
			dtype: "float32",
			shape: [4, 30, 30],
			grows: -2,
			value: (_, [layer]) => layer,
		},
		{
			name: "second",
			dtype: "float32",
			shape: [4, 30, 30],
			value: (_, [layer]) => layer,
		},
		{
			name: "steps",
			dtype: "int64",
			shape: [3000],
			grows: -2500,
			value: (n) => n,
		},
	],
	// Which pairs of a long sequence touch: too many of them to be looked at as a whole.
	contacts: [
		{
			name: "",
			dtype: "bool",
			shape: [20_000, 20_000],
			value: (_, [i, j]) => Math.abs(i - j) < 12,
		},
	],
	// A log that is written again while a model is trained.
	log: [
		{
			name: "loss",
			dtype: "float32",
			shape: [3000],
			grows: 500,
			value: (n) => 4 * Math.exp(-n / 900),
		},
		{
			name: "step",
			dtype: "int64",
			shape: [3000],
			grows: 500,
			value: (n) => n * 10,
		},
	],
	ends: [
		// What stands out is the last one of all, or in the last row and the last column, and alone in its cell there.
		{
			name: "spike",
			dtype: "float32",
			shape: [3_000_321],
			value: (n) => (n === 3_000_320 ? 9 : Math.sin(n / 90_000)),
		},
		{
			name: "corner",
			dtype: "float32",
			shape: [1025, 1025],
			value: (_, [row, column]) => (row === 1024 || column === 1024 ? 1 : 0),
		},
		// In each of them one value stands alone, and each time at another place.
		{
			name: "lone",
			dtype: "float32",
			shape: [3, 1500, 1500],
			value: (_, [nth, row, column]) =>
				row === 700 + nth * 100 && column === 900 - nth * 50 ? 1 : 0,
		},
		// So few that the line is drawn by the values themselves, several in each pixel.
		{
			name: "brief",
			dtype: "float32",
			shape: [40_000],
			value: (n) => (n === 12_345 ? 9 : chance(n)),
		},
		// The first ones are all nothing, and what there is begins in the middle.
		{
			name: "upper",
			dtype: "float32",
			shape: [1200, 1200],
			value: (n, [row]) => (row < 600 ? 0 : 50 * chance(n)),
		},
		// Or next to nothing.
		{
			name: "faint",
			dtype: "float32",
			shape: [1200, 1200],
			value: (n, [row]) => (row < 600 ? 1e-4 : 50) * chance(n),
		},
		{
			name: "five",
			dtype: "float32",
			shape: [2, 2, 2, 3, 3],
			value: (n) => n,
		},
		// One alone among three millions that is no number.
		{
			name: "gap",
			dtype: "float32",
			shape: [3_000_321],
			value: (n) => (n === 1_200_000 ? Number.NaN : Math.sin(n / 90_000)),
		},
		// On the left most of them are infinite, in the middle a few, and on the right none.
		{
			name: "endless",
			dtype: "float32",
			shape: [1500, 1500],
			value: (n, [, column]) =>
				column < 500
					? n % 5 < 4
						? Number.POSITIVE_INFINITY
						: 7
					: column < 1000 && n % 7 === 0
						? Number.POSITIVE_INFINITY
						: 1,
		},
		// On the left most of them are no number, in the middle a few, and on the right none.
		{
			name: "thirds",
			dtype: "float32",
			shape: [1500, 1500],
			value: (n, [, column]) =>
				column < 500
					? n % 5 < 4
						? Number.NaN
						: 7
					: column < 1000 && n % 7 === 0
						? Number.NaN
						: 1,
		},
	],
	reads: [
		{
			name: "coverage",
			dtype: "float32",
			shape: [200_000],
			value: (n) => (n === 123_456 ? 40 : 10 + chance(n)),
		},
		// The same everywhere, but for some in the second half that are no number.
		{
			name: "quality",
			dtype: "float32",
			shape: [200_000],
			value: (n) => (n > 100_000 && n % 7 === 0 ? Number.NaN : 30),
		},
		{
			name: "read_ids",
			dtype: "text",
			shape: [200_000],
			value: (n) => `read-${n}`,
		},
	],
	broken: [
		{
			name: "",
			dtype: "float32",
			shape: [400, 32],
			value: (n, [r]) =>
				r > 211
					? Number.NaN
					: r === 17
						? Number.POSITIVE_INFINITY
						: normal(n) * 1e-7,
		},
	],
	model: [
		...Array.from({ length: 24 }, (_, layer): Made[] =>
			[
				"self_attn.q_proj.weight",
				"self_attn.k_proj.weight",
				"self_attn.v_proj.weight",
				"self_attn.o_proj.weight",
				"mlp.up_proj.weight",
				"mlp.down_proj.weight",
				"input_layernorm.weight",
			].map((part, i) => ({
				name: `encoder.layers.${layer}.${part}`,
				dtype: "bfloat16",
				shape: part.startsWith("input")
					? [1280]
					: part.startsWith("mlp")
						? [
								[5120, 1280],
								[1280, 5120],
							][i - 4]
						: [1280, 1280],
				value: (n) => normal((n % LOOKED) + layer * 7 + i) * 0.02,
			})),
		).flat(),
		{
			name: "lm_head.weight",
			dtype: "bfloat16",
			shape: [25, 1280],
			value: (n) => normal(n) * 0.05,
		},
	],
	odd: [
		{
			name: "records",
			dtype: "record",
			shape: [120],
			value: () => "",
			why: "Studio lists records, but does not show their values. Save the field that you want as an array of its own.",
		},
		{ name: "empty", dtype: "float32", shape: [0, 512], value: () => 0 },
		{
			name: "waves",
			dtype: "complex64",
			shape: [64],
			value: (n) =>
				`${short(normal(n))}${normal(n + 9) < 0 ? "" : "+"}${short(normal(n + 9))}j`,
		},
		{
			name: "big",
			dtype: "int64",
			shape: [40, 6],
			value: (n) => String(9007199254740993n + BigInt(n) * 7919n),
		},
		// As far as such a number goes, both ways.
		{
			name: "farthest",
			dtype: "int64",
			shape: [40, 6],
			value: (n) =>
				String(
					n % 2
						? 9223372036854775807n - BigInt(n - 1)
						: -9223372036854775808n + BigInt(n),
				),
		},
		{
			name: "counts",
			dtype: "int32",
			shape: [300, 24],
			value: (n) => Math.floor(10 ** (chance(n) * 4.5)),
		},
		{ name: "zeros", dtype: "float32", shape: [512], value: () => 0 },
		{ name: "padding", dtype: "float32", shape: [64, 40], value: () => 0 },
		{ name: "objects", dtype: "object", shape: [10], value: () => "" },
		{
			name: "transform",
			dtype: "complex128",
			shape: [40, 4],
			value: (n) =>
				`${-chance(n) / 3e4}${n % 2 ? "-" : "+"}${chance(n + 7) / 3e4}j`,
		},
		{
			name: "transcripts",
			dtype: "text",
			shape: [30],
			value: (n) => "ACGU".repeat(n === 3 ? 650 : 20),
		},
		{
			name: "motifs",
			dtype: "text",
			shape: [100, 40],
			value: () => "GGAC".repeat(150),
		},
		{
			name: "sequences",
			dtype: "text",
			shape: [200],
			value: (n) =>
				Array.from(
					{ length: 30 + Math.floor(chance(n) * 90) },
					(_, i) => "ACGU"[Math.floor(chance(n * 200 + i) * 4)],
				).join(""),
		},
		{
			name: "names",
			dtype: "text",
			shape: [20, 3],
			// One is as a script writes it that has read a table in the wrong way.
			value: (n) => (n === 4 ? "ribo\tswitch" : KINDS[n % 5]),
		},
	],
	// Each value says of which version of the file it is.
	versions: [
		...["one", "two"].map((name) => ({
			name,
			dtype: "int64",
			shape: [3000, 4],
			value: (_: number, [r]: readonly number[], version: number) =>
				version * 1_000_000 + r,
		})),
		{
			name: "ids",
			dtype: "text",
			shape: [3000],
			value: (n: number, _: readonly number[], version: number) =>
				`v${version}-${n}`,
		},
	],
	// The names of genes can be numbers.
	genes: [
		{ name: "counts", dtype: "float32", shape: [40, 4], value: (n) => n },
		{
			name: "gene_ids",
			dtype: "text",
			shape: [40],
			value: (n) => String(7157 + 3 * n),
		},
	],
	classes: [
		{
			name: "",
			dtype: "int64",
			shape: [90_000_000],
			value: (n) => n % 12,
		},
	],
	// More than the service looks at as a whole: each number is longer than the first ones.
	offsets: [
		{ name: "", dtype: "int64", shape: [300_000_000], value: (n) => n * 7 },
	],
	heads: [
		{
			name: "",
			dtype: "float32",
			shape: [4, 1200, 1200],
			value: (n, [head]) => head + chance(n),
		},
	],
	long: [
		{
			name: "",
			dtype: "float32",
			shape: [40_000_000, 768],
			value: (n) => normal(n % LOOKED),
		},
	],
} satisfies Record<string, Made[]>;
export type FileName = keyof typeof FILES;
export const isFile = (name: string): name is FileName => name in FILES;
export const ABOUT_MODEL = {
	format: "pt",
	"modelspec.title": "RNA encoder, 24 layers",
	training: '{"steps": 250000, "seed": 7, "data": "rnacentral-24"}',
};

const sizeOf = ({ shape }: Made) => shape.reduce((all, n) => all * n, 1);
/** As the service has it: of more values it makes no summary. */
const MOST_SUMMED = 250_000_000;
/** Why there is none of this one. */
const whyOf = (made: Made) =>
	made.why ??
	(made.dtype === "text"
		? "There is no summary of text."
		: made.dtype.startsWith("complex")
			? "There is no summary of complex numbers."
			: sizeOf(made) > MOST_SUMMED
				? "The array has more than 250,000,000 values, so there is no summary of it. Save a part of it to have one."
				: null);
const entryOf = (made: Made): ArrayEntry => ({
	name: made.name,
	dtype: made.dtype,
	shape: made.shape,
	size: sizeOf(made),
	bytes: sizeOf(made) * (BYTES[made.dtype] ?? 32),
});
/** All values are looked at, or the first ones of an array that is made of the same ones again and again. */
const LOOKED = 4e6;
/** Of a larger one no more values than this are looked at on each side of a cell, its ends among them. */
const AT_MOST = 4;
type Cut = { from: number; to: number; by: number };
/** From all values of each cell, or from some of them where there are too many to be made here. */
function cellsOf(
	value: (row: number, column: number) => number | string | boolean,
	dtype: string,
	isAll: boolean,
	down: Cut,
	along: Cut,
): ArrayCells {
	const cut = ({ from, to, by }: Cut) =>
		Array.from({ length: Math.ceil((to - from) / by) }, (_, i) => {
			const [first, last] = [
				from + i * by,
				Math.min(from + (i + 1) * by, to) - 1,
			];
			const n = last - first + 1;
			if (isAll || n <= AT_MOST) return { first, n, step: 1 };
			return { first, n: AT_MOST, step: (n - 1) / (AT_MOST - 1) };
		});
	const [rows, columns] = [cut(down), cut(along)];
	const cells: ArrayCells = {
		down: down.by,
		along: along.by,
		least: [],
		greatest: [],
		mean: [],
		odd: [],
	};
	for (const row of rows) {
		const [least, greatest]: (string | null)[][] = [[], []];
		const mean: (number | null)[] = [];
		const odd: number[] = [];
		for (const column of columns) {
			let [low, high, none, sum] = [Infinity, -Infinity, 0, 0];
			for (let y = 0; y < row.n; y++)
				for (let x = 0; x < column.n; x++) {
					const one = Number(
						value(
							Math.round(row.first + y * row.step),
							Math.round(column.first + x * column.step),
						),
					);
					if (!Number.isFinite(one)) none++;
					else {
						if (one < low) low = one;
						if (one > high) high = one;
						sum += one;
					}
				}
			least.push(low > high ? null : textOf(low, dtype));
			greatest.push(low > high ? null : textOf(high, dtype));
			mean.push(low > high ? null : sum / (row.n * column.n - none));
			odd.push(none);
		}
		cells.least.push(least);
		cells.greatest.push(greatest);
		cells.mean.push(mean);
		cells.odd.push(odd);
	}
	return cells;
}
function summaryOf(made: Made, version: number): ArraySummary {
	const size = sizeOf(made);
	const raw = Array.from({ length: Math.min(size, LOOKED) }, (_, nth) =>
		made.value(
			nth,
			made.shape.map(
				(_, axis) =>
					Math.floor(
						nth / made.shape.slice(axis + 1).reduce((a, n) => a * n, 1),
					) % made.shape[axis],
			),
			version,
		),
	);
	const all = raw.map(Number);
	/** So many values each of them stands for. */
	const times = size / Math.max(all.length, 1);
	let [least, greatest] = [-1, -1];
	let [n, sum] = [0, 0];
	all.forEach((value, at) => {
		if (!Number.isFinite(value)) return;
		n++;
		sum += value;
		if (least < 0 || value < all[least]) least = at;
		if (greatest < 0 || value > all[greatest]) greatest = at;
	});
	const mean = sum / n;
	const count = (is: (n: number) => boolean) =>
		Math.round(all.filter(is).length * times);
	/** The place of the first such value on each axis. */
	const first = (is: (n: number) => boolean) => placeOf(all.findIndex(is));
	const placeOf = (nth: number) =>
		nth < 0
			? null
			: made.shape.map(
					(length, axis) =>
						Math.floor(
							nth / made.shape.slice(axis + 1).reduce((a, n) => a * n, 1),
						) % length,
				);
	const isInfinite = (n: number) => !Number.isNaN(n) && !Number.isFinite(n);
	const odd = {
		first_nan: first(Number.isNaN),
		first_infinite: first(isInfinite),
		first_least: placeOf(least),
		first_greatest: placeOf(greatest),
		nan: count(Number.isNaN),
		infinite: count(isInfinite),
		zero: count((n) => n === 0),
	};
	if (n === 0)
		return {
			...odd,
			least: null,
			greatest: null,
			mean: null,
			spread: null,
			bins: [],
		};
	const [from, to] = [all[least], all[greatest]];
	const bins = Array<number>(from === to ? 1 : 40).fill(0);
	let far = 0;
	for (const value of all) {
		if (!Number.isFinite(value)) continue;
		far += (value - mean) ** 2;
		bins[
			from === to
				? 0
				: Math.min(39, Math.floor(((value - from) * 40) / (to - from)))
		] += times;
	}
	return {
		...odd,
		least: textOf(raw[least], made.dtype),
		greatest: textOf(raw[greatest], made.dtype),
		mean,
		spread: Math.sqrt(far / n),
		bins: bins.map(Math.round),
	};
}

export function standIn(
	name: FileName,
	{
		wait,
		slow,
		state,
		notes,
		isUnsummed,
		more,
		version,
	}: {
		wait: number;
		slow: number;
		state: string;
		notes: string[];
		/** What is large cannot be summed. */
		isUnsummed: boolean;
		/** So many arrays more there are in the file than it lists. */
		more: number;
		version: () => number;
	},
): { readAll: () => Promise<ArrayFile>; read: ReadArray } {
	const all = () =>
		(FILES[name] as Made[]).map((made) => {
			const [rows, ...rest] = made.shape;
			const more = (made.grows ?? 0) * (version() - 1);
			return more ? { ...made, shape: [rows + more, ...rest] } : made;
		});
	const waits = (ms: number) => new Promise((done) => setTimeout(done, ms));
	const head = () => ({
		lineage: "made",
		rev: 1,
		ref: {
			uri: `isd://studio/project/1/artifact/1?v=${version()}`,
		} as ArrayFile["ref"],
		state: state as ArrayFile["state"],
		format: "npz",
	});
	const known = new Map<string, ArraySummary>();
	return {
		readAll: async () => {
			await waits(wait);
			return {
				...head(),
				notes,
				arrays: all().map(entryOf),
				more,
				metadata: name === "model" ? ABOUT_MODEL : {},
			};
		},
		read: async ({
			name,
			at,
			from,
			limit,
			left,
			across,
			summary,
			down = 1,
			along = 1,
		}) => {
			await waits(wait);
			const made = all().find((one) => one.name === name);
			if (!made) throw new Error("The file has no array of this name.");
			if (made.dtype === "object")
				throw new Error(
					"Studio does not open Python objects. Save the array as numbers.",
				);
			const entry = entryOf(made);
			const why = whyOf(made);
			const key = `${version()} ${name}`;
			if (summary && !why && !known.has(key)) {
				await waits(slow);
				if (isUnsummed)
					throw new Error(
						"Studio needed more than two minutes to unpack the array, so there is no summary of it.",
					);
				known.set(key, summaryOf(made, version()));
			}
			const { shape } = made;
			const [rows, columns] =
				shape.length > 1 ? shape.slice(-2) : [shape[0] ?? 1, 1];
			const before = shape.slice(0, -2);
			const places = before.map((_, i) => at[i] ?? 0);
			const plane =
				places.reduce((n, one, i) => n * before[i] + one, 0) * rows * columns;
			const range = (from: number, n: number, end: number) =>
				Array.from(
					{ length: Math.max(Math.min(n, end - from), 0) },
					(_, i) => from + i,
				);
			const isGiven = made.dtype !== "record";
			const inCells = down * along > 1;
			const cells = inCells
				? cellsOf(
						(row, column) =>
							made.value(
								plane + row * columns + column,
								[...places, row, column],
								version(),
							),
						made.dtype,
						rows * columns <= LOOKED,
						{ from, to: Math.min(from + limit, rows), by: down },
						{ from: left, to: Math.min(left + across, columns), by: along },
					)
				: null;
			const beneath = inCells ? [] : range(from, limit, rows);
			const beside = inCells ? [] : range(left, across, columns);
			// The more texts there are in an answer, the less it has of each, and one that stands alone is whole.
			const given =
				limit === 1 && (across === 1 || columns === 1)
					? 2_000_000
					: Math.max(
							Math.min(
								Math.floor(2_000_000 / (beneath.length * beside.length)),
								2000,
							),
							50,
						);
			let isCut = false;
			const cuts = (text: string) => {
				if (made.dtype !== "text" || text.length <= given) return text;
				isCut = true;
				return text.slice(0, given);
			};
			const values = isGiven
				? beneath.map((row) =>
						beside.map((column) =>
							cuts(
								textOf(
									made.value(
										plane + row * columns + column,
										[...places, row, column],
										version(),
									),
									made.dtype,
								),
							),
						),
					)
				: [];
			return {
				...head(),
				notes,
				array: entry,
				summary: known.get(key) ?? null,
				summarized: why !== null || known.has(key),
				why_no_summary: why,
				at: places,
				rows,
				columns,
				from,
				left,
				values,
				cells,
				texts_cut_at: isCut ? given : null,
			};
		},
	};
}
