# Cloud model adapter (`nuvem`, DAT-43, A10)

The cloud adapter supports OpenAI and other providers with a **chat completions compatible API**. Administrators register a base URL (`https://.../v1`), the provider's model name and a key. [adapter.json](adapter.json) declares capabilities and limits. The API runs [cloud.ts](../../../platform/ai/router/src/cloud.ts) because its image copies only `platform/`.

## Data sent to a provider

The adapter sends `POST {endpoint}/chat/completions` with `model`, `messages`, `max_tokens`, `stream: false` and, when requested, `temperature` and `seed`. It retrieves the key from the vault for each call and sends it **only** in the `Authorization: Bearer` header. The key stays out of the request body, prompts, logs, traces and database. Tests use synthetic servers on `127.0.0.1` that count connections and bytes. No test calls a live provider.

## Egress policy

- Only HTTPS on port 443 is allowed. Use a listed **hostname**, a simple path such as `/v1` and no IP literal, username, password, query or fragment. The input must not contain `..`, `%` or `\`.
- A hostname must resolve **exclusively** to public addresses. The adapter rejects loopback, private, link-local (including the cloud metadata endpoint 169.254.169.254), multicast, documentation, IPv4-compatible (`::/96`), site-local (`fec0::/10`), NAT64 (`64:ff9b::/96` and `64:ff9b:1::/48`), SIIT (`::ffff:0:0:0/96`), 6to4, Teredo, ORCHID (`2001:10::/28`) and `3fff::/20` addresses. It tries validated addresses in order without resolving the name again, so a DNS change cannot redirect the connection.
- The client rejects redirects (3xx), ignores environment proxy settings and performs no implicit retries.
- The installation **requires** `DATACUBE_MODEL_CLOUD_HOSTS`, a comma-separated list of hosts. A missing or empty list blocks cloud access.
- The final authorization check (`beforeSend`) runs **after connection and before the first request byte**. If the policy has changed, the adapter closes the connection without sending data.

## Measurements

| Field | Source |
|---|---|
| Attempt latency | Router clock, measured on every attempt. |
| Input and output tokens | Response `usage`. Missing values remain null. |
| Cost | `Model` pricing multiplied by provider-reported token counts (`observed`). Missing counts produce `not_measured`. The adapter never estimates costs. |

These tests do not establish Portuguese response quality, market prices or provider latency.

## Limitations

This adapter does not support streaming, tools or images. It sends the output limit as `max_tokens` except for `api.openai.com`, where the configured models require `max_completion_tokens` (see `tokensField` in `chat.ts`). Those models also accept only the default `temperature`. The provider rejects other values. Administrators supply region and retention labels. Datacube does not verify those claims.
