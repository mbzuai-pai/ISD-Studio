// Documents for the development page and the tests: what scientists and agents write of their results.
export const made = (name: string, text: string) => {
	const lines = text.split("\n");
	return { name, count: lines.length, line: (at: number) => lines[at] };
};

const REPORT = `---
title: SHAPE and the prediction
date: 2026-07-04
params:
  probe: 7
---

# SHAPE and the prediction

The probe was trained on **11,208 records** and tried on 1,402 that it had not seen. The mean Spearman correlation is 0.71, and it is lower in long loops: where more than twelve bases stand unpaired beside each other the model expects them all to react, and about a third of them do not.

[Results](#results) · [What to look at](#what-to-look-at) · [How it was done](#how-it-was-done)

## Results

| Group | Records | Spearman | 95 % interval |
| :--- | ---: | ---: | --- |
| tRNA | 212 | 0.81 | 0.78–0.84 |
| riboswitch | 96 | 0.64 | 0.55–0.71 |
| ribosomal RNA | 31 | 0.69 | 0.52–0.80 |
| *all* | **1,402** | **0.71** | 0.70–0.72 |

![SHAPE against the prediction, by group](figures/by-group.png)

> Values above 1 were set to 1 before the correlation was computed. Without that the riboswitches come to 0.58.

### In long loops

Loops of more than twelve bases make up 4 % of all positions and 19 % of the error. Three things are seen in them:

1. The bases beside the stem are protected, and the model does not say so.
   - at the 3' side in 71 of 88 loops
   - at the 5' side in 40
2. Where a ligand is bound the whole loop is protected.
3. Values of two replicates differ by up to 0.4.

## What to look at

- [x] RNA-077: the 3' end has no values
- [ ] RNA-012, positions 35–52: a loop that the model calls open and that is protected
- [ ] RNA-4711: \`reactivity\` is negative at 12 positions

## How it was done

The folds were made by family, so that no family is in two of them. The command was

\`\`\`bash
python scripts/align.py --measured data/shape.tsv --predicted results/prediction.tsv --window 5 --out results/aligned.csv --seed 7 --log logs/align.log
\`\`\`

and the smoothing is a mean over the window of what was measured in it:

\`\`\`python
def smooth(values: np.ndarray, window: int = WINDOW) -> np.ndarray:
    kernel = np.ones(window)
    known = ~np.isnan(values)
    total = np.convolve(np.where(known, values, 0.0), kernel, mode="same")
    return total / np.maximum(np.convolve(known, kernel, mode="same"), 1)
\`\`\`

Free energies are in kcal/mol at 37 °C, concentrations in µM. The data are in [data/shape.tsv](data/shape.tsv), and the families are those of [Rfam 14.10](https://rfam.org).

---

Written on 4 July 2026. Spearman's coefficient was computed with SciPy 1.17.`;

const LONG = [
	"# Notes of a year",
	...Array.from(
		{ length: 120 },
		(_, i) => `
## Week ${i + 1}

RNA-${String(i + 1).padStart(3, "0")} was measured again, and the mean reactivity came to 0.${String((i * 37) % 97).padStart(2, "0")}. The buffer was the one of week ${Math.max(i, 1)}, with 10 mM MgCl₂.

- plate ${(i % 8) + 1}, lanes 1 to ${(i % 12) + 1}
- ${i % 5 === 0 ? "**repeated**, since the ladder was missing" : "as planned"}`,
	),
].join("\n");

/** Pictures as agents name them: large ones, a tall one, one of lines, a few pixels in a sentence, and some that are not there. */
const PICTURES = `# What the probe learned

Each point is one RNA. The two groups come apart after the third layer.

![log2 fold change against p, by gene](figures/volcano.png)

The same without a ground of its own, as \`savefig(transparent=True)\` saves it:

![](figures/clear.png)

A few pixels ![the legend](figures/small.png) in a sentence, and how many transcripts are found:

![Transcripts found against reads](<figures/found by reads.svg?raw=true> "Transcripts")

| Layer | Loss |
| --- | --- |
| 3 | ![loss in layer 3](figures/small.png) |
| 4 | ![loss in layer 4](figures/loss-4.png) |

## All of them

![Every RNA by every layer](./figures/all%20of%20them.png)

![build](https://ci.example.org/badge.svg)

${Array.from({ length: 12 }, (_, i) => `${i + 1}. In layer ${i + 1} the probe reads ${["the stems", "the loops", "the ends"][i % 3]}, and what it says of them is ${i < 5 ? "near to chance" : "as good as what was measured"}.`).join("\n")}

![log2 fold change against p, once more](figures/volcano.png)

The end.
`;

/** What files have and an agent's words seldom do: formulas, notes, HTML, addresses that stand further down, and other underlines. */
const WRITTEN = String.raw`<!-- Drawn by notebook 4. Do not edit by hand. -->

How the sites were called
=========================

<p align="center"><img src="figures/by-group.png" alt="Reactivity by group" width="480"></p>

The reactivity of position $i$ is $r_i = \frac{m_i - b_i}{1 - b_i}$, where *m* and *b* are the rates with and without the probe.[^rates] A run costs $5 to $10, and $HOME/data holds 2 &times; 10<sup>6</sup> reads at 10 mM Mg<sup>2+</sup>.

$$
\mathrm{FDR}_{(i)} = \min_{j \ge i} \left( \frac{m \, p_{(j)}}{j} \right), \qquad i = 1, \dots, m, \qquad m = 412 \text{ records of } \texttt{riboswitch-set.csv}
$$

Sites end before any of [^ACGU], and the threshold is the one of [the paper][patro], as \[1\] has it.

> [!WARNING]
> Two replicates are all there are. Nothing here is corrected for that.

| Step | What goes in | What comes out of it | Checked with |
| --- | --- | --- | --- |
| Counting | The reads of both samples, aligned to the 412 records of the set | One row for each position, with the reads that stop there | Two counts by hand |
| Calling | The counts, and the sites that are known from the literature | One site for each record, with its rate and the rate without the probe | The sites of 1Y26 |

What is left out <!-- by hand -->
---------------------------------

<details>
<summary>The 14 records</summary>

- RNA-012, RNA-077 and <b>RNA-391</b>
- those with fewer than 1,000 reads

</details>

See [How the sites were called](#how-the-sites-were-called), [What is left out](#what-is-left-out) and [Methods](#sec-methods).

- שלום עולם, ואז RNA-012
- One that begins in English

<h2 align="center">How it was done {#no}</h2>

![Loss by round](figures/small.png){#fig-loss width="48"}

## The methods {#sec-methods .unnumbered}

[//]: # (The next table is for the supplement.)

[^rates]: Both are counted per position, as in Patro *et al.*[^2]

    Positions with fewer than 100 reads have no rate.
[^2]: Nature Methods, 2017.

[patro]: https://doi.org/10.1038/nmeth.4197 "Salmon"
`;

export const DOCUMENTS = {
	written: made("methods.md", WRITTEN),
	report: made("report.md", REPORT),
	long: made("notes.md", LONG),
	/** Longer than is drawn. */
	huge: made("history.md", Array.from({ length: 30 }, () => LONG).join("\n\n")),
	pictures: made("figures.md", PICTURES),
	short: made("README.md", "Two words."),
	empty: { name: "empty.md", count: 0, line: () => "" },
};
export type DocumentName = keyof typeof DOCUMENTS;
