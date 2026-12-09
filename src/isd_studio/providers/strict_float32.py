"""Make float32 mean float32 in Studio's provider workers (validation finding D9).

By default PyTorch lets cuDNN run float32 convolutions and recurrent layers in TF32 on
NVIDIA GPUs, which keeps 10 of float32's 23 mantissa bits: the structure and interface
heads then differ from CPU by up to 8.6e-4. A result labelled float32 must be computed at
float32, so every worker that runs a model calls this before it loads one. It changes
nothing on CPU or Apple GPUs.

The workers run in the provider's interpreter in isolated mode (``python -I``), where
Studio's package cannot be imported, so they load this file by its path with
``runpy.run_path``.
"""

from typing import Any


def strict_float32(torch: Any) -> Any:
    """Turn TF32 off for cuDNN and for CUDA matrix multiplication; return ``torch``."""
    torch.backends.cudnn.allow_tf32 = False
    torch.backends.cuda.matmul.allow_tf32 = False
    return torch
