"""Fixed CPU inference subprocess. No tokenizer import or user-selected paths."""
import json
import math
import sys
sys.path.insert(0, '/opt/datacube-semantic-libs/python')
import numpy as np
import onnxruntime as ort

data = json.load(sys.stdin)
assert isinstance(data, list) and 1 <= len(data) <= 32
options = ort.SessionOptions()
options.intra_op_num_threads = 1
options.inter_op_num_threads = 1
options.enable_cpu_mem_arena = False
options.enable_mem_pattern = False
options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
session = ort.InferenceSession('/opt/datacube-semantic-libs/model/model.onnx',
                               sess_options=options, providers=['CPUExecutionProvider'])
vectors = []
for item in data:
    assert set(item) == {'ids', 'mask', 'types', 'truncated'}
    assert all(isinstance(item[key], list) for key in ['ids', 'mask', 'types'])
    assert 0 < len(item['ids']) <= 128
    assert len(item['ids']) == len(item['mask']) == len(item['types'])
    assert all(type(n) is int and 0 <= n <= 1000000 for n in item['ids'])
    assert all(n in [0, 1] for n in item['mask'] + item['types'])
    feeds = {'input_ids': np.asarray([item['ids']], dtype=np.int64),
             'attention_mask': np.asarray([item['mask']], dtype=np.int64),
             'token_type_ids': np.asarray([item['types']], dtype=np.int64)}
    mask = feeds['attention_mask']
    values = session.run(None, {entry.name: feeds[entry.name] for entry in session.get_inputs()})[0]
    vector = ((values * mask[:, :, None]).sum(axis=1) / np.maximum(mask.sum(axis=1, keepdims=True), 1))[0]
    norm = float(np.linalg.norm(vector))
    assert vector.shape == (384,) and np.isfinite(vector).all() and math.isfinite(norm) and norm > 0
    vectors.append((vector / norm).tolist())
print(json.dumps({'vectors': vectors}, allow_nan=False), flush=True)
