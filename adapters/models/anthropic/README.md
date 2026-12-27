# Anthropic model adapter (DAT-176, T4)

The `anthropic` adapter uses Anthropic's native Messages API. It sends `system` separately and declares `tools` with `input_schema`. Responses can contain `tool_use` blocks. Streaming uses `message_start`, `content_block_*`, `message_delta` and `message_stop` events. See [adapter.json](adapter.json) for the declaration and [anthropic.ts](../../../platform/ai/router/src/anthropic.ts) for the implementation.

- The provider retains `kind: hosted`. The cloud transport selects the native protocol for the registered destination `api.anthropic.com`. Other destinations use chat completions.
- The adapter shares the cloud egress policy and secret vault. It requires HTTPS, port 443, a hostname in `DATACUBE_MODEL_CLOUD_HOSTS` and a public address. Redirects are forbidden. The adapter retrieves the key from the vault for each call and sends it **only** in the `x-api-key` header.
- Streaming tool calls accumulate JSON fragments until the call completes. The adapter rejects responses that end before `message_stop`, incomplete JSON and error events.
- **Validation used canary servers only** (`platform/ai/router/test/unit/tools.test.ts`). The test installation had no Anthropic key and made no live provider calls.
