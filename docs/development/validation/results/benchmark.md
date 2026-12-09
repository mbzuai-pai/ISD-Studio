Hardware: Apple M4 Max, 14 logical CPUs (10 performance + 4 efficiency), 36.0 GB, Darwin 15.7.3.
Software: PyTorch 2.9.1, transformers 4.57.6, provider Python 3.11.15, RiboLoop runtime bd1ad93d, ISD Studio 0.5.0.dev0.
Load average at start 7.7, at end 5.6. Other processes were running; treat timings as provisional.
Not measured: cuda (not available to the provider's PyTorch on this machine).

### Studio jobs (fresh provider process per job, includes model loading)

| Model | Device | Operation | Input | Cold (s) | Warm median (s) | Throughput (nt/s) | Peak worker RSS (MiB) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | embed | 4 × 256 nt | 2.46 | 2.37 | 433 | 529 |
| 10M-Alpha | cpu | embed | 1 × 1022 nt | 2.38 | 2.41 | 424 | 538 |
| 10M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 2.10 | 2.09 | 489 | 511 |
| 10M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 2.46 | 2.44 | 204 | 1,200 |
| 10M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 2.18 | 2.18 | 469 | 561 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 256 nt | 2.60 | 2.54 | 101 | 405 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 1022 nt | 4.27 | 4.32 | 237 | 542 |
| 10M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 3.94 | 4.04 | 425 | 447 |
| 10M-Alpha | mps | embed | 4 × 256 nt | 2.36 | 2.39 | 428 | 426 |
| 10M-Alpha | mps | embed | 1 × 1022 nt | 2.42 | 2.40 | 425 | 419 |
| 10M-Alpha | mps | predict rna_classification | 4 × 256 nt | 2.09 | 2.15 | 477 | 368 |
| 10M-Alpha | mps | predict secondary_structure | 1 × 499 nt | 2.23 | 2.22 | 224 | 395 |
| 10M-Alpha | mps | predict molecular_interface | 1 × 1022 nt | 2.36 | 2.44 | 418 | 406 |
| 10M-Alpha | mps | atlas SAE 10M16X-Final | 1 × 256 nt | 2.54 | 2.61 | 98 | 429 |
| 10M-Alpha | mps | atlas SAE 10M16X-Final | 1 × 1022 nt | 3.11 | 3.15 | 324 | 483 |
| 10M-Alpha | mps | train | 60 records ≤ 40 nt, 50 epochs | 3.99 | 4.00 | 429 | 412 |
| 100M-Alpha | cpu | embed | 4 × 256 nt | 4.10 | 4.07 | 252 | 1,185 |
| 100M-Alpha | cpu | embed | 1 × 1022 nt | 4.00 | 4.00 | 256 | 1,398 |
| 100M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 3.14 | 3.22 | 318 | 1,104 |
| 100M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 3.09 | 3.06 | 163 | 1,758 |
| 100M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 3.26 | 3.19 | 320 | 1,329 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 256 nt | 5.54 | 4.93 | 52 | 863 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 1022 nt | 16.45 | 16.73 | 61 | 1,241 |
| 100M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 6.75 | 6.62 | 259 | 861 |
| 100M-Alpha | mps | embed | 4 × 256 nt | 3.48 | 3.30 | 311 | 568 |
| 100M-Alpha | mps | embed | 1 × 1022 nt | 3.31 | 3.33 | 307 | 576 |
| 100M-Alpha | mps | predict rna_classification | 4 × 256 nt | 2.48 | 2.43 | 421 | 375 |
| 100M-Alpha | mps | predict secondary_structure | 1 × 499 nt | 2.37 | 2.41 | 207 | 397 |
| 100M-Alpha | mps | predict molecular_interface | 1 × 1022 nt | 2.70 | 2.74 | 373 | 425 |
| 100M-Alpha | mps | atlas SAE 100M16X-Final | 1 × 256 nt | 3.62 | 2.84 | 90 | 1,372 |
| 100M-Alpha | mps | atlas SAE 100M16X-Final | 1 × 1022 nt | 3.40 | 3.38 | 302 | 1,377 |
| 100M-Alpha | mps | train | 60 records ≤ 40 nt, 50 epochs | 5.10 | 5.78 | 297 | 419 |
| 33M-Beta | cpu | embed | 4 × 256 nt | 2.60 | 2.60 | 394 | 587 |
| 33M-Beta | cpu | embed | 1 × 1022 nt | 2.60 | 2.62 | 389 | 617 |
| 33M-Beta | cpu | predict rna_classification | 4 × 256 nt | 2.25 | 2.25 | 455 | 554 |
| 33M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 2.53 | 2.51 | 199 | 1,298 |
| 33M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 2.30 | 2.33 | 439 | 602 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 256 nt | 2.84 | 2.70 | 95 | 481 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 1022 nt | 4.56 | 4.64 | 220 | 623 |
| 33M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 4.24 | 4.16 | 412 | 495 |
| 33M-Beta | mps | embed | 4 × 256 nt | 2.44 | 2.45 | 417 | 432 |
| 33M-Beta | mps | embed | 1 × 1022 nt | 2.47 | 2.46 | 415 | 427 |
| 33M-Beta | mps | predict rna_classification | 4 × 256 nt | 2.10 | 2.12 | 482 | 363 |
| 33M-Beta | mps | predict secondary_structure | 1 × 499 nt | 2.29 | 2.21 | 226 | 390 |
| 33M-Beta | mps | predict molecular_interface | 1 × 1022 nt | 2.36 | 2.43 | 421 | 404 |
| 33M-Beta | mps | atlas SAE 33M16X-T5 | 1 × 256 nt | 2.54 | 2.57 | 100 | 553 |
| 33M-Beta | mps | atlas SAE 33M16X-T5 | 1 × 1022 nt | 3.10 | 2.98 | 343 | 557 |
| 33M-Beta | mps | train | 60 records ≤ 40 nt, 50 epochs | 4.15 | 3.94 | 436 | 406 |
| 160M-Beta | cpu | embed | 4 × 256 nt | 3.28 | 3.26 | 314 | 1,273 |
| 160M-Beta | cpu | embed | 1 × 1022 nt | 3.38 | 3.35 | 305 | 1,285 |
| 160M-Beta | cpu | predict rna_classification | 4 × 256 nt | 2.82 | 2.78 | 369 | 1,218 |
| 160M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 2.79 | 2.83 | 176 | 1,864 |
| 160M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 2.85 | 2.88 | 355 | 1,258 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 256 nt | 4.09 | 3.79 | 68 | 1,198 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 1022 nt | 11.62 | 11.84 | 86 | 1,197 |
| 160M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 5.95 | 5.94 | 289 | 1,021 |
| 160M-Beta | mps | embed | 4 × 256 nt | 2.90 | 2.85 | 359 | 487 |
| 160M-Beta | mps | embed | 1 × 1022 nt | 2.92 | 2.90 | 352 | 491 |
| 160M-Beta | mps | predict rna_classification | 4 × 256 nt | 2.43 | 2.36 | 434 | 371 |
| 160M-Beta | mps | predict secondary_structure | 1 × 499 nt | 2.47 | 2.43 | 206 | 395 |
| 160M-Beta | mps | predict molecular_interface | 1 × 1022 nt | 2.64 | 2.65 | 386 | 420 |
| 160M-Beta | mps | atlas SAE 160M16X-T3 | 1 × 256 nt | 3.17 | 2.70 | 95 | 1,398 |
| 160M-Beta | mps | atlas SAE 160M16X-T3 | 1 × 1022 nt | 3.26 | 3.20 | 319 | 1,398 |
| 160M-Beta | mps | train | 60 records ≤ 40 nt, 50 epochs | 4.63 | 4.42 | 388 | 413 |

### Backbone forward pass (model loaded once; median of warm repeats)

| Model | Device | dtype | Length (nt) | Batch | Load (s) | First (s) | Warm median (s) | Throughput (nt/s) | Memory (MiB) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | float32 | 64 | 1 | 0.01 | 0.107 | 0.035 | 1,830 | 363 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 64 | 4 | 0.01 | 0.072 | 0.072 | 3,561 | 483 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 1 | 0.01 | 0.075 | 0.072 | 3,541 | 489 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 4 | 0.01 | 0.182 | 0.178 | 5,745 | 588 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 1 | 0.01 | 0.211 | 0.210 | 4,872 | 607 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 4 | 0.01 | 0.800 | 0.786 | 5,201 | 997 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 1 | 0.01 | 0.075 | 0.074 | 869 | 341 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 4 | 0.01 | 0.263 | 0.251 | 1,021 | 388 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 1 | 0.01 | 0.283 | 0.283 | 903 | 394 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 4 | 0.01 | 1.008 | 1.049 | 976 | 435 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.01 | 1.629 | 1.677 | 609 | 477 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.01 | 6.897 | 6.979 | 586 | 754 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | mps | float32 | 64 | 1 | 0.07 | 0.085 | 0.008 | 8,092 | 1,083 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 64 | 4 | 0.07 | 0.138 | 0.016 | 16,408 | 1,085 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 256 | 1 | 0.07 | 0.034 | 0.013 | 19,334 | 1,097 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 256 | 4 | 0.07 | 0.063 | 0.044 | 23,036 | 1,141 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 1022 | 1 | 0.07 | 0.083 | 0.062 | 16,384 | 1,301 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 1022 | 4 | 0.07 | 0.290 | 0.246 | 16,643 | 1,942 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 64 | 1 | 0.05 | 0.088 | 0.009 | 7,141 | 59 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 64 | 4 | 0.05 | 0.527 | 0.012 | 20,966 | 69 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 256 | 1 | 0.05 | 0.033 | 0.012 | 20,641 | 81 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 256 | 4 | 0.05 | 0.140 | 0.040 | 25,794 | 1,149 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 1022 | 1 | 0.05 | 0.072 | 0.051 | 20,102 | 1,310 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 1022 | 4 | 0.05 | 0.286 | 0.197 | 20,727 | 1,950 (MPS driver allocated) |
| 100M-Alpha | cpu | float32 | 64 | 1 | 0.01 | 0.551 | 0.149 | 430 | 761 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 64 | 4 | 0.01 | 0.379 | 0.368 | 696 | 895 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 1 | 0.01 | 0.375 | 0.390 | 657 | 897 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 4 | 0.01 | 1.198 | 1.159 | 884 | 1,228 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 1 | 0.01 | 1.175 | 1.190 | 859 | 1,585 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 4 | 0.01 | 4.437 | 4.440 | 921 | 2,968 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 1 | 0.04 | 0.549 | 0.609 | 105 | 855 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 4 | 0.04 | 2.372 | 2.383 | 107 | 855 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 1 | 0.04 | 2.656 | 2.645 | 97 | 855 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 4 | 0.04 | 10.013 | 10.142 | 101 | 866 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.04 | 13.913 | 13.869 | 74 | 901 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.04 | 57.846 | 59.180 | 69 | 1,605 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | mps | float32 | 64 | 1 | 0.12 | 0.107 | 0.036 | 1,765 | 1,083 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 64 | 4 | 0.12 | 0.127 | 0.093 | 2,766 | 1,091 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 256 | 1 | 0.12 | 0.115 | 0.093 | 2,742 | 1,111 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 256 | 4 | 0.12 | 0.348 | 0.417 | 2,457 | 1,179 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 1022 | 1 | 0.12 | 0.449 | 0.406 | 2,519 | 1,435 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 1022 | 4 | 0.12 | 1.798 | 1.727 | 2,366 | 3,644 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 64 | 1 | 0.11 | 0.107 | 0.032 | 2,000 | 1,115 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 64 | 4 | 0.11 | 0.355 | 0.084 | 3,051 | 1,119 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 256 | 1 | 0.11 | 0.105 | 0.084 | 3,031 | 1,139 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 256 | 4 | 0.11 | 0.380 | 0.261 | 3,917 | 1,207 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 1022 | 1 | 0.11 | 0.305 | 0.275 | 3,722 | 1,463 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 1022 | 4 | 0.11 | 1.225 | 1.236 | 3,307 | 3,420 (MPS driver allocated) |
| 33M-Beta | cpu | float32 | 64 | 1 | 0.02 | 0.195 | 0.027 | 2,380 | 448 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 64 | 4 | 0.02 | 0.064 | 0.062 | 4,128 | 519 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 1 | 0.02 | 0.065 | 0.065 | 3,967 | 530 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 4 | 0.02 | 0.165 | 0.161 | 6,346 | 602 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 1 | 0.02 | 0.182 | 0.181 | 5,637 | 643 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 4 | 0.02 | 0.678 | 0.669 | 6,108 | 946 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 1 | 0.02 | 0.074 | 0.076 | 838 | 479 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 4 | 0.02 | 0.268 | 0.280 | 913 | 479 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 1 | 0.02 | 0.336 | 0.329 | 779 | 479 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 4 | 0.02 | 1.289 | 1.207 | 849 | 510 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 1 | 0.02 | 2.050 | 2.181 | 469 | 541 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 4 | 0.02 | 8.024 | 8.147 | 502 | 785 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | mps | float32 | 64 | 1 | 0.11 | 0.077 | 0.007 | 8,734 | 187 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 64 | 4 | 0.11 | 0.105 | 0.013 | 19,762 | 195 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 256 | 1 | 0.11 | 0.034 | 0.011 | 22,560 | 203 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 256 | 4 | 0.11 | 0.086 | 0.035 | 29,057 | 1,287 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 1022 | 1 | 0.11 | 0.067 | 0.047 | 21,954 | 1,384 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 1022 | 4 | 0.11 | 0.252 | 0.183 | 22,342 | 1,768 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 64 | 1 | 0.08 | 0.133 | 0.007 | 9,061 | 123 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 64 | 4 | 0.08 | 0.058 | 0.012 | 22,122 | 123 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 256 | 1 | 0.08 | 0.032 | 0.011 | 24,050 | 131 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 256 | 4 | 0.08 | 0.113 | 0.032 | 32,119 | 191 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 1022 | 1 | 0.08 | 0.083 | 0.039 | 26,036 | 1,312 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 1022 | 4 | 0.08 | 0.220 | 0.153 | 26,745 | 1,696 (MPS driver allocated) |
| 160M-Beta | cpu | float32 | 64 | 1 | 0.02 | 0.785 | 0.123 | 522 | 933 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 64 | 4 | 0.02 | 0.253 | 0.255 | 1,006 | 1,078 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 1 | 0.02 | 0.272 | 0.276 | 929 | 1,092 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 4 | 0.02 | 0.792 | 0.797 | 1,284 | 1,270 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 1 | 0.02 | 0.843 | 0.848 | 1,205 | 1,332 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 4 | 0.02 | 3.070 | 3.023 | 1,353 | 1,708 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 1 | 0.06 | 0.373 | 0.385 | 166 | 1,195 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 4 | 0.06 | 1.336 | 1.365 | 188 | 1,195 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 1 | 0.06 | 1.569 | 1.635 | 157 | 1,195 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 4 | 0.06 | 5.930 | 5.851 | 175 | 1,195 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 1 | 0.06 | 9.874 | 10.216 | 100 | 1,195 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 4 | 0.06 | 36.770 | 37.023 | 110 | 1,213 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | mps | float32 | 64 | 1 | 0.19 | 0.117 | 0.021 | 3,018 | 1,051 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 64 | 4 | 0.19 | 0.089 | 0.053 | 4,822 | 1,053 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 256 | 1 | 0.19 | 0.076 | 0.055 | 4,638 | 1,065 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 256 | 4 | 0.19 | 0.204 | 0.198 | 5,159 | 1,109 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 1022 | 1 | 0.19 | 0.304 | 0.286 | 3,572 | 1,269 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 1022 | 4 | 0.19 | 1.307 | 1.150 | 3,554 | 2,876 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 64 | 1 | 0.14 | 0.102 | 0.020 | 3,186 | 1,115 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 64 | 4 | 0.14 | 0.149 | 0.049 | 5,264 | 1,125 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 256 | 1 | 0.14 | 0.074 | 0.050 | 5,079 | 1,137 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 256 | 4 | 0.14 | 0.220 | 0.165 | 6,191 | 1,181 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 1022 | 1 | 0.14 | 0.221 | 0.201 | 5,078 | 1,342 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 1022 | 4 | 0.14 | 0.820 | 0.795 | 5,141 | 1,982 (MPS driver allocated) |
