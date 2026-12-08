"""Released RiboLoop SAE identifiers and readout dimensions from their model configs."""

from typing import NamedTuple


class Dictionary(NamedTuple):
    model: str
    stage: str
    revision: str
    backbone_revision: str
    features: int
    heads: int
    calls: int


DICTIONARIES = {
    "RiboLoop-SAE-100M16X-Final": Dictionary(
        "100M-Alpha",
        "Final",
        "9b6365563fcfb4bbd190bb7ced7cfaa77e3ef46b",
        "a7371b39f444dce996940801c5fc9c5b0658c8ce",
        32768,
        32,
        12,
    ),
    "RiboLoop-SAE-10M16X-Final": Dictionary(
        "10M-Alpha",
        "Final",
        "a5e8ac85416e2a18168418c4c8e9246c138b73de",
        "34277cf309f7427a928a642f816e6e9367040cb6",
        10240,
        20,
        12,
    ),
    "RiboLoop-SAE-160M16X-Coda": Dictionary(
        "160M-Beta",
        "Coda",
        "f2ed0c33948b6cca4f038702068e6fba89f359a9",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-160M16X-Prelude": Dictionary(
        "160M-Beta",
        "Prelude",
        "29f3959af88987545c68f59769d955c13a24a17e",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-160M16X-T1": Dictionary(
        "160M-Beta",
        "T1",
        "5e7cbd59069b699e5e3c1ab36b3f7745c210477b",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-160M16X-T2": Dictionary(
        "160M-Beta",
        "T2",
        "118a5506426fbc0642c4d001f43f6d1d9ba3b4fd",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-160M16X-T3": Dictionary(
        "160M-Beta",
        "T3",
        "a3a321d0d5dcf7c0ffcb4014d07933ecebcc6272",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-160M16X-T4": Dictionary(
        "160M-Beta",
        "T4",
        "ea55c6f3838afb1e4bf4d10d3c2a508de9f78bcd",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-160M16X-T5": Dictionary(
        "160M-Beta",
        "T5",
        "ffffe7f81403a12d5c0fc22f633faefe9f2f1484",
        "8f1f8d933296b04e9afc5404c5b99483b61fe2ec",
        20480,
        20,
        32,
    ),
    "RiboLoop-SAE-33M16X-Coda": Dictionary(
        "33M-Beta",
        "Coda",
        "436fde4d08de02762224f158dc2b122091a430b1",
        "027c95a26ab0c7f5b9433fb18f8b841288f2a1c5",
        12288,
        12,
        12,
    ),
    "RiboLoop-SAE-33M16X-T5": Dictionary(
        "33M-Beta",
        "T5",
        "8fcb3cf90a227a00f389f6ae8e6466ff86cb6549",
        "027c95a26ab0c7f5b9433fb18f8b841288f2a1c5",
        12288,
        12,
        12,
    ),
}
