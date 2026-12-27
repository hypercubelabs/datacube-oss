# Managed local embeddings (DAT-130)

This runtime uses one multilingual model for documents and queries. The chat provider and model have no role in vector generation. Requests cannot specify a model, URL, path, code or credentials. Inference runs without networking, writes only to tmpfs and uses the fixed `semantic-embedding-v1` protocol.

The model is [Xenova/paraphrase-multilingual-MiniLM-L12-v2](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2), revision `2c4055b12046f11709e9df2c122e59ffbdc2f900`, derived from [Sentence Transformers](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2) under Apache-2.0. Lock files pin the weights, tokenizer and eight Linux CPython 3.12 wheels by hash. See `LICENSE-model.txt` for the model license. The bundle includes wheel metadata and licenses. Its SBOM covers pinned artifacts and excludes the image's transitive dependencies.

## Limits and validation

The runtime produces 384-dimensional vectors with attention-masked mean pooling and L2 normalization. Each text has a 128-token limit. The helper reports truncation to its caller, and indexing and querying reject truncated input. The service creates chunks up to 200 characters long and keeps properties with different permissions separate.

The helper accepts up to 32 texts and 32 KiB within 512 MiB and one CPU. Tokenization finishes in one subprocess before the ONNX subprocess starts. Running them sequentially preserved the nine measured cosine similarities and reduced peak memory from 558.8 MiB to 320.1 MiB. The initial check recorded only cosine similarities, so a retrospective comparison of raw tokens or vectors was impossible.

The final helper with hash verification ran within 512 MiB, peaking at 346,968,064 bytes. It produced six finite, normalized vectors and retrieved the expected passage for all three synthetic Portuguese questions. Vector similarity resolved a lexical tie on the first question. Lexical search also answered the other two correctly. This small functional check provides limited evidence about retrieval quality. [physical-proof.json](physical-proof.json) records the image, scripts, pipeline, results and limitations. The test containers were removed.

## Build and distribution

`distribution/dispatcher.Dockerfile` builds the bundle with the pinned Python image. The helper performs no package installation or downloads when accepting jobs. To reproduce the build, specify a new output directory.

```sh
python3 -I install_bundle.py --model model-lock.json --wheels wheels.lock.json \
  --output /path/to/new/semantic-dist \
  --expect sha256:417b5151d1cbae03cde6d641db40e3f8034ee44bbe5f9fd88ea9f1227f737e56
```

The installer checks hashes, rejects unsafe paths and links and verifies the tree digest of regular files. `runtime-init` verifies the bundle and populates a dedicated volume for each version. The dispatcher and proxy enable the profile only when the mounted contents match the approved digest. Executors mount the volume read-only. The CLI already pulls the Python image.

Before claiming a job, the dispatcher reserves 512 MiB from the same physical budget as SQL and media workloads. It leaves active jobs running. Orphaned media and embedding jobs are recovered before new admissions. If container creation or removal has an uncertain outcome, the reservation stays in place until the inventory is empty. Job transactions also check the restore gate. The runtime cannot access the database. Tess stores chunks and vectors and revalidates authorized sources before scoring and returning results.
