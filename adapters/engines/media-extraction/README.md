# Local document and media runtime (DAT-123)

PDFium extracts embedded PDF text and rasterizes pages that have none. Tesseract recognizes Portuguese and English. whisper.cpp tiny Q5_1 transcribes WAV audio. The fixed-function worker in `workers/python/media_worker.py` accepts no code, URLs, secrets or client-selected paths. Tess persists jobs and segments. The dispatcher retrieves authorized bytes and runs the profile through the restricted proxy.

## Reproduction and installation

`distribution/dispatcher.Dockerfile` builds the bundle in a stage based on the digest-pinned official Whisper image. It compiles revision `d09f61a708f3487afa956ff578e60eae5e7a233c` with GCC 11 for generic x86-64, using one process and disabling AVX, FMA, F16C and SSE4.2. The binary must match SHA-256 `8362d9b1883d954445fac43d767571c64c2436441ce306e63ee73273cf731a89`. The worker excludes the image's original binary because it required a CPU instruction unavailable on the test PC.

`native-lock.json` pins versions and hashes for Tesseract, ELF dependencies and `por` and `eng` language data. `wheels.lock.json` pins PDFium and Pillow by URL and SHA-256. `install_bundle.py` also pins the model revision and hash. The installer rejects byte mismatches, unsafe paths and symbolic links in the bundle. Jobs never download files. Keep the 160 MB of libraries and model weights out of version control. The local `libs` directory is disposable.

The approved bundle contains 236 files with `treeDigest` `sha256:9be67ef3715ff110c865137518a15e758e439033d51304f989fe7e8aa3214658`. `adapter.json` combines that digest with the image. `runtime-init` checks the copy in a dedicated volume. The dispatcher and proxy offer only a verified profile. Set `DATACUBE_MEDIA_LIBS` to an equivalent absolute local directory. In the compact installation, `DATACUBE_WORKER_MEDIA_VOLUME` identifies the verified volume. A mismatch disables only this engine.

Installation and restore fetch the sandbox image by digest. The process runs as user 65534 with no networking, a read-only root filesystem, no capabilities and Docker logging disabled. It has one CPU, 512 MiB without extra swap and a 64 MiB `noexec` tmpfs.

Tess admits one media job at a time on this dispatcher. Media shares its reservation with other sandboxes. The scheduler waits for capacity without consuming attempts, removes only idle executors and reconciles the actual container before releasing its reservation. It checks the restore gate before job claim and publication transactions.

## Formats and failures

| Input or resource | Limit |
|---|---|
| Unencrypted PDF | 20 pages |
| PNG or JPEG | 4 megapixels |
| WAV | Mono PCM16 at 16 kHz, up to 120 seconds |
| Input and extracted text | 16 MiB of input and 512 KiB of text |
| Time | 210 seconds for the sandbox, 45 seconds per OCR page and 170 seconds for speech recognition |

The worker never silently truncates text. It does not convert MP3 or M4A files, and opening a record never starts extraction automatically. Whisper can mark an endpoint in a window padded with silence, so the worker bounds each interval by the actual PCM duration.

`unsupported`, `limit` and `timeout` are terminal failures. Transient failures allow up to three attempts with backoff. The API withholds stderr and local paths and revalidates the current object, property and Volume before returning source text. Check OCR and transcription results against the original.

## Validation

A clean build with the pinned compiler and packages reproduced the full media stage. The binary and bundle matched the approved hashes. Peak memory was 472 MiB with no out-of-memory failure. Isolated speech recognition completed under a 256 MiB limit, peaking at 108 MiB and taking about 20 seconds for 12.406 seconds of synthetic Portuguese speech.

The actual worker successfully processed a text PDF, rasterized PDF, PNG and WAV, with approximate peaks of 40, 124, 85 and 114 MiB respectively. The WAV yielded three segments. The extractor never received the expected phrase. This sample cannot guarantee accuracy or completion time for every supported file.

The [foundation walkthrough](../../../examples/foundation/media/README.md) exercises fictional files through the record view. Permission and integrity tests use a separate PostgreSQL instance. Visual inspection of the installation is a separate check. The worker test covers one component of the distribution build.

Primary sources include [PDFium](https://pypdfium2.readthedocs.io/en/stable/), [Tesseract](https://tesseract-ocr.github.io/tessdoc/), [Whisper](https://github.com/ggml-org/whisper.cpp) and the [pinned model](https://huggingface.co/ggerganov/whisper.cpp/blob/fb5ed9369c26eaf08392504d8446da431e0fffb9/ggml-tiny-q5_1.bin). See `provenance.json` and `sbom.json` for provenance and a partial inventory.

## Document Parsing (AIM-02, equivalent to `ai_parse_document`)

The same worker supports `document-parsing-v1` jobs with input `parse`. Each sandbox handles one `doc.dat` file up to 16 MiB. Supported formats include PDF (embedded text by page with Tesseract OCR on pages without text), PNG and JPEG (OCR), and DOCX.

The result contains elements shaped as `{index, page, type, text, markdown, method}`. Supported types are `page_text`, `ocr_text`, `section_header`, `paragraph`, `list_item` and `table` (Markdown tables). DOCX has no fixed pagination, so `page` is null. The dispatcher calls `documentParsingSandbox` once per file. Each `unsupported`, `limit`, `timeout`, `ocr_unavailable` or `failed` result affects only that file and leaves the batch running.

DOCX uses Python's standard `zipfile` and `xml.etree` libraries with at most 2,000 entries and 8 MiB of XML. Only UTF-8 and ASCII are accepted. Both the text checks and the Expat parser reject DTDs and entities. This requires no new libraries. The bundle's `treeDigest` and `runtimeDigest` stay unchanged. The mounted worker directory supplies the code without rebuilding runtime images.

`sbom.json` already lists PDFium (Apache-2.0/BSD-3), pypdfium2 (Apache-2.0/BSD-3), Pillow (MIT-CMU/HPND), Tesseract (Apache-2.0) and the Python standard library (PSF). Without Tesseract, OCR requests return `ocr_unavailable` (“OCR not available in this installation”). Run `python -I -B workers/python/test_document_parse.py`. The PDF test requires the mounted bundle.

Document Parsing limits OCR to 150 seconds within the sandbox's 210-second cutoff, and text plus Markdown to 384 KiB per file. On reaching a limit, the worker returns elements already read and an `incomplete` field containing either `time budget exceeded` with `fromPage` or `text limit exceeded` with `fromElement`.
