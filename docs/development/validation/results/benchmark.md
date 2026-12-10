Hardware: Apple M4 Max, 14 logical CPUs (10 performance + 4 efficiency), 36.0 GB, macOS 15.7.3.
Software: PyTorch 2.9.1, transformers 4.57.6, provider Python 3.11.15, RiboLoop runtime bd1ad93d, ISD Studio 1.0.0rc1.
Load average at start 1.9, at end 6.3. Machine otherwise idle at start and end.
Not measured: cuda (not available to the provider's PyTorch on this machine).

### Studio jobs (fresh provider process per job, includes model loading)

| Model | Device | Operation | Input | Cold (s) | Warm median (s) | Throughput (nt/s) | Peak worker RSS (MiB) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | embed | 4 × 256 nt | 3.05 | 2.46 | 416 | 551 |
| 10M-Alpha | cpu | embed | 1 × 1022 nt | 2.51 | 2.53 | 404 | 529 |
| 10M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 2.22 | 2.20 | 465 | 502 |
| 10M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 2.52 | 2.44 | 204 | 1,205 |
| 10M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 2.25 | 2.37 | 431 | 516 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 256 nt | 2.85 | 2.56 | 100 | 405 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 1022 nt | 3.99 | 4.15 | 246 | 540 |
| 10M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 4.72 | 4.51 | 380 | 457 |
| 10M-Alpha | mps | embed | 4 × 256 nt | 3.37 | 3.44 | 298 | 422 |
| 10M-Alpha | mps | embed | 1 × 1022 nt | 3.37 | 3.33 | 307 | 426 |
| 10M-Alpha | mps | predict rna_classification | 4 × 256 nt | 3.06 | 3.01 | 341 | 377 |
| 10M-Alpha | mps | predict secondary_structure | 1 × 499 nt | 3.14 | 3.18 | 157 | 397 |
| 10M-Alpha | mps | predict molecular_interface | 1 × 1022 nt | 3.35 | 3.46 | 296 | 414 |
| 10M-Alpha | mps | atlas SAE 10M16X-Final | 1 × 256 nt | 2.74 | 2.61 | 98 | 436 |
| 10M-Alpha | mps | atlas SAE 10M16X-Final | 1 × 1022 nt | 3.24 | 3.14 | 325 | 481 |
| 10M-Alpha | mps | train | 60 records ≤ 40 nt, 50 epochs | 5.04 | 5.06 | 339 | 416 |
| 100M-Alpha | cpu | embed | 4 × 256 nt | 5.16 | 4.20 | 244 | 1,171 |
| 100M-Alpha | cpu | embed | 1 × 1022 nt | 4.11 | 4.09 | 250 | 1,417 |
| 100M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 3.18 | 3.24 | 316 | 1,094 |
| 100M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 3.16 | 3.14 | 159 | 1,750 |
| 100M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 3.25 | 3.40 | 300 | 1,290 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 256 nt | 5.15 | 4.11 | 62 | 862 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 1022 nt | 13.01 | 13.65 | 75 | 1,253 |
| 100M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 8.12 | 7.19 | 238 | 869 |
| 100M-Alpha | mps | embed | 4 × 256 nt | 4.39 | 4.36 | 235 | 569 |
| 100M-Alpha | mps | embed | 1 × 1022 nt | 4.43 | 4.40 | 232 | 576 |
| 100M-Alpha | mps | predict rna_classification | 4 × 256 nt | 3.52 | 3.49 | 293 | 387 |
| 100M-Alpha | mps | predict secondary_structure | 1 × 499 nt | 3.50 | 3.46 | 144 | 401 |
| 100M-Alpha | mps | predict molecular_interface | 1 × 1022 nt | 3.72 | 3.67 | 279 | 430 |
| 100M-Alpha | mps | atlas SAE 100M16X-Final | 1 × 256 nt | 3.74 | 2.79 | 92 | 1,380 |
| 100M-Alpha | mps | atlas SAE 100M16X-Final | 1 × 1022 nt | 3.41 | 3.44 | 297 | 1,379 |
| 100M-Alpha | mps | train | 60 records ≤ 40 nt, 50 epochs | 5.95 | 5.89 | 291 | 423 |
| 33M-Beta | cpu | embed | 4 × 256 nt | 2.64 | 2.69 | 381 | 593 |
| 33M-Beta | cpu | embed | 1 × 1022 nt | 2.63 | 2.55 | 401 | 652 |
| 33M-Beta | cpu | predict rna_classification | 4 × 256 nt | 2.28 | 2.23 | 458 | 538 |
| 33M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 2.49 | 2.49 | 200 | 1,294 |
| 33M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 2.27 | 2.23 | 459 | 572 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 256 nt | 2.63 | 2.69 | 95 | 483 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 1022 nt | 4.13 | 4.36 | 235 | 604 |
| 33M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 4.17 | 4.17 | 411 | 500 |
| 33M-Beta | mps | embed | 4 × 256 nt | 3.53 | 3.62 | 283 | 428 |
| 33M-Beta | mps | embed | 1 × 1022 nt | 3.76 | 3.64 | 281 | 431 |
| 33M-Beta | mps | predict rna_classification | 4 × 256 nt | 3.24 | 3.19 | 321 | 362 |
| 33M-Beta | mps | predict secondary_structure | 1 × 499 nt | 3.51 | 3.28 | 152 | 385 |
| 33M-Beta | mps | predict molecular_interface | 1 × 1022 nt | 3.48 | 3.41 | 300 | 402 |
| 33M-Beta | mps | atlas SAE 33M16X-T5 | 1 × 256 nt | 2.75 | 2.63 | 97 | 562 |
| 33M-Beta | mps | atlas SAE 33M16X-T5 | 1 × 1022 nt | 3.31 | 3.13 | 327 | 558 |
| 33M-Beta | mps | train | 60 records ≤ 40 nt, 50 epochs | 5.34 | 5.24 | 327 | 405 |
| 160M-Beta | cpu | embed | 4 × 256 nt | 5.38 | 3.56 | 288 | 1,251 |
| 160M-Beta | cpu | embed | 1 × 1022 nt | 3.52 | 3.50 | 292 | 1,329 |
| 160M-Beta | cpu | predict rna_classification | 4 × 256 nt | 2.89 | 2.95 | 348 | 1,148 |
| 160M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 3.23 | 2.93 | 171 | 1,860 |
| 160M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 2.99 | 2.95 | 347 | 1,190 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 256 nt | 4.05 | 3.39 | 76 | 1,204 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 1022 nt | 9.42 | 9.66 | 106 | 1,199 |
| 160M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 6.90 | 6.00 | 286 | 1,032 |
| 160M-Beta | mps | embed | 4 × 256 nt | 3.75 | 3.74 | 273 | 486 |
| 160M-Beta | mps | embed | 1 × 1022 nt | 3.86 | 3.80 | 269 | 491 |
| 160M-Beta | mps | predict rna_classification | 4 × 256 nt | 3.22 | 3.18 | 322 | 1,213 |
| 160M-Beta | mps | predict secondary_structure | 1 × 499 nt | 3.28 | 3.40 | 147 | 1,212 |
| 160M-Beta | mps | predict molecular_interface | 1 × 1022 nt | 3.85 | 3.48 | 293 | 417 |
| 160M-Beta | mps | atlas SAE 160M16X-T3 | 1 × 256 nt | 3.35 | 2.73 | 94 | 1,404 |
| 160M-Beta | mps | atlas SAE 160M16X-T3 | 1 × 1022 nt | 3.16 | 3.17 | 322 | 1,404 |
| 160M-Beta | mps | train | 60 records ≤ 40 nt, 50 epochs | 5.85 | 5.70 | 301 | 419 |

### Backbone forward pass (model loaded once; median of warm repeats)

| Model | Device | dtype | Length (nt) | Batch | Load (s) | First (s) | Warm median (s) | Throughput (nt/s) | Memory (MiB) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | float32 | 64 | 1 | 0.02 | 0.108 | 0.034 | 1,900 | 356 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 64 | 4 | 0.02 | 0.074 | 0.072 | 3,540 | 477 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 1 | 0.02 | 0.077 | 0.078 | 3,288 | 487 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 4 | 0.02 | 0.177 | 0.167 | 6,120 | 586 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 1 | 0.02 | 0.198 | 0.199 | 5,142 | 599 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 4 | 0.02 | 0.824 | 0.739 | 5,533 | 994 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 1 | 0.01 | 0.059 | 0.053 | 1,205 | 341 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 4 | 0.01 | 0.174 | 0.173 | 1,481 | 379 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 1 | 0.01 | 0.194 | 0.196 | 1,308 | 381 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 4 | 0.01 | 0.751 | 0.712 | 1,438 | 422 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.01 | 1.183 | 1.140 | 896 | 470 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.01 | 5.406 | 5.618 | 728 | 723 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | mps | float32 | 64 | 1 | 0.14 | 0.153 | 0.007 | 9,094 | 1,083 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 64 | 4 | 0.14 | 0.083 | 0.013 | 19,868 | 1,085 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 256 | 1 | 0.14 | 0.038 | 0.014 | 18,865 | 1,097 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 256 | 4 | 0.14 | 0.066 | 0.045 | 22,864 | 1,141 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 1022 | 1 | 0.14 | 0.098 | 0.062 | 16,397 | 1,287 (MPS driver allocated) |
| 10M-Alpha | mps | float32 | 1022 | 4 | 0.14 | 0.367 | 0.248 | 16,483 | 1,928 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 64 | 1 | 0.04 | 0.095 | 0.007 | 8,575 | 59 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 64 | 4 | 0.04 | 0.064 | 0.012 | 20,783 | 69 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 256 | 1 | 0.04 | 0.034 | 0.013 | 20,363 | 81 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 256 | 4 | 0.04 | 0.080 | 0.040 | 25,679 | 1,149 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 1022 | 1 | 0.04 | 0.077 | 0.051 | 20,181 | 1,310 (MPS driver allocated) |
| 10M-Alpha | mps | bfloat16 | 1022 | 4 | 0.04 | 0.236 | 0.197 | 20,754 | 1,950 (MPS driver allocated) |
| 100M-Alpha | cpu | float32 | 64 | 1 | 0.01 | 0.563 | 0.146 | 438 | 763 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 64 | 4 | 0.01 | 0.356 | 0.351 | 730 | 865 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 1 | 0.01 | 0.361 | 0.356 | 718 | 905 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 4 | 0.01 | 1.110 | 1.099 | 932 | 1,238 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 1 | 0.01 | 1.228 | 1.152 | 887 | 1,487 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 4 | 0.01 | 4.348 | 4.193 | 975 | 2,195 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 1 | 0.04 | 0.429 | 0.434 | 148 | 853 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 4 | 0.04 | 1.711 | 1.995 | 128 | 853 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 1 | 0.04 | 2.235 | 2.057 | 124 | 853 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 4 | 0.04 | 8.806 | 8.425 | 122 | 853 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.04 | 11.515 | 11.364 | 90 | 853 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.04 | 49.280 | 50.056 | 82 | 1,302 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | mps | float32 | 64 | 1 | 0.24 | 0.186 | 0.036 | 1,796 | 1,083 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 64 | 4 | 0.24 | 0.141 | 0.092 | 2,782 | 1,091 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 256 | 1 | 0.24 | 0.112 | 0.093 | 2,745 | 1,111 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 256 | 4 | 0.24 | 0.322 | 0.300 | 3,408 | 1,179 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 1022 | 1 | 0.24 | 0.386 | 0.314 | 3,255 | 1,427 (MPS driver allocated) |
| 100M-Alpha | mps | float32 | 1022 | 4 | 0.24 | 1.852 | 1.612 | 2,536 | 3,644 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 64 | 1 | 0.20 | 0.124 | 0.032 | 1,999 | 1,115 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 64 | 4 | 0.20 | 0.128 | 0.084 | 3,030 | 1,119 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 256 | 1 | 0.20 | 0.114 | 0.086 | 2,979 | 1,139 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 256 | 4 | 0.20 | 0.293 | 0.266 | 3,845 | 1,207 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 1022 | 1 | 0.20 | 0.310 | 0.279 | 3,666 | 1,463 (MPS driver allocated) |
| 100M-Alpha | mps | bfloat16 | 1022 | 4 | 0.20 | 1.220 | 1.118 | 3,656 | 3,420 (MPS driver allocated) |
| 33M-Beta | cpu | float32 | 64 | 1 | 0.01 | 0.195 | 0.026 | 2,483 | 449 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 64 | 4 | 0.01 | 0.061 | 0.059 | 4,348 | 518 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 1 | 0.01 | 0.062 | 0.062 | 4,137 | 536 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 4 | 0.01 | 0.154 | 0.152 | 6,719 | 601 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 1 | 0.01 | 0.164 | 0.163 | 6,266 | 624 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 4 | 0.01 | 0.598 | 0.585 | 6,983 | 962 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 1 | 0.02 | 0.056 | 0.054 | 1,194 | 484 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 4 | 0.02 | 0.177 | 0.176 | 1,453 | 484 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 1 | 0.02 | 0.198 | 0.266 | 964 | 484 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 4 | 0.02 | 0.769 | 0.774 | 1,324 | 519 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 1 | 0.02 | 1.352 | 1.364 | 749 | 556 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 4 | 0.02 | 6.286 | 6.478 | 631 | 772 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | mps | float32 | 64 | 1 | 0.06 | 0.094 | 0.006 | 11,043 | 187 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 64 | 4 | 0.06 | 0.043 | 0.011 | 24,369 | 195 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 256 | 1 | 0.06 | 0.030 | 0.011 | 23,132 | 203 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 256 | 4 | 0.06 | 0.240 | 0.035 | 29,536 | 1,287 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 1022 | 1 | 0.06 | 0.067 | 0.045 | 22,495 | 1,384 (MPS driver allocated) |
| 33M-Beta | mps | float32 | 1022 | 4 | 0.06 | 0.219 | 0.184 | 22,266 | 1,768 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 64 | 1 | 0.06 | 0.080 | 0.006 | 11,341 | 123 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 64 | 4 | 0.06 | 0.039 | 0.010 | 25,307 | 123 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 256 | 1 | 0.06 | 0.032 | 0.010 | 24,524 | 131 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 256 | 4 | 0.06 | 0.051 | 0.032 | 32,289 | 191 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 1022 | 1 | 0.06 | 0.078 | 0.039 | 26,264 | 1,312 (MPS driver allocated) |
| 33M-Beta | mps | bfloat16 | 1022 | 4 | 0.06 | 0.176 | 0.154 | 26,566 | 1,696 (MPS driver allocated) |
| 160M-Beta | cpu | float32 | 64 | 1 | 0.02 | 0.811 | 0.125 | 511 | 933 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 64 | 4 | 0.02 | 0.248 | 0.246 | 1,041 | 1,013 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 1 | 0.02 | 0.276 | 0.265 | 967 | 1,081 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 4 | 0.02 | 0.784 | 0.777 | 1,318 | 1,241 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 1 | 0.02 | 0.877 | 0.855 | 1,195 | 1,303 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 4 | 0.02 | 3.083 | 3.040 | 1,345 | 1,701 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 1 | 0.07 | 0.365 | 0.292 | 219 | 1,196 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 4 | 0.07 | 1.058 | 1.116 | 229 | 1,196 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 1 | 0.07 | 1.161 | 1.197 | 214 | 1,196 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 4 | 0.07 | 4.831 | 4.994 | 205 | 1,196 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 1 | 0.07 | 8.137 | 8.138 | 126 | 1,196 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 4 | 0.07 | 31.660 | 32.007 | 128 | 1,238 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | mps | float32 | 64 | 1 | 0.27 | 0.118 | 0.021 | 3,032 | 1,051 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 64 | 4 | 0.27 | 0.091 | 0.053 | 4,825 | 1,053 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 256 | 1 | 0.27 | 0.078 | 0.055 | 4,643 | 1,065 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 256 | 4 | 0.27 | 0.203 | 0.184 | 5,576 | 1,109 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 1022 | 1 | 0.27 | 0.254 | 0.232 | 4,399 | 1,269 (MPS driver allocated) |
| 160M-Beta | mps | float32 | 1022 | 4 | 0.27 | 1.096 | 0.946 | 4,320 | 2,920 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 64 | 1 | 0.13 | 0.103 | 0.020 | 3,211 | 1,115 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 64 | 4 | 0.13 | 0.081 | 0.049 | 5,195 | 1,125 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 256 | 1 | 0.13 | 0.077 | 0.051 | 5,034 | 1,137 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 256 | 4 | 0.13 | 0.185 | 0.165 | 6,205 | 1,181 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 1022 | 1 | 0.13 | 0.220 | 0.200 | 5,107 | 1,342 (MPS driver allocated) |
| 160M-Beta | mps | bfloat16 | 1022 | 4 | 0.13 | 0.814 | 0.789 | 5,178 | 1,982 (MPS driver allocated) |
