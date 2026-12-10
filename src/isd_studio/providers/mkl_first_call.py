"""Make the process's first Intel MKL vector-math call a small single-threaded one (D13).

Where PyTorch uses Intel MKL (its Linux and Windows x86-64 builds), ``sin``, ``cos``,
``exp``, ``log``, ``tanh``, ``sqrt``, ``erf`` and other element-wise functions of float
tensors do not use PyTorch's own kernels. Each thread makes one call into MKL's vector
math library for its share of the tensor, asking for high accuracy; a share is at least
2,048 elements (``aten/src/ATen/cpu/vml.h`` lines 22-23 and 100-157 and
``aten/src/ATen/native/cpu/UnaryOpsKernel.cpp`` lines 722-757, PyTorch v2.9.1).

Validation finding D13, on two Linux Xeon nodes with PyTorch 2.9.1, its bundled MKL
2024.2.0 and 16 threads: when such a call is the process's first use of MKL and runs on
several threads, one thread's share sometimes comes back at MKL's reduced "EP" accuracy,
with errors up to 1.5e-4 where the normal error is at most 2.4e-7. The wrong shares equal
standalone MKL's EP output bit for bit. It happened in about 0.7% of fresh processes. The
RiboLoop Beta checkpoints build their rotary tables with ``cos`` and ``sin`` at the start
of every forward pass, so that is the first MKL call. Later computation in the Beta
models amplifies the error, up to the 0.29 on a peak of 4.23 that failed a release-gate
row in the final validation run. It has failed the gate's own reference process too,
since Studio's workers and the reference each run in a fresh process. It was not seen on
the Mac, whose PyTorch has no MKL (0 of 200 processes). It was observed only on Linux
x86-64; whether other builds that use MKL show it is not known.

What protects is a completed MKL call beforehand. Measured in fresh processes:

- after one small single-threaded call (``sin`` of 1,000 float32 values on the main
  thread), 0 of 1,200 deviated;
- after a parallel ``sin``, 0 of 600;
- after a float32 matrix product, 0 of 600;
- with one thread, 0 of 600;
- after an exact parallel add, which never enters MKL, 5 of 600: no protection.

This guard makes the first of those calls. It is kept under one 2,048-element share, so
PyTorch makes it on the calling thread and the guard call itself cannot be the one that
goes wrong.

Studio's model workers, and the scripts under ``packaging/`` that compute in the
provider's interpreter, call this right after they import PyTorch, before any model code,
on every platform and device: it costs microseconds, and GPU jobs run CPU operations too.
The result is discarded. The workers run in the provider's interpreter in isolated mode
(``python -I``), where Studio's package cannot be imported, so they load this file by its
path with ``runpy.run_path``, as they load ``strict_float32.py``.
"""

from typing import Any

# The measured form. Under the 2,048 elements of one share, so PyTorch makes the call on
# the calling thread and it cannot be the multi-threaded first call that goes wrong.
VALUES = 1000


def mkl_first_call(torch: Any) -> Any:
    """Make one single-threaded MKL vector-math call, discard it, and return ``torch``."""
    torch.sin(torch.arange(VALUES, dtype=torch.float32, device="cpu"))
    return torch
