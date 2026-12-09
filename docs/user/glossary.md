# Glossary

Terms used in this guide, in plain language. Each tutorial also defines a term the first time it uses it.

**Backbone (foundation model)**
: A large neural network trained on many RNA sequences without task labels. Studio uses RiboLoop backbones. The backbone stays fixed ("frozen") in every Studio workflow; Studio never changes its weights.

**Checkpoint**
: One saved copy of a backbone's weights, identified by a name such as `10M-Alpha` (about 10 million parameters, Alpha family) and a revision.

**Revision**
: A 40-character identifier of the exact published version of a file set, such as a checkpoint or a head. Studio records revisions with every result so you can tell later exactly which weights produced it.

**Depth (K)**
: Alpha backbones apply the same block repeatedly. K is the number of repetitions. The released prediction heads were trained at K = 12, so Studio requires K = 12 when you use them. Beta backbones have a fixed depth.

**Embedding**
: The list of numbers the backbone produces for an input. A *nucleotide embedding* describes one position. A *sequence embedding* is the average of the nucleotide embeddings and describes the whole RNA.

**Head (prediction head)**
: A small network trained on top of a frozen backbone's embeddings for one task, for example classifying an RNA into one of 13 ncRNA classes. RiboLoop publishes 1,300 trained heads. Each head was trained with a *training seed*; heads trained with different seeds give slightly different answers.

**Probe**
: A head that you train yourself in Studio on your own labelled data. A *linear* probe is one weighted sum of the embedding values; an *MLP* probe adds one hidden layer.

**Classification and regression**
: Classification predicts a label from a fixed list (for example "tRNA"). Regression predicts a number (for example a GC fraction).

**Softmax probability**
: The classifier's scores rescaled so they are between 0 and 1 and sum to 1 over the classes. It is the model's relative preference among its classes. It is not a calibrated chance that the answer is right.

**Training, validation and test records; held-out split**
: Before training, each record is assigned to one of three partitions. Training records fit the probe. Validation records choose when to stop (the best training epoch). Test records are *held out*: the probe never sees them until it is finished, and they are scored once. Only test-record metrics estimate how the probe does on new data.

**Baseline**
: The simplest possible predictor, computed from the training records only: the mean target value for regression, or the most common label for classification. A probe is only useful if it beats its baseline on the test records. When a saved probe does worse than its baseline on the validation or the test records, its training result says so in `warnings`.

**MAE, RMSE, R² and Spearman**
: Regression metrics on the test records. MAE is the mean absolute error and RMSE the root mean squared error, both in the units of the target. R² is the fraction of the target's variance the predictions explain (1 is perfect; 0 is no better than predicting the mean). Spearman correlation measures whether the predictions rank the records in the right order (1 is a perfect ranking). The calibration slope is the slope of the true values regressed on the predictions: 1 means the predictions spread out as much as the true values, below 1 they are too spread out, above 1 too compressed.

**Sparse autoencoder (SAE) and SAE feature**
: An SAE is a separate network trained to rewrite the backbone's internal state at one location as a sum of a small number of active *features*. Each feature has an index number in its dictionary and an *activation* (0 when inactive, positive when active) at each nucleotide. RiboLoop publishes 11 SAE dictionaries. A feature number is only meaningful within its own dictionary.

**Concept and concept evidence**
: A concept is a nucleotide-level biological annotation, such as a structural motif. The published RiboLoop SAE Concept Atlas measured how well each feature's activation identifies each concept on held-out test sequences. Studio shows that published evidence next to your own measurement.

**AUPRC**
: Area under the precision-recall curve, the metric the Atlas uses for concept evidence. It ranges from 0 to 1. A feature that ignores the concept scores about the concept's frequency among nucleotides, so a small AUPRC can still be above chance for a rare concept.

**Attention**
: Inside the backbone, each position combines information from other positions with weights called attention. Studio shows the weights of one attention head in one forward pass. Attention describes what the model computed, not physical contact: high attention between two nucleotides does not establish that they pair.

**Job**
: One computation submitted to Studio's local service, such as a prediction. Each job has a number, a status (queued, running, succeeded, failed or cancelled) and, if it succeeded, a stored result.

**Project and dataset**
: A project groups the datasets you import and the results you produce. A dataset is an imported copy of a FASTA, CSV or TSV file.

**Test double**
: A stand-in for the RiboLoop model that returns made-up numbers of the right shape. Studio's automated tests use it to check everything except the model's numbers without downloading the model.
