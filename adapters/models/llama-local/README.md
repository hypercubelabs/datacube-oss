# Local llama.cpp model adapter (DAT-43, A10)

The `llama-local` adapter uses the **llama.cpp server** (`llama-server`), which supports chat completions at `/v1/chat/completions`. The model runs inside the installation, either as a Compose service or on the same host. Data stays local. See [adapter.json](adapter.json) for the declaration and [llama.ts](../../../platform/ai/router/src/llama.ts) for the implementation. The API image copies only `platform/`.

## Registration and egress policy

An administrator registers a provider with `kind: local` and the server's base URL, for example `http://llama-local:8080/v1`. The registered model's `providerModelId` must match the identifier the server expects.

- Set `DATACUBE_MODEL_LOCAL_HOSTS` to the exact allowed `host:port` pairs, such as `llama-local:8080`, `127.0.0.1:8080` or `[::1]:8080`. A missing or empty list denies all local destinations. An entry without a port prevents startup. The adapter checks the destination at registration and on every call.
- The hostname must resolve **exclusively** to loopback or private addresses. The adapter rejects public and link-local addresses, including cloud metadata services, even for listed hostnames. If a local service starts resolving to an external address, the prompt stays inside the installation.
- The adapter follows no redirects and uses no proxy. Credentials are optional (`llama-server --api-key`) and use the standard secret vault.
- Only `local` providers can handle restricted data, data context without external context permission, or offline installations (`DATACUBE_MODELS_OFFLINE=true`).

If a cloud provider fails or loses authorization, the router can fall back to a local model. It rechecks policy before trying each candidate.

## Pinned artifacts for a disposable test machine

[runtime-lock.json](runtime-lock.json) records the F0 artifacts from `spikes/routing/runtime-lock.json` (DAT-22) with their sizes and SHA-256 digests. They are Qwen2.5-0.5B-Instruct Q4_K_M (Apache-2.0, 491,400,032 bytes) and llama.cpp b11669 (MIT, 17,851,611 bytes). Model weights stay out of Git and the distribution. F0 demonstrated offline generation with networking disabled. The integration check uses the same artifacts to exercise the adapter against the actual server.

The check used to run as `modelo-local` in `roteador-ia.yml` until the removal of GitHub Actions on November 22, 2026. `prova/baixar.mjs` downloads both artifacts, verifies their sizes and SHA-256 digests, and deletes mismatches. The check starts `llama-server` on `127.0.0.1` and runs `prova/prova.mjs`. Routing rules select the local model for Ask, Explain and Act. Act returns a proposal only. The report records server-provided token counts and router-measured latency without response text.

**Use a disposable machine for this integration check.** The local test (`platform/ai/router/test/unit/prova-local.test.ts`) exercises its logic with a mock server. The first run with an actual server may require adjustments to `llama-server` flags.

## Validation limits

Portuguese response quality, operating cost, production runtime certification and the Compose image for `llama-server` (digest, memory and CPU) remain part of F2 distribution work. Token counts and latency from a disposable runner provide no general performance benchmark.
