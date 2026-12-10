Hardware: x86_64, 48 logical CPUs, 251.0 GB, Linux 6.12.115-ql-generic-14-24.
Software: PyTorch 2.9.1+cu128, transformers 4.57.6, provider Python 3.11.18, RiboLoop runtime bd1ad93d, ISD Studio 1.0.0rc1.
Load average at start 2.1, at end 2.2. Machine otherwise idle at start and end.
Not measured: mps (not available to the provider's PyTorch on this machine).

### Studio jobs (fresh provider process per job, includes model loading)

| Model | Device | Operation | Input | Cold (s) | Warm median (s) | Throughput (nt/s) | Peak worker RSS (MiB) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | embed | 4 × 256 nt | 3.43 | 3.54 | 289 | 746 |
| 10M-Alpha | cpu | embed | 1 × 1022 nt | 3.48 | 3.48 | 294 | 748 |
| 10M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 3.10 | 3.09 | 332 | 750 |
| 10M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 3.53 | 3.37 | 148 | 916 |
| 10M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 3.14 | 3.14 | 326 | 761 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 256 nt | 3.40 | 3.43 | 75 | 608 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 1022 nt | 4.54 | 4.23 | 241 | 666 |
| 10M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 5.71 | 5.73 | 299 | 610 |
| 10M-Alpha | cuda | embed | 4 × 256 nt | 5.08 | 5.17 | 198 | 1,073 |
| 10M-Alpha | cuda | embed | 1 × 1022 nt | 5.37 | 5.04 | 203 | 1,106 |
| 10M-Alpha | cuda | predict rna_classification | 4 × 256 nt | 4.85 | 4.69 | 218 | 1,064 |
| 10M-Alpha | cuda | predict secondary_structure | 1 × 499 nt | 5.54 | 5.08 | 98 | 1,188 |
| 10M-Alpha | cuda | predict molecular_interface | 1 × 1022 nt | 4.67 | 5.01 | 204 | 1,093 |
| 10M-Alpha | cuda | atlas SAE 10M16X-Final | 1 × 256 nt | 4.06 | 3.96 | 65 | 1,418 |
| 10M-Alpha | cuda | atlas SAE 10M16X-Final | 1 × 1022 nt | 5.07 | 4.74 | 216 | 1,473 |
| 10M-Alpha | cuda | train | 60 records ≤ 40 nt, 50 epochs | 7.68 | 7.73 | 222 | 1,049 |
| 100M-Alpha | cpu | embed | 4 × 256 nt | 6.35 | 6.43 | 159 | 1,350 |
| 100M-Alpha | cpu | embed | 1 × 1022 nt | 6.47 | 6.57 | 156 | 1,354 |
| 100M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 5.22 | 5.12 | 200 | 1,365 |
| 100M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 4.62 | 4.46 | 112 | 1,305 |
| 100M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 5.40 | 5.39 | 190 | 1,383 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 256 nt | 3.66 | 3.62 | 71 | 1,114 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 1022 nt | 4.98 | 4.99 | 205 | 1,265 |
| 100M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 11.19 | 11.32 | 151 | 1,100 |
| 100M-Alpha | cuda | embed | 4 × 256 nt | 6.34 | 6.36 | 161 | 1,179 |
| 100M-Alpha | cuda | embed | 1 × 1022 nt | 6.33 | 6.35 | 161 | 1,181 |
| 100M-Alpha | cuda | predict rna_classification | 4 × 256 nt | 4.99 | 4.92 | 208 | 1,044 |
| 100M-Alpha | cuda | predict secondary_structure | 1 × 499 nt | 5.76 | 5.26 | 95 | 1,189 |
| 100M-Alpha | cuda | predict molecular_interface | 1 × 1022 nt | 5.02 | 5.10 | 200 | 1,111 |
| 100M-Alpha | cuda | atlas SAE 100M16X-Final | 1 × 256 nt | 4.35 | 4.29 | 60 | 1,628 |
| 100M-Alpha | cuda | atlas SAE 100M16X-Final | 1 × 1022 nt | 5.00 | 5.03 | 203 | 1,709 |
| 100M-Alpha | cuda | train | 60 records ≤ 40 nt, 50 epochs | 8.07 | 8.10 | 212 | 1,053 |
| 33M-Beta | cpu | embed | 4 × 256 nt | 3.51 | 3.58 | 286 | 759 |
| 33M-Beta | cpu | embed | 1 × 1022 nt | 3.53 | 3.53 | 290 | 758 |
| 33M-Beta | cpu | predict rna_classification | 4 × 256 nt | 3.08 | 3.03 | 338 | 748 |
| 33M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 3.48 | 3.35 | 149 | 1,007 |
| 33M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 3.22 | 3.17 | 323 | 756 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 256 nt | 3.85 | 3.29 | 78 | 724 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 1022 nt | 4.00 | 3.92 | 261 | 752 |
| 33M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 5.75 | 5.79 | 296 | 690 |
| 33M-Beta | cuda | embed | 4 × 256 nt | 5.33 | 5.32 | 192 | 1,047 |
| 33M-Beta | cuda | embed | 1 × 1022 nt | 5.17 | 5.25 | 195 | 1,085 |
| 33M-Beta | cuda | predict rna_classification | 4 × 256 nt | 4.87 | 4.70 | 218 | 1,048 |
| 33M-Beta | cuda | predict secondary_structure | 1 × 499 nt | 5.18 | 5.25 | 95 | 1,170 |
| 33M-Beta | cuda | predict molecular_interface | 1 × 1022 nt | 4.97 | 4.91 | 208 | 1,128 |
| 33M-Beta | cuda | atlas SAE 33M16X-T5 | 1 × 256 nt | 4.21 | 3.90 | 66 | 1,420 |
| 33M-Beta | cuda | atlas SAE 33M16X-T5 | 1 × 1022 nt | 4.61 | 4.75 | 215 | 1,492 |
| 33M-Beta | cuda | train | 60 records ≤ 40 nt, 50 epochs | 7.74 | 7.68 | 223 | 1,051 |
| 160M-Beta | cpu | embed | 4 × 256 nt | 5.02 | 5.03 | 204 | 1,283 |
| 160M-Beta | cpu | embed | 1 × 1022 nt | 5.23 | 5.09 | 201 | 1,288 |
| 160M-Beta | cpu | predict rna_classification | 4 × 256 nt | 4.31 | 4.28 | 239 | 1,252 |
| 160M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 4.04 | 4.06 | 123 | 1,503 |
| 160M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 4.65 | 4.40 | 232 | 1,263 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 256 nt | 6.02 | 3.47 | 74 | 1,437 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 1022 nt | 4.40 | 4.35 | 235 | 1,437 |
| 160M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 8.59 | 8.53 | 201 | 1,191 |
| 160M-Beta | cuda | embed | 4 × 256 nt | 5.70 | 5.72 | 179 | 1,250 |
| 160M-Beta | cuda | embed | 1 × 1022 nt | 5.89 | 5.79 | 176 | 1,250 |
| 160M-Beta | cuda | predict rna_classification | 4 × 256 nt | 4.91 | 4.95 | 207 | 1,775 |
| 160M-Beta | cuda | predict secondary_structure | 1 × 499 nt | 5.10 | 5.27 | 95 | 1,775 |
| 160M-Beta | cuda | predict molecular_interface | 1 × 1022 nt | 5.35 | 5.23 | 195 | 1,250 |
| 160M-Beta | cuda | atlas SAE 160M16X-T3 | 1 × 256 nt | 4.42 | 4.15 | 62 | 1,679 |
| 160M-Beta | cuda | atlas SAE 160M16X-T3 | 1 × 1022 nt | 4.76 | 4.74 | 215 | 1,679 |
| 160M-Beta | cuda | train | 60 records ≤ 40 nt, 50 epochs | 8.38 | 8.03 | 213 | 1,250 |

### Backbone forward pass (model loaded once; median of warm repeats)

| Model | Device | dtype | Length (nt) | Batch | Load (s) | First (s) | Warm median (s) | Throughput (nt/s) | Memory (MiB) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | float32 | 64 | 1 | 0.01 | 0.040 | 0.023 | 2,756 | 580 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 64 | 4 | 0.01 | 0.088 | 0.093 | 2,758 | 617 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 1 | 0.01 | 0.102 | 0.096 | 2,667 | 618 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 4 | 0.01 | 0.336 | 0.334 | 3,063 | 748 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 1 | 0.01 | 0.354 | 0.366 | 2,795 | 749 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 4 | 0.01 | 1.460 | 1.451 | 2,817 | 1,044 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 1 | 0.02 | 0.024 | 0.015 | 4,170 | 585 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 4 | 0.02 | 0.051 | 0.049 | 5,198 | 585 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 1 | 0.02 | 0.057 | 0.051 | 5,035 | 585 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 4 | 0.02 | 0.157 | 0.153 | 6,693 | 622 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.02 | 0.164 | 0.164 | 6,246 | 639 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.02 | 0.682 | 0.673 | 6,072 | 784 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cuda | float32 | 64 | 1 | 0.21 | 0.175 | 0.005 | 13,380 | 51 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 64 | 4 | 0.21 | 0.008 | 0.005 | 52,950 | 68 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 256 | 1 | 0.21 | 0.005 | 0.005 | 55,065 | 67 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 256 | 4 | 0.21 | 0.013 | 0.013 | 76,386 | 133 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 1022 | 1 | 0.21 | 0.015 | 0.016 | 65,129 | 133 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 1022 | 4 | 0.21 | 0.065 | 0.066 | 62,319 | 395 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 64 | 1 | 0.20 | 0.207 | 0.005 | 13,860 | 30 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 64 | 4 | 0.20 | 0.005 | 0.005 | 55,820 | 38 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 256 | 1 | 0.20 | 0.005 | 0.004 | 57,716 | 38 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 256 | 4 | 0.20 | 0.005 | 0.004 | 229,677 | 72 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 1022 | 1 | 0.20 | 0.005 | 0.004 | 228,630 | 72 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 1022 | 4 | 0.20 | 0.019 | 0.019 | 214,079 | 202 (CUDA max allocated) |
| 100M-Alpha | cpu | float32 | 64 | 1 | 0.03 | 0.999 | 0.188 | 340 | 943 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 64 | 4 | 0.03 | 0.674 | 0.686 | 373 | 1,041 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 1 | 0.03 | 0.725 | 0.725 | 353 | 1,042 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 4 | 0.03 | 2.252 | 2.270 | 451 | 1,395 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 1 | 0.03 | 2.418 | 2.420 | 422 | 1,403 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 4 | 0.03 | 8.530 | 8.601 | 475 | 2,324 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 1 | 0.22 | 0.076 | 0.065 | 989 | 1,098 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 4 | 0.22 | 0.246 | 0.245 | 1,047 | 1,098 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 1 | 0.22 | 0.258 | 0.245 | 1,044 | 1,098 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 4 | 0.22 | 0.810 | 0.816 | 1,255 | 1,098 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.22 | 0.823 | 0.811 | 1,260 | 1,098 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.22 | 3.159 | 3.156 | 1,295 | 1,490 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cuda | float32 | 64 | 1 | 0.34 | 0.152 | 0.013 | 5,026 | 410 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 64 | 4 | 0.34 | 0.037 | 0.035 | 7,419 | 470 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 256 | 1 | 0.34 | 0.034 | 0.035 | 7,417 | 468 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 256 | 4 | 0.34 | 0.108 | 0.109 | 9,387 | 704 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 1022 | 1 | 0.34 | 0.106 | 0.106 | 9,649 | 702 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 1022 | 4 | 0.34 | 0.413 | 0.415 | 9,851 | 1,638 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 64 | 1 | 0.27 | 0.198 | 0.007 | 9,836 | 209 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 64 | 4 | 0.27 | 0.011 | 0.008 | 31,432 | 240 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 256 | 1 | 0.27 | 0.008 | 0.008 | 31,326 | 239 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 256 | 4 | 0.27 | 0.023 | 0.023 | 43,647 | 356 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 1022 | 1 | 0.27 | 0.024 | 0.024 | 43,316 | 355 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 1022 | 4 | 0.27 | 0.096 | 0.097 | 42,198 | 823 (CUDA max allocated) |
| 33M-Beta | cpu | float32 | 64 | 1 | 0.03 | 0.447 | 0.027 | 2,411 | 667 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 64 | 4 | 0.03 | 0.065 | 0.054 | 4,747 | 688 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 1 | 0.03 | 0.055 | 0.054 | 4,711 | 688 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 4 | 0.03 | 0.240 | 0.235 | 4,356 | 766 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 1 | 0.03 | 0.228 | 0.221 | 4,632 | 766 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 4 | 0.03 | 1.036 | 1.026 | 3,986 | 1,029 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 1 | 0.04 | 0.023 | 0.014 | 4,475 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 4 | 0.04 | 0.032 | 0.025 | 10,320 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 1 | 0.04 | 0.035 | 0.027 | 9,398 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 4 | 0.04 | 0.079 | 0.071 | 14,354 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 1 | 0.04 | 0.078 | 0.071 | 14,358 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 4 | 0.04 | 0.445 | 0.436 | 9,370 | 764 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cuda | float32 | 64 | 1 | 0.24 | 0.157 | 0.003 | 19,918 | 145 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 64 | 4 | 0.24 | 0.004 | 0.004 | 65,432 | 157 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 256 | 1 | 0.24 | 0.004 | 0.004 | 61,964 | 157 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 256 | 4 | 0.24 | 0.012 | 0.012 | 87,627 | 196 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 1022 | 1 | 0.24 | 0.013 | 0.013 | 81,224 | 194 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 1022 | 4 | 0.24 | 0.045 | 0.045 | 90,679 | 351 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 64 | 1 | 0.22 | 0.192 | 0.003 | 18,864 | 76 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 64 | 4 | 0.22 | 0.004 | 0.003 | 76,653 | 83 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 256 | 1 | 0.22 | 0.004 | 0.003 | 82,376 | 83 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 256 | 4 | 0.22 | 0.004 | 0.003 | 305,293 | 102 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 1022 | 1 | 0.22 | 0.004 | 0.004 | 290,360 | 102 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 1022 | 4 | 0.22 | 0.012 | 0.012 | 328,341 | 180 (CUDA max allocated) |
| 160M-Beta | cpu | float32 | 64 | 1 | 0.05 | 2.767 | 0.125 | 512 | 1,150 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 64 | 4 | 0.05 | 0.347 | 0.346 | 741 | 1,186 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 1 | 0.05 | 0.348 | 0.347 | 738 | 1,186 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 4 | 0.05 | 1.158 | 1.218 | 841 | 1,274 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 1 | 0.05 | 1.271 | 1.249 | 818 | 1,274 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 4 | 0.05 | 5.193 | 5.152 | 794 | 1,626 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 1 | 0.15 | 0.074 | 0.062 | 1,024 | 1,435 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 4 | 0.15 | 0.152 | 0.130 | 1,976 | 1,435 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 1 | 0.15 | 0.144 | 0.139 | 1,838 | 1,435 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 4 | 0.15 | 0.423 | 0.404 | 2,533 | 1,435 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 1 | 0.15 | 0.376 | 0.370 | 2,762 | 1,435 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 4 | 0.15 | 1.953 | 1.962 | 2,084 | 1,435 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cuda | float32 | 64 | 1 | 0.43 | 0.150 | 0.010 | 6,435 | 625 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 64 | 4 | 0.43 | 0.020 | 0.023 | 11,340 | 640 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 256 | 1 | 0.43 | 0.023 | 0.023 | 11,342 | 640 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 256 | 4 | 0.43 | 0.065 | 0.067 | 15,333 | 695 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 1022 | 1 | 0.43 | 0.071 | 0.070 | 14,576 | 695 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 1022 | 4 | 0.43 | 0.247 | 0.247 | 16,534 | 915 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 64 | 1 | 0.33 | 0.149 | 0.009 | 6,850 | 316 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 64 | 4 | 0.33 | 0.010 | 0.009 | 28,226 | 324 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 256 | 1 | 0.33 | 0.009 | 0.008 | 30,309 | 324 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 256 | 4 | 0.33 | 0.014 | 0.014 | 71,483 | 350 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 1022 | 1 | 0.33 | 0.016 | 0.017 | 58,896 | 352 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 1022 | 4 | 0.33 | 0.066 | 0.067 | 61,455 | 461 (CUDA max allocated) |
