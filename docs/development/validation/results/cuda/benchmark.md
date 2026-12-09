Hardware: x86_64, 48 logical CPUs, 251.0 GB, Linux 6.12.115-ql-generic-14-24.
Software: PyTorch 2.9.1+cu128, transformers 4.57.6, provider Python 3.11.18, RiboLoop runtime bd1ad93d, ISD Studio 0.5.0.dev0.
Load average at start 6.8, at end 2.5. Machine otherwise idle at start and end.
Not measured: mps (not available to the provider's PyTorch on this machine).

### Studio jobs (fresh provider process per job, includes model loading)

| Model | Device | Operation | Input | Cold (s) | Warm median (s) | Throughput (nt/s) | Peak worker RSS (MiB) |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | embed | 4 × 256 nt | 3.46 | 3.38 | 303 | 744 |
| 10M-Alpha | cpu | embed | 1 × 1022 nt | 3.40 | 3.43 | 298 | 748 |
| 10M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 3.01 | 3.11 | 329 | 749 |
| 10M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 3.31 | 3.31 | 151 | 914 |
| 10M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 3.10 | 3.18 | 321 | 762 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 256 nt | 3.37 | 3.38 | 76 | 609 |
| 10M-Alpha | cpu | atlas SAE 10M16X-Final | 1 × 1022 nt | 4.28 | 4.22 | 242 | 674 |
| 10M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 5.54 | 5.79 | 296 | 608 |
| 10M-Alpha | cuda | embed | 4 × 256 nt | 3.72 | 3.66 | 280 | 1,073 |
| 10M-Alpha | cuda | embed | 1 × 1022 nt | 3.70 | 3.72 | 274 | 1,074 |
| 10M-Alpha | cuda | predict rna_classification | 4 × 256 nt | 3.28 | 3.34 | 306 | 1,065 |
| 10M-Alpha | cuda | predict secondary_structure | 1 × 499 nt | 3.65 | 3.62 | 138 | 1,211 |
| 10M-Alpha | cuda | predict molecular_interface | 1 × 1022 nt | 3.37 | 3.36 | 305 | 1,108 |
| 10M-Alpha | cuda | atlas SAE 10M16X-Final | 1 × 256 nt | 3.85 | 3.94 | 65 | 1,424 |
| 10M-Alpha | cuda | atlas SAE 10M16X-Final | 1 × 1022 nt | 4.67 | 4.76 | 215 | 1,485 |
| 10M-Alpha | cuda | train | 60 records ≤ 40 nt, 50 epochs | 6.04 | 6.10 | 281 | 1,050 |
| 100M-Alpha | cpu | embed | 4 × 256 nt | 6.23 | 6.39 | 160 | 1,348 |
| 100M-Alpha | cpu | embed | 1 × 1022 nt | 6.45 | 6.40 | 160 | 1,353 |
| 100M-Alpha | cpu | predict rna_classification | 4 × 256 nt | 5.16 | 5.06 | 202 | 1,364 |
| 100M-Alpha | cpu | predict secondary_structure | 1 × 499 nt | 4.42 | 4.48 | 111 | 1,309 |
| 100M-Alpha | cpu | predict molecular_interface | 1 × 1022 nt | 5.37 | 5.26 | 194 | 1,383 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 256 nt | 3.60 | 3.60 | 71 | 1,111 |
| 100M-Alpha | cpu | atlas SAE 100M16X-Final | 1 × 1022 nt | 4.98 | 4.89 | 209 | 1,264 |
| 100M-Alpha | cpu | train | 60 records ≤ 40 nt, 50 epochs | 11.17 | 11.08 | 155 | 1,098 |
| 100M-Alpha | cuda | embed | 4 × 256 nt | 4.93 | 4.81 | 213 | 1,179 |
| 100M-Alpha | cuda | embed | 1 × 1022 nt | 4.77 | 4.78 | 214 | 1,202 |
| 100M-Alpha | cuda | predict rna_classification | 4 × 256 nt | 3.68 | 3.51 | 292 | 1,044 |
| 100M-Alpha | cuda | predict secondary_structure | 1 × 499 nt | 3.78 | 3.76 | 133 | 1,185 |
| 100M-Alpha | cuda | predict molecular_interface | 1 × 1022 nt | 3.73 | 3.56 | 287 | 1,096 |
| 100M-Alpha | cuda | atlas SAE 100M16X-Final | 1 × 256 nt | 4.12 | 4.18 | 61 | 1,629 |
| 100M-Alpha | cuda | atlas SAE 100M16X-Final | 1 × 1022 nt | 5.05 | 4.89 | 209 | 1,710 |
| 100M-Alpha | cuda | train | 60 records ≤ 40 nt, 50 epochs | 6.45 | 6.61 | 260 | 1,053 |
| 33M-Beta | cpu | embed | 4 × 256 nt | 3.61 | 3.44 | 298 | 758 |
| 33M-Beta | cpu | embed | 1 × 1022 nt | 3.51 | 3.47 | 295 | 758 |
| 33M-Beta | cpu | predict rna_classification | 4 × 256 nt | 3.03 | 3.06 | 335 | 748 |
| 33M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 3.29 | 3.29 | 152 | 1,007 |
| 33M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 3.11 | 3.13 | 327 | 755 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 256 nt | 3.84 | 3.19 | 80 | 723 |
| 33M-Beta | cpu | atlas SAE 33M16X-T5 | 1 × 1022 nt | 3.92 | 3.88 | 263 | 750 |
| 33M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 5.72 | 5.56 | 308 | 691 |
| 33M-Beta | cuda | embed | 4 × 256 nt | 3.86 | 3.87 | 264 | 1,048 |
| 33M-Beta | cuda | embed | 1 × 1022 nt | 3.71 | 3.78 | 270 | 1,079 |
| 33M-Beta | cuda | predict rna_classification | 4 × 256 nt | 3.38 | 3.32 | 308 | 1,048 |
| 33M-Beta | cuda | predict secondary_structure | 1 × 499 nt | 4.24 | 3.59 | 139 | 1,191 |
| 33M-Beta | cuda | predict molecular_interface | 1 × 1022 nt | 3.55 | 3.37 | 303 | 1,155 |
| 33M-Beta | cuda | atlas SAE 33M16X-T5 | 1 × 256 nt | 4.00 | 3.94 | 65 | 1,444 |
| 33M-Beta | cuda | atlas SAE 33M16X-T5 | 1 × 1022 nt | 4.60 | 4.63 | 221 | 1,501 |
| 33M-Beta | cuda | train | 60 records ≤ 40 nt, 50 epochs | 6.06 | 6.11 | 281 | 1,050 |
| 160M-Beta | cpu | embed | 4 × 256 nt | 4.89 | 5.02 | 204 | 1,284 |
| 160M-Beta | cpu | embed | 1 × 1022 nt | 5.10 | 5.03 | 203 | 1,287 |
| 160M-Beta | cpu | predict rna_classification | 4 × 256 nt | 4.26 | 4.19 | 244 | 1,253 |
| 160M-Beta | cpu | predict secondary_structure | 1 × 499 nt | 4.10 | 3.98 | 125 | 1,503 |
| 160M-Beta | cpu | predict molecular_interface | 1 × 1022 nt | 4.54 | 4.36 | 234 | 1,261 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 256 nt | 6.07 | 3.37 | 76 | 1,437 |
| 160M-Beta | cpu | atlas SAE 160M16X-T3 | 1 × 1022 nt | 4.45 | 4.31 | 237 | 1,437 |
| 160M-Beta | cpu | train | 60 records ≤ 40 nt, 50 epochs | 8.31 | 8.38 | 205 | 1,188 |
| 160M-Beta | cuda | embed | 4 × 256 nt | 4.45 | 4.32 | 237 | 1,250 |
| 160M-Beta | cuda | embed | 1 × 1022 nt | 4.33 | 4.39 | 233 | 1,250 |
| 160M-Beta | cuda | predict rna_classification | 4 × 256 nt | 3.47 | 3.59 | 285 | 1,774 |
| 160M-Beta | cuda | predict secondary_structure | 1 × 499 nt | 3.77 | 3.78 | 132 | 1,774 |
| 160M-Beta | cuda | predict molecular_interface | 1 × 1022 nt | 3.62 | 3.86 | 265 | 1,250 |
| 160M-Beta | cuda | atlas SAE 160M16X-T3 | 1 × 256 nt | 4.21 | 3.96 | 65 | 1,679 |
| 160M-Beta | cuda | atlas SAE 160M16X-T3 | 1 × 1022 nt | 4.83 | 4.68 | 218 | 1,679 |
| 160M-Beta | cuda | train | 60 records ≤ 40 nt, 50 epochs | 6.34 | 6.51 | 263 | 1,250 |

### Backbone forward pass (model loaded once; median of warm repeats)

| Model | Device | dtype | Length (nt) | Batch | Load (s) | First (s) | Warm median (s) | Throughput (nt/s) | Memory (MiB) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10M-Alpha | cpu | float32 | 64 | 1 | 0.01 | 0.044 | 0.023 | 2,818 | 581 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 64 | 4 | 0.01 | 0.092 | 0.095 | 2,697 | 619 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 1 | 0.01 | 0.091 | 0.093 | 2,740 | 619 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 256 | 4 | 0.01 | 0.342 | 0.343 | 2,990 | 747 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 1 | 0.01 | 0.357 | 0.351 | 2,911 | 747 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | float32 | 1022 | 4 | 0.01 | 1.394 | 1.348 | 3,032 | 1,053 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 1 | 0.02 | 0.023 | 0.015 | 4,180 | 585 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 64 | 4 | 0.02 | 0.048 | 0.044 | 5,761 | 585 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 1 | 0.02 | 0.053 | 0.048 | 5,358 | 585 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 256 | 4 | 0.02 | 0.146 | 0.148 | 6,934 | 623 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.02 | 0.155 | 0.154 | 6,617 | 640 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.02 | 0.663 | 0.669 | 6,115 | 779 (process peak RSS so far (inputs run in increasing size)) |
| 10M-Alpha | cuda | float32 | 64 | 1 | 0.21 | 0.182 | 0.005 | 12,707 | 51 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 64 | 4 | 0.21 | 0.008 | 0.005 | 50,257 | 68 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 256 | 1 | 0.21 | 0.005 | 0.005 | 50,351 | 67 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 256 | 4 | 0.21 | 0.014 | 0.014 | 73,423 | 133 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 1022 | 1 | 0.21 | 0.016 | 0.016 | 63,150 | 133 (CUDA max allocated) |
| 10M-Alpha | cuda | float32 | 1022 | 4 | 0.21 | 0.066 | 0.066 | 61,727 | 395 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 64 | 1 | 0.21 | 0.207 | 0.005 | 13,578 | 30 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 64 | 4 | 0.21 | 0.004 | 0.005 | 51,608 | 38 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 256 | 1 | 0.21 | 0.004 | 0.005 | 55,387 | 38 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 256 | 4 | 0.21 | 0.004 | 0.005 | 213,480 | 72 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 1022 | 1 | 0.21 | 0.004 | 0.005 | 223,856 | 72 (CUDA max allocated) |
| 10M-Alpha | cuda | bfloat16 | 1022 | 4 | 0.21 | 0.019 | 0.019 | 213,069 | 202 (CUDA max allocated) |
| 100M-Alpha | cpu | float32 | 64 | 1 | 0.03 | 0.959 | 0.188 | 340 | 942 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 64 | 4 | 0.03 | 0.647 | 0.661 | 387 | 1,040 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 1 | 0.03 | 0.653 | 0.647 | 396 | 1,040 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 256 | 4 | 0.03 | 2.284 | 2.187 | 468 | 1,394 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 1 | 0.03 | 2.349 | 2.323 | 440 | 1,401 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | float32 | 1022 | 4 | 0.03 | 8.606 | 8.500 | 481 | 2,322 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 1 | 0.16 | 0.077 | 0.064 | 1,000 | 1,100 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 64 | 4 | 0.16 | 0.244 | 0.242 | 1,058 | 1,100 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 1 | 0.16 | 0.256 | 0.255 | 1,005 | 1,100 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 256 | 4 | 0.16 | 0.893 | 0.852 | 1,202 | 1,100 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 1 | 0.16 | 0.842 | 0.853 | 1,199 | 1,100 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cpu | bfloat16 | 1022 | 4 | 0.16 | 3.225 | 3.201 | 1,277 | 1,476 (process peak RSS so far (inputs run in increasing size)) |
| 100M-Alpha | cuda | float32 | 64 | 1 | 0.33 | 0.160 | 0.013 | 5,067 | 410 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 64 | 4 | 0.33 | 0.037 | 0.035 | 7,318 | 470 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 256 | 1 | 0.33 | 0.035 | 0.035 | 7,323 | 468 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 256 | 4 | 0.33 | 0.109 | 0.110 | 9,314 | 704 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 1022 | 1 | 0.33 | 0.107 | 0.107 | 9,537 | 702 (CUDA max allocated) |
| 100M-Alpha | cuda | float32 | 1022 | 4 | 0.33 | 0.417 | 0.420 | 9,731 | 1,638 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 64 | 1 | 0.27 | 0.197 | 0.006 | 9,992 | 209 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 64 | 4 | 0.27 | 0.012 | 0.008 | 31,190 | 240 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 256 | 1 | 0.27 | 0.008 | 0.008 | 31,092 | 239 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 256 | 4 | 0.27 | 0.024 | 0.023 | 43,710 | 356 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 1022 | 1 | 0.27 | 0.024 | 0.024 | 42,983 | 355 (CUDA max allocated) |
| 100M-Alpha | cuda | bfloat16 | 1022 | 4 | 0.27 | 0.098 | 0.098 | 41,643 | 823 (CUDA max allocated) |
| 33M-Beta | cpu | float32 | 64 | 1 | 0.03 | 0.448 | 0.024 | 2,671 | 667 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 64 | 4 | 0.03 | 0.056 | 0.055 | 4,679 | 688 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 1 | 0.03 | 0.055 | 0.056 | 4,598 | 688 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 256 | 4 | 0.03 | 0.230 | 0.248 | 4,125 | 766 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 1 | 0.03 | 0.227 | 0.225 | 4,533 | 766 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | float32 | 1022 | 4 | 0.03 | 0.993 | 1.005 | 4,066 | 1,037 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 1 | 0.05 | 0.022 | 0.014 | 4,501 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 64 | 4 | 0.05 | 0.032 | 0.025 | 10,161 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 1 | 0.05 | 0.033 | 0.026 | 9,690 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 256 | 4 | 0.05 | 0.079 | 0.070 | 14,534 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 1 | 0.05 | 0.078 | 0.074 | 13,849 | 721 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cpu | bfloat16 | 1022 | 4 | 0.05 | 0.413 | 0.441 | 9,272 | 758 (process peak RSS so far (inputs run in increasing size)) |
| 33M-Beta | cuda | float32 | 64 | 1 | 0.25 | 0.142 | 0.003 | 18,776 | 145 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 64 | 4 | 0.25 | 0.004 | 0.004 | 65,419 | 157 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 256 | 1 | 0.25 | 0.004 | 0.004 | 61,137 | 157 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 256 | 4 | 0.25 | 0.012 | 0.012 | 85,013 | 196 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 1022 | 1 | 0.25 | 0.013 | 0.013 | 80,762 | 194 (CUDA max allocated) |
| 33M-Beta | cuda | float32 | 1022 | 4 | 0.25 | 0.045 | 0.046 | 88,303 | 351 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 64 | 1 | 0.23 | 0.181 | 0.003 | 18,582 | 76 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 64 | 4 | 0.23 | 0.003 | 0.003 | 83,057 | 83 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 256 | 1 | 0.23 | 0.004 | 0.003 | 90,414 | 83 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 256 | 4 | 0.23 | 0.004 | 0.003 | 292,624 | 102 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 1022 | 1 | 0.23 | 0.004 | 0.003 | 292,228 | 102 (CUDA max allocated) |
| 33M-Beta | cuda | bfloat16 | 1022 | 4 | 0.23 | 0.012 | 0.012 | 337,785 | 180 (CUDA max allocated) |
| 160M-Beta | cpu | float32 | 64 | 1 | 0.05 | 2.936 | 0.116 | 552 | 1,149 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 64 | 4 | 0.05 | 0.341 | 0.339 | 755 | 1,186 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 1 | 0.05 | 0.347 | 0.342 | 748 | 1,186 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 256 | 4 | 0.05 | 1.170 | 1.138 | 900 | 1,282 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 1 | 0.05 | 1.187 | 1.202 | 850 | 1,282 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | float32 | 1022 | 4 | 0.05 | 5.406 | 5.306 | 770 | 1,639 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 1 | 0.16 | 0.074 | 0.063 | 1,009 | 1,434 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 64 | 4 | 0.16 | 0.136 | 0.131 | 1,957 | 1,434 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 1 | 0.16 | 0.150 | 0.139 | 1,848 | 1,434 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 256 | 4 | 0.16 | 0.466 | 0.456 | 2,246 | 1,434 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 1 | 0.16 | 0.443 | 0.395 | 2,588 | 1,434 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cpu | bfloat16 | 1022 | 4 | 0.16 | 2.162 | 2.209 | 1,850 | 1,434 (process peak RSS so far (inputs run in increasing size)) |
| 160M-Beta | cuda | float32 | 64 | 1 | 0.42 | 0.143 | 0.010 | 6,434 | 625 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 64 | 4 | 0.42 | 0.020 | 0.021 | 12,144 | 640 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 256 | 1 | 0.42 | 0.023 | 0.023 | 11,212 | 640 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 256 | 4 | 0.42 | 0.064 | 0.067 | 15,268 | 695 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 1022 | 1 | 0.42 | 0.072 | 0.071 | 14,433 | 695 (CUDA max allocated) |
| 160M-Beta | cuda | float32 | 1022 | 4 | 0.42 | 0.250 | 0.251 | 16,299 | 915 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 64 | 1 | 0.34 | 0.130 | 0.009 | 7,514 | 316 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 64 | 4 | 0.34 | 0.009 | 0.008 | 32,553 | 324 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 256 | 1 | 0.34 | 0.008 | 0.009 | 27,720 | 324 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 256 | 4 | 0.34 | 0.015 | 0.015 | 70,257 | 350 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 1022 | 1 | 0.34 | 0.018 | 0.017 | 58,694 | 352 (CUDA max allocated) |
| 160M-Beta | cuda | bfloat16 | 1022 | 4 | 0.34 | 0.067 | 0.067 | 60,838 | 461 (CUDA max allocated) |
