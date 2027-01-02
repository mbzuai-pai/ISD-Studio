// Files as scripts and programs write them, made here, and a stand-in that gives their lines as Studio's service does.
import { hitsIn, type ReadText, type TextLine } from "../text";

type Made = { name: string; count: number; line: (at: number) => string };

/** A number between 0 and 1 that is always the same for this place. */
const chance = (at: number, seed = 1) => {
	const value = Math.sin(at * 127.1 + seed * 311.7) * 43758.5453;
	return value - Math.floor(value);
};
const made = (name: string, lines: readonly string[]): Made => ({
	name,
	count: lines.length,
	line: (at) => lines[at],
});
const clock = (at: number) =>
	new Date(Date.UTC(2026, 6, 4, 9, 30, at * 7))
		.toISOString()
		.replace("T", " ")
		.slice(0, 19);
const sequence = (length: number, seed: number) =>
	Array.from(
		{ length },
		(_, i) => "ACGU"[Math.floor(chance(i, seed) * 4)],
	).join("");

/** What a training writes: one step a line, now and then a warning, and a result at the end of each epoch. */
const trains = (at: number) => {
	const [epoch, step] = [Math.floor(at / 50) + 1, at % 50];
	if (at === 0)
		return `${clock(0)} INFO  Training on 11,208 records, 1,402 held out`;
	if (step === 49)
		return `${clock(at)} INFO  Epoch ${epoch}: validation loss ${(0.9 / Math.sqrt(epoch) + chance(at) / 50).toFixed(4)}, Spearman ${Math.min(0.89, 0.4 + epoch / 90).toFixed(3)}`;
	if (chance(at, 3) < 0.01)
		return `${clock(at)} WARN  Record RNA-${Math.floor(chance(at, 4) * 9000)} has no value at ${Math.floor(chance(at, 5) * 40)} of its positions; they are left out of the loss, and of the mean that is written at the end of the epoch`;
	return `${clock(at)} INFO  epoch ${epoch} step ${step * 10}/500 loss ${(1.2 / Math.sqrt(1 + at / 20) + chance(at) / 20).toFixed(4)} lr 3.0e-04`;
};
const FAILS = `Traceback (most recent call last):
  File "train.py", line 212, in <module>
    main()
  File "train.py", line 187, in main
    loss = criterion(model(batch.sequence), batch.shape)
  File "/opt/conda/lib/python3.11/site-packages/torch/nn/modules/module.py", line 1511, in _wrapped_call_impl
    return self._call_impl(*args, **kwargs)
torch.cuda.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.25 GiB (GPU 0; 23.65 GiB total capacity; 20.11 GiB already allocated; 1.02 GiB free; 21.44 GiB reserved in total by PyTorch)`.split(
	"\n",
);

const SCRIPT =
	`"""Align the SHAPE profile of each record with the prediction and write one table."""
import csv
import math
from pathlib import Path

import numpy as np

WINDOW = 5
MISSING = {"", "NA", "nan"}


def read_profile(path: Path) -> dict[str, list[float]]:
    """One list of values for each record, with NaN where nothing was measured."""
    profiles: dict[str, list[float]] = {}
    with path.open(newline="") as file:
        for row in csv.DictReader(file, delimiter="\\t"):
            value = math.nan if row["shape"] in MISSING else float(row["shape"])
            profiles.setdefault(row["rna_id"], []).append(value)
    return profiles


def smooth(values: np.ndarray, window: int = WINDOW) -> np.ndarray:
\t# A mean over the window, of what was measured in it.
\tkernel = np.ones(window)
\tknown = ~np.isnan(values)
\ttotal = np.convolve(np.where(known, values, 0.0), kernel, mode="same")
\treturn total / np.maximum(np.convolve(known, kernel, mode="same"), 1)


def main() -> None:
    measured = read_profile(Path("data/shape.tsv"))
    predicted = read_profile(Path("results/prediction.tsv"))
    with Path("results/aligned.csv").open("w", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(["rna_id", "position", "shape", "prediction", "difference", "smoothed", "is_paired", "element"])
        for name, values in measured.items():
            if name not in predicted or len(predicted[name]) != len(values):
                print(f"{name}: {len(values)} positions measured, {len(predicted.get(name, []))} predicted: left out")
                continue
            smoothed = smooth(np.array(values))
            for position, (shape, guess) in enumerate(zip(values, predicted[name], strict=True), start=1):
                writer.writerow([name, position, shape, guess, shape - guess, smoothed[position - 1]])


if __name__ == "__main__":
    main()`.split("\n");

const REPORT = `# SHAPE and the prediction

The probe was trained on **11,208 records** and tried on 1,402 that it had not seen. The mean Spearman correlation is 0.71, and it is lower in long loops: where more than twelve bases stand unpaired beside each other the model expects them all to react, and about a third of them do not.

## What to look at

- RNA-012, positions 35–52: a loop that the model calls open and that is protected
- RNA-077: the 3' end has no values

| Group | Records | Spearman |
| --- | --- | --- |
| tRNA | 212 | 0.81 |
| riboswitch | 96 | 0.64 |`.split("\n");

/** Each line has something of its own: letters of other widths, letters that are not seen, tabs, and nothing at all. */
export const LETTERS_MADE = [
	"Plain: ACGU acgu 0123456789",
	"Greek and signs: ΔG = −3.2 kcal/mol, 5 µM Mg²⁺, α ≥ β → γ",
	"wide: 样本 01 在 37 °C 下测量, 结果见表 2",
	"pictures: ✅ done ⚠️ 3 warnings 👩🏽‍🔬 by hand",
	"a\ttab\tand\tcolumns",
	"1\t22\t333",
	"",
	"   ",
	'if user != "admin\u202e \u2066# only for admins\u2069 \u2066":',
	"no\u200bspace, soft\u00adhyphen, a\u00a0space of no break",
	"bell \u0007 and form feed \f here",
	"e\u0301 is one letter, and so is é",
	"combined: क्षि and 한국어",
	"עברית from the right",
	`${"long ".repeat(60)}end`,
];

export const TEXTS = {
	log: {
		name: "train.log",
		count: 4207,
		line: (at: number) => (at < 4199 ? trains(at) : (FAILS[at - 4199] ?? "")),
	},
	script: made("align.py", SCRIPT),
	report: made("report.md", REPORT),
	huge: { name: "mapping.log", count: 2_400_000, line: trains },
	/** As programs write data: all of it in a line or two. */
	long: {
		name: "results.json",
		count: 6,
		line: (at: number) =>
			[
				"{",
				`  "records": [${Array.from({ length: 900 }, (_, i) => `{"id": "RNA-${String(i + 1).padStart(3, "0")}", "mean": ${chance(i).toFixed(3)}}`).join(", ")}],`,
				`  "sequence": "${sequence(30_000, 7)}",`,
				'  "model": "probe-7",',
				`  "everything": "${"0123456789".repeat(25_000)} probe-7"`,
				"}",
			][at],
	},
	letters: made("letters.txt", LETTERS_MADE),
	code: made("letters.py", LETTERS_MADE),
	short: made("notes.txt", ["One line."]),
	empty: made("empty.log", []),
} satisfies { [name: string]: Made };
export type TextName = keyof typeof TEXTS;

/** So much of a line is given, unless all of it is asked for. */
const LONGEST = 2000;
const FOUND = 10_000;
const plain = (text: string) => text.toLowerCase().replaceAll("µ", "μ");

/** In pieces of a hundredth of the file. */
const stretchesOf = (all: readonly number[], total: number) => {
	const piece = Math.ceil(total / 100);
	const stretches: [number, number][] = [];
	for (const at of all) {
		const from = at - (at % piece);
		const before = stretches[stretches.length - 1];
		if (before && from < before[1]) continue;
		if (before?.[1] === from) before[1] = Math.min(from + piece, total);
		else stretches.push([from, Math.min(from + piece, total)]);
	}
	return stretches;
};

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

export const readsOf = (
	{ name, count, line }: Made,
	how: {
		wait: number;
		state: string;
		notes: () => readonly string[];
		readAs: () => string;
		/** Another number is another file, and not a longer one. */
		version: () => number;
		/** So many lines were written since. */
		added: () => number;
		/** No line is given longer than this, whatever is asked. */
		most?: () => number | undefined;
		/** It is written without a pause, and has always grown by the end of an answer. */
		isBusy?: () => boolean | undefined;
	},
): ReadText => {
	const textOf = (at: number) => (at < count ? line(at) : trains(at));
	const given = (at: number, isWhole?: boolean): TextLine => {
		const text = textOf(at);
		const most = isWhole ? (how.most?.() ?? text.length) : LONGEST;
		return text.length <= most
			? { text }
			: { text: text.slice(0, most), cut: true };
	};
	const nameOf = (added: number) => `${name}?v=${how.version()}-${added}`;
	/** The lines that have what was looked for last. */
	let last: { of: string; all: number[]; times: number[] } | undefined;
	const having = (find: string, total: number) => {
		const of = `${how.version()} ${total} ${find}`;
		if (last?.of === of) return last;
		const word = plain(find);
		const all: number[] = [];
		const times: number[] = [];
		for (let at = 0; at < total; at++) {
			const text = textOf(at);
			if (!plain(text).includes(word)) continue;
			all.push(at);
			times.push(hitsIn(text, find).length);
		}
		last = { of, all, times };
		return last;
	};
	return async ({ version, from, limit, find, whole, near = 0, only }) => {
		await new Promise((done) => setTimeout(done, how.wait));
		const now = how.added();
		const [, added] = /-(\d+)$/.exec(version ?? "") ?? [];
		const isOurs = version === undefined || version === nameOf(Number(added));
		const shown = version && isOurs ? Number(added) : now;
		const total = count + shown;
		const { all, times } = find
			? having(find, total)
			: { all: [], times: [] as number[] };
		const many = only ? all.length : total;
		const lines = Array.from(
			{
				length: Math.max(
					Math.min(limit, whole ? 10_000 : 2000, many - from),
					0,
				),
			},
			(_, i) =>
				only
					? { ...given(all[from + i], whole), at: all[from + i] }
					: given(from + i, whole),
		);
		// About as many before that line as from it on.
		const sum = (of: readonly number[]) => of.reduce((sum, n) => sum + n, 0);
		const before = Math.max(
			Math.min(
				all.filter((at) => at < near).length - FOUND / 2,
				all.length - FOUND,
			),
			0,
		);
		return {
			ref: { uri: nameOf(shown) },
			state: how.state,
			notes: how.notes(),
			read_as: how.readAs(),
			...((shown < now || how.isBusy?.()) && { more: true }),
			lines_in_file: total,
			longest: Math.max(
				0,
				...Array.from({ length: Math.min(count, 5000) }, (_, at) =>
					Math.min(given(at).text.length, LONGEST),
				),
			),
			from,
			lines,
			size:
				total > 5000
					? total * (given(0).text.length + 12)
					: Array.from({ length: total }, (_, at) => at).reduce(
							(sum, at) => sum + bytesOf(textOf(at)),
							0,
						),
			found: find ? all.slice(before, before + FOUND) : null,
			found_before: find ? before : null,
			found_total: find ? all.length : null,
			found_along: all.length > FOUND ? stretchesOf(all, total) : null,
			found_times:
				find && times.some((n) => n !== 1)
					? times.slice(before, before + FOUND)
					: null,
			times_before: find ? sum(times.slice(0, before)) : null,
			times_total: find ? sum(times) : null,
		};
	};
};
