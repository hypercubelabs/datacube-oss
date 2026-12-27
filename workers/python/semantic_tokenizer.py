"""Fixed tokenizer subprocess. Exits before the ONNX process is created."""
import json
import sys
sys.path.insert(0, '/opt/datacube-semantic-libs/python')
from tokenizers import Tokenizer

texts = json.load(sys.stdin)
assert isinstance(texts, list) and 1 <= len(texts) <= 32
assert all(isinstance(text, str) and 0 < len(text) <= 512 for text in texts)
tokenizer = Tokenizer.from_file('/opt/datacube-semantic-libs/model/tokenizer.json')
tokenizer.enable_truncation(max_length=128)
result = []
for text in texts:
    value = tokenizer.encode(text)
    assert 0 < len(value.ids) <= 128
    result.append({'ids': value.ids, 'mask': value.attention_mask,
                   'types': value.type_ids, 'truncated': bool(value.overflowing)})
print(json.dumps(result, separators=(',', ':')), flush=True)
