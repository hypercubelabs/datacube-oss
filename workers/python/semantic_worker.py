"""Closed offline embeddings. Tokenizer and ONNX never coexist in memory."""
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import sys

LIBS = Path('/opt/datacube-semantic-libs')
HERE = Path(__file__).resolve().parent


class Refused(Exception):
    pass


def require(value, reason='failed'):
    if not value:
        raise Refused(reason)


def child(name, value, timeout):
    # Fixed scripts, paths and environment; no user code, arguments, network or secrets.
    env = {'PATH': '/usr/local/bin:/usr/bin:/bin', 'TOKENIZERS_PARALLELISM': 'false',
           'OMP_NUM_THREADS': '1', 'OPENBLAS_NUM_THREADS': '1', 'PYTHONDONTWRITEBYTECODE': '1'}
    process = subprocess.Popen([sys.executable, '-I', '-B', str(HERE / name)],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, env=env)
    try:
        output, _ = process.communicate(json.dumps(value).encode(), timeout=timeout)
        require(process.returncode == 0)
        require(len(output) <= 512 * 1024, 'limit')
        return json.loads(output)
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def main():
    stream = sys.stdin.buffer
    header = stream.readline(16)
    require(header.endswith(b'\n') and header[:-1].isdigit())
    size = int(header)
    require(0 < size <= 65536, 'limit')
    raw = stream.read(size)
    require(len(raw) == size)
    job = json.loads(raw)
    require(job.get('v') == 1 and job.get('source') == 'semantic-embedding-v1'
            and job.get('entrypoint') == 'embed')
    require(not job.get('secrets') and not job.get('files')
            and not job.get('inputs') and not job.get('udfs'))
    params = job.get('parameters', {})
    require(set(params) == {'texts', 'purpose', 'modelDigest'})
    lock = json.loads((LIBS / 'model-lock.json').read_text())
    require(params['modelDigest'] == lock['modelDigest'])
    require(params['purpose'] in ['document', 'query'])
    texts = params['texts']
    require(isinstance(texts, list) and 1 <= len(texts) <= 32, 'limit')
    require(all(isinstance(t, str) and 0 < len(t) <= 512 for t in texts), 'limit')
    require(sum(len(t.encode()) for t in texts) <= 32768, 'limit')
    for name, artifact in lock['files'].items():
        require(name in ['model.onnx', 'tokenizer.json'])
        h = hashlib.sha256()
        with (LIBS / 'model' / name).open('rb') as source:
            for block in iter(lambda: source.read(1024 * 1024), b''):
                h.update(block)
        require(h.hexdigest() == artifact['sha256'])
    tokens = child('semantic_tokenizer.py', texts, 20)
    require(isinstance(tokens, list) and len(tokens) == len(texts))
    # communicate() waits for process exit: its native heap is released before ONNX starts.
    result = child('semantic_onnx.py', tokens, 35)
    vectors = result['vectors']
    require(len(vectors) == len(texts))
    for vector in vectors:
        require(len(vector) == 384 and all(type(x) in [int, float] and math.isfinite(x) for x in vector))
        require(abs(sum(x * x for x in vector) - 1) < 0.002)
    return {'vectors': vectors, 'modelDigest': lock['modelDigest'],
            'truncated': [bool(item['truncated']) for item in tokens]}


if __name__ == '__main__':
    try:
        result = main()
    except subprocess.TimeoutExpired:
        result = {'embeddingError': 'timeout'}
    except MemoryError:
        result = {'embeddingError': 'limit'}
    except Refused as error:
        result = {'embeddingError': str(error)}
    except Exception:
        result = {'embeddingError': 'failed'}
    print(json.dumps({'v': 1, 'ok': True, 'result': result}, allow_nan=False), flush=True)
