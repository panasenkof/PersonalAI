"""Optional offline CPU experiment. Only synthetic texts from retrieval-fixture.ts."""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
import onnxruntime as rt
from tokenizers import Tokenizer


def checked(name, digest):
    path = Path(sys.argv[1]) / name
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected MiniLM artifact: {name}")
    return str(path)


tokenizer = Tokenizer.from_file(checked("tokenizer.json",
    "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8"))
tokenizer.enable_truncation(max_length=128)
tokenizer.enable_padding(pad_id=1, pad_token="<pad>")
options = rt.SessionOptions()
options.intra_op_num_threads = 3
model = rt.InferenceSession(checked("model_quint8_avx2.onnx",
    "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f"),
    options, providers=["CPUExecutionProvider"])
texts = json.load(sys.stdin)
for start in range(0, len(texts), 32):
    batch = tokenizer.encode_batch(texts[start:start + 32])
    mask = np.array([s.attention_mask for s in batch], dtype=np.int64)
    states, = model.run(None, {
        "input_ids": np.array([s.ids for s in batch], dtype=np.int64),
        "attention_mask": mask,
        "token_type_ids": np.zeros_like(mask),
    })
    pooled = (states * mask[:, :, None].astype(np.float32)).sum(1) / mask.sum(1, keepdims=True)
    if pooled.shape != (len(batch), 384) or not np.isfinite(pooled).all():
        raise ValueError("Invalid embedding")
    sys.stdout.buffer.write(pooled.astype("<f4").tobytes())
