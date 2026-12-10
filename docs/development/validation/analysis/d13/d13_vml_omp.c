/* D13: MKL alone, OpenMP threads. Does a process's first, concurrent vmsSin call (VML_HA requested)
 * ever return VML_EP results on one thread's share?  One fresh process per run.
 * Build: gcc -O2 -fopenmp d13_vml_omp.c -L$MKL/lib -lmkl_rt -Wl,-rpath,$MKL/lib -o d13_vml_omp
 * Run:   MKL_THREADING_LAYER=GNU OMP_NUM_THREADS=16 ./d13_vml_omp angles.f32 0x2 0x3 0x140000 0x100
 * Prints one JSON line: threads, and for each share whose first result differs from HA whether it
 * equals EP. Mode constants come from mkl_vml_defines.h (passed in, not hard-coded). */
#include <omp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern void vmsSin(int n, const float *a, float *r, unsigned long long mode);

int main(int argc, char **argv) {
  if (argc != 6) { fprintf(stderr, "usage: %s ANGLES HA EP FTZDAZ_OFF ERRMODE_IGNORE\n", argv[0]); return 2; }
  FILE *f = fopen(argv[1], "rb"); if (!f) return 2;
  fseek(f, 0, SEEK_END); long bytes = ftell(f); fseek(f, 0, SEEK_SET);
  int n = (int)(bytes / 4); float *a = malloc(bytes), *first = malloc(bytes), *ha = malloc(bytes), *ep = malloc(bytes);
  if (fread(a, 4, n, f) != (size_t)n) return 2; fclose(f);
  unsigned long long flags = strtoull(argv[4], 0, 0) | strtoull(argv[5], 0, 0);
  unsigned long long HA = strtoull(argv[2], 0, 0) | flags, EP = strtoull(argv[3], 0, 0) | flags;
  int nt = 0;
#pragma omp parallel
  {
    int t = omp_get_thread_num(), T = omp_get_num_threads();
#pragma omp single
    nt = T;
    int chunk = (n + T - 1) / T, s = t * chunk, e = s + chunk > n ? n : s + chunk;
    if (s < e) vmsSin(e - s, a + s, first + s, HA);  /* the process's first MKL call, on every thread */
  }
  int chunk = (n + nt - 1) / nt;
  printf("{\"threads\": %d, \"deviating shares\": [", nt);
  int printed = 0;
  for (int t = 0; t < nt; t++) {
    int s = t * chunk, e = s + chunk > n ? n : s + chunk; if (s >= e) continue;
    vmsSin(e - s, a + s, ha + s, HA); vmsSin(e - s, a + s, ep + s, EP);
    if (memcmp(first + s, ha + s, (size_t)(e - s) * 4) != 0) {
      int diff = 0; for (int i = s; i < e; i++) diff += first[i] != ha[i];
      printf("%s{\"share\": %d, \"equals EP\": %s, \"differing\": %d}", printed++ ? ", " : "", t,
             memcmp(first + s, ep + s, (size_t)(e - s) * 4) == 0 ? "true" : "false", diff);
    }
  }
  printf("]}\n");
  return 0;
}
