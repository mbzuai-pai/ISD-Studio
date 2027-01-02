// What a stand-in agent says at length, in the Markdown that agents write: every kind of it once, and a line of code and a table
// that are wider than the panel.
import { PROJECT } from "./names";

export const REPORT = `## Stem 3 in the 412 records

**377 of 412 records** have Stem 3. The other 35 lie together at the left of the map, and all but four of them are *preQ1* riboswitches, which end before it.

### By family

| Family | Records | With Stem 3 | Closing pair | Median length |
| --- | ---: | ---: | :---: | ---: |
| SAM | 128 | 128 | \`G–C\` | 104 nt |
| Purine | 102 | 102 | \`G–C\` | 78 nt |
| TPP | 87 | 85 | \`G–C\` | 97 nt |
| preQ1 | 48 | 17 | \`A–U\` | 41 nt |
| Others | 47 | 45 | varies | 88 nt |

### What I did

1. Read \`data/riboswitch-set.csv\`. I dropped no record.
2. Aligned each family by itself, because one alignment of all of them puts gaps into the stem:
   - columns with more than 50 % gaps count as unpaired;
   - a \`G–U\` pair counts as a pair.
3. Drew the map with [umap.py](umap.py), coloured by whether Stem 3 is there.

\`\`\`python
def has_stem(record, start=20, end=31, pairs=4):
    """Stem 3 is there when four of its pairs can form."""
    pairs_that_form = [pair for pair in record.pairs if start <= pair.left <= end and pair.kind in CANONICAL | WOBBLE]
    return len(pairs_that_form) >= pairs
\`\`\`

> Two records say nothing about their family: \`RNA-214\` and \`RNA-391\`. I left them grey on the map.

Still to do:

- [x] The map, as Figure-2
- [ ] The same count with the structures of [Rfam](https://rfam.org/family/RF00167), which draws the stem one pair shorter

Shall I go on with the second one?`;

/** Links to pages, to a file, to a person and to a picture. The words of two of them name another place. */
export const LINKS = `The family is in [Rfam](https://rfam.org/family/RF00167), and the structure is [1Y26 at rcsb.org](https://www.rcsb.org/structure/1Y26).

- [www.rcsb.org/structure/1Y26](https://rcsb.example.net/structure/1Y26)
- [help@rfam.org](mailto:someone@example.net)
- [data/riboswitch-set.csv](data/riboswitch-set.csv)

![The map of all records](https://example.net/map.png)`;

/** A list whose items stand apart, as nobody knows of it before the second one begins. The first is long: that takes seconds. */
export const STEPS = `1. The alignment of the family is in [Rfam](https://rfam.org/family/RF00167), and the 412 records are compared with that and with nothing else. Where a record has bases that the consensus does not have, they are left out of the comparison and counted, and where it lacks some that the consensus has, they stand as gaps. A record that begins later or ends earlier than the family is compared over the part that it has, and the table says how much of the family that is. Records that are the same base for base are compared once and counted as often as they are there. The two that hold letters other than A, C, G and U are compared with those letters taken for gaps, and both are named in the report. Nothing in the file itself is changed by any of this: the aligned records are written beside it, in the order in which they stand there, so that each can be found again by its name and by its place.

2. The pairs of Stem 3 are read from its consensus, and a record has the stem where two of three pairs can form.

3. The map is drawn again with the 35 others marked. Nothing else of it changes, and the report says which they are.`;

/** Things of the project, named as an agent names them: rightly, in words of its own, wrongly, and such as Studio cannot tell yet. */
export const CITES = `The stem that [Figure-2](${PROJECT}/artifact/2) marks is at [RNA-012:35-52](${PROJECT}/dataset/1/record/RNA-012/region/35-52), and [the same hairpin](${PROJECT}/dataset/1/record/RNA-014/region/30-37) stands in 47 records of [riboswitch-set](${PROJECT}/dataset/1).

- [Figure 1](${PROJECT}/artifact/1?v=before) was drawn before the two duplicates were taken out.
- [tRNA-controls/RNA-001](${PROJECT}/dataset/2/record/RNA-001) has no such stem, and neither has [RNA-002](${PROJECT}/dataset/1/record/RNA-003).
- [Figure-9](${PROJECT}/artifact/9) shows the energies.

| Record | Pairs |
| --- | ---: |
| [RNA-012](${PROJECT}/dataset/1/record/RNA-012) | 7 |
| [NZ_CP009273.1](${PROJECT}/dataset/2/record/NZ_CP009273.1_Escherichia_coli_BW25113_chromosome_complete_genome_4631469-4640942) | 5 |

The table is in [data/stems.csv](${PROJECT}/file/data/stems.csv), and the family is in [Rfam](https://rfam.org/family/RF00167).`;

/** What scientists write beside their words: formulas, letters raised and lowered, a note, a warning, a comment and Hebrew. */
export const SIGNS = String.raw`## How the sites were called

The model is $y = \beta_0 + \beta_1 x_i$, at $5 to $10 a run, in H<sub>2</sub>O with 10<sup>-3</sup> &mu;M of each.[^1]

$$
\mathrm{FDR}_{(i)} = \min_{j \ge i} \left( \frac{m \, p_{(j)}}{j} \right), \qquad i = 1, \dots, m, \qquad m = 412 \text{ records of } \texttt{riboswitch-set.csv}
$$

> [!WARNING]
> Two replicates are all there are.

<!-- The table is not for the paper. -->

- שלום עולם, ואז English
- One that begins in English

[^1]: Patro *et al.*, 2017.
`;
