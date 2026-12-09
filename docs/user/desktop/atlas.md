# Inspect a feature in Atlas

This page repeats the [Interpret tutorial](../tutorials/interpret.md) in the app: measure feature 6608 of the released sparse autoencoder (SAE) `RiboLoop-SAE-10M16X-Final` along yeast tRNA-Phe, beside one attention pattern, the tRNA's known base pairs and the published evidence for the feature. Read the tutorial for what the numbers mean and what they do not show.

The screenshots show the app's demonstration workspace, with an invented dictionary and invented evidence, not real results (see [the desktop app](index.md)).

## Set up the inspection

Open **Atlas** and fill in the **Feature explorer** column, group by group.

1. **Dictionary.** Choose **SAE release** `10M-Alpha · Final`. The line under it names the dictionary, its number of features, how many concept evidence reports are cached and its licence. A release that is not set up is marked "setup required", and the column shows the command to run in a terminal; then choose **Refresh Atlas resources**.
2. **Feature.** Type `6608` (a feature number) or a concept name such as `anticodon` into **Search features**, then choose the feature under **Feature**. **Previous** and **Next** page through the matches. Feature numbers count from 0, as in the release.
3. **Sequence.** Paste yeast tRNA-Phe into **Atlas RNA sequence**, or, if `examples/predict/input.fasta` is the dataset in use, choose record `1EHZ_1` under **Use dataset record**. Paste the cloverleaf annotation from `examples/interpret/input.json` into **Known structure**, as dot-bracket text with one character per nucleotide. Studio only draws these pairs; it does not use them to compute anything.
4. **Comparison.** Under **Compare computational stages**, tick 1, 6 and 12. Set **Attention call (0-based)** to 11 and **Attention head (0-based)** to 0.

5. **Compute.** Choose **Device** **CPU** to reproduce the tutorial's reference: the dictionary runs its backbone at bfloat16, as published, and the tutorial explains how much a different device can change the numbers. Then choose **Inspect feature**.

![The Feature explorer column: the SAE release, feature search and choice, the RNA sequence with its known structure, the stage, attention call and head choices, the device, and the Inspect feature button.](img/atlas-setup.png){ width="384" }

## Read the tracks

The tracks card lines up, one column per nucleotide: the sequence, the feature's **SAE activation**, the attention from the nucleotide under the cursor, the base pairs of the known structure and one track per chosen stage. The scale under the tracks gives each track's range; hatching marks a missing value. The badges above name the model, the SAE, the attention call and head, and the backbone precision.

![The tracks of a demonstration inspection: position, sequence, SAE activation, attention from position 1, base-pair arcs and two stage tracks, with the scales below.](img/atlas-tracks.png){ width="799" }

With the tutorial's settings, feature 6608 should be zero everywhere except at A35 (0.40) and A36 (1.33) of the anticodon, and in attention call 11, head 0, each nucleotide should attend mostly to the one before it.

**Attention map** shows the whole table of the chosen attention call and head, queries in rows and keys in columns. Choose a cell, or a nucleotide on the tracks, to move the cursor; **Cursor readout** then gives that nucleotide's activation, attention and stage values. **Nucleotide cursor** and **Attention target** set the cursor directly, **Attention color scale** sets how the map is shaded, and **Show annotated pairs** marks the known pairs on the map. The tutorial's section [Attention is not base pairing](../tutorials/interpret.md#what-the-numbers-mean) explains why the map does not show pairing.

## Read the concept evidence

**Concept evidence** lists the RiboLoop SAE Concept Atlas's published associations for the feature, one card per concept, in the Atlas's rank order. A card marked **Selected fit · rank 1 of 5** is the feature the Atlas chose for that concept; a card marked **Candidate** is one of the other four candidates, and names the selected feature. Each card gives the training, validation and test AUPRC, the test AUROC, and supporting examples from the Atlas with their split, the position of the peak and its value.

![Concept evidence for a demonstration feature: a selected-fit card and a candidate card, each with training, validation and test AUPRC, test AUROC and supporting examples.](img/atlas-evidence.png){ width="799" }

For feature 6608 the tutorial's evidence is "tRNA anticodon (positions 34–36)" as the selected fit, with test AUPRC 0.943, and "tRNA anticodon loop" as a rank-4 candidate with test AUPRC 0.0068. The Atlas reports choosing rank 1 by validation AUPRC, with the test set read once, so do not prefer a candidate for its test AUPRC. The evidence is quoted from the published Atlas; see [Licences](../licensing.md) for its terms.
