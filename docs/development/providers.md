# Scientific providers

A provider advertises an operation by including its handler in a mapping. A client can inspect the keys to decide which actions to display and use `dispatch` to execute one. The same contract is available to the desktop runtime and Python callers. The current vocabulary is `predict`, `embed`, `interpret`, `train` and `evaluate`. Studio reserves `generate` and `intervene` for future releases.

## Sequence example

This example provider exposes a one-dimensional sequence representation. Its value is the exact sequence length. Run the example with the Studio Python package installed.

```python
from isd_studio.core.provider import Provider, RunRequest, RunResult, dispatch


def length_embedding(request: RunRequest) -> RunResult:
    sequence = request["inputs"]["sequence"]
    if not isinstance(sequence, str):
        raise TypeError("sequence must be a string")
    return {
        "outputs": {"id": request["inputs"]["id"], "vector": [len(sequence)]},
        "model_id": "example/sequence-length",
        "model_revision": "1",
        "data_source": request["data_source"],
        "parameters": request["parameters"],
    }


provider: Provider = {"embed": length_embedding}
request: RunRequest = {
    "inputs": {"id": "s1", "sequence": "ABCD"},
    "data_source": "typed example",
    "parameters": {},
}

assert list(provider) == ["embed"]
result = dispatch(provider, "embed", request)
assert result["outputs"] == {"id": "s1", "vector": [4]}
```

Calling `dispatch(provider, "predict", request)` raises `UnsupportedCapability`. An advertised handler reports its own input or execution errors. Each provider documents the required inputs, units, output shapes and task-specific settings of its handlers. Sequence alphabets, context windows and model loading belong in the provider implementation.

## Inputs, results and evidence

`RunRequest` carries operation-specific `inputs`, their `data_source` and requested `parameters`. `RunResult` carries the provider's `outputs`, `model_id`, resolved `model_revision`, `data_source` and effective `parameters`. Include `evaluation_protocol` for evaluation and for results that report evaluation evidence. Containers are ordinary JSON-compatible dictionaries and lists. A large tensor, dataset or trained artifact can be represented by a local reference with its dimensions or units where relevant.

The examples below illustrate payloads for an independent toy classifier. They describe data shapes; only the length embedding above runs in this example.

| Capability | Example input fields | Example output fields |
| --- | --- | --- |
| `predict` | `{"id":"s1","sequence":"ABCD"}` | `{"id":"s1","scores":[{"label":"short","score":0.8},{"label":"long","score":0.2}]}` |
| `embed` | `{"id":"s1","sequence":"ABCD"}` | `{"id":"s1","vector":[4]}` |
| `interpret` | `{"id":"s1","vector":[4],"feature":"length"}` | `{"feature":"length","evidence":[{"id":"s1","value":4,"unit":"symbols"}]}` |
| `train` | `{"dataset":"example.jsonl","split":"train","label_field":"class"}` | `{"head":"probe.json","train_count":20}` |
| `evaluate` | `{"head":"probe.json","dataset":"example.jsonl","split":"test"}` | `{"metric":"accuracy","value":0.75,"correct":3,"total":4}` |

For the toy evaluation, `data_source` identifies the example dataset, `parameters` records the split selection and `evaluation_protocol` identifies the fixed held-out test split and accuracy definition. A real checkpoint and head have separate identities. Record the backbone in `model_id` and `model_revision`, and the selected head and its revision in `parameters`. Carry sample IDs through representations, predictions and evidence so that exports can be matched to their inputs.
