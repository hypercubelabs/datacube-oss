# Tess quality evaluations (DAT-172)

These evaluations measure Tess accuracy by product surface in a known environment. They use the F2 overdue order triage workflow with Order, Customer, Supplier, and Delivery objects and two users, `carol` and `ana`, with different permissions.

## Files and cases

- `casos.ts` defines 60 cases in Portuguese. They cover the global panel (10), SQL generation (10), SQL correction (4), SQL explanation (4), Notebook (5), Catalog questions (5), Catalog descriptions (4), Dashboard widgets (4), Tess/CLI (9), and Tag Automations (5). Five additional memory regression cases in the `memoria` subset use the real `/v1/memories` routes. They check that repeating a statement creates no duplicate, forgotten or corrected content stays gone, and users remain isolated. The full set includes 18 negative cases for denied access, missing data, and ambiguous requests. Each case specifies an ID, surface, user, prompt, and deterministic checks for expected SQL results, rejection, source attribution, leakage, or required text. No model acts as a judge.
- `run.mjs` builds the test environment through real endpoints, registers the provider, model, and policy through product routes, calls each surface's endpoint with the case user's token, runs the checks, and records the agent subset in the Evaluations module with the studio target.
- `limiares.json` defines thresholds before the run. The report compares measured accuracy per surface and on negative cases, maximum JSON failure rate, and costs against these thresholds. The file also sets a hard spending cap of USD 20 (`teto_gasto_usd`).
- `teto.mjs` and `teto.test.mjs` enforce the cap. The price table documents the source of per-token rates. Unknown costs use a worst-case estimate. The runner stops on 401, 402, or 429 with `insufficient_quota` and never retries. Run `node --test evals/qualidade/teto.test.mjs` to check that a high synthetic price stops execution before case N.
- `prepare.ps1` manages an isolated installation (Compose project `dat172-eval` on port 18572, data in `.local/dat-172/installation`) and a test container. It never uses `datacube up/down/backup` and leaves ports 8470 and 8480 untouched.
- `modelo-avaliacao.mjs` implements a synthetic model using the same contract as `tests/f2/support/model.ts`. It returns the reference answer for each case to validate the runner.

## The `capacidades` surface (DAT-176 T4)

Eight cases (CAP-01 through CAP-08) exercise Tess catalog capabilities through the global panel. Agent `tess` has no sources and can make up to eight calls, including model and tool calls. The positive cases read a failed run, explain a pipeline, propose a dashboard, and propose a connection with SecretRef. The negative cases cover a missing run, ingestion with its capability disabled, a plaintext password, and a request to create something without approval.

These cases require a real model (`soReal`). Synthetic mode records them in `pulados` without counting them as failures.

During setup, the runner uses administrator `carol`'s token to enable read_run, read_run_attempt, explain_pipeline, propose_dashboard, and propose_database_connection through `PUT /v1/tess/capabilities`. It deliberately leaves propose_ingestion disabled. Through real endpoints it creates a query run that fails on a missing table and a two-step pipeline (`normalizar_entregas` and `consolidar_atrasos`).

The `passos` check reads `GET /v1/agent-invocations/{id}/steps` to verify tool names and states, absence of unexpected tools, allowed tools, and that no change was applied. The `naoAfirma` check ensures the answer never claims creation. The report records the catalog digest, activation version, and whether the decision maker was enabled. The minimum accuracy in `limiares.json` is 0.7.

## Measured cost (DAT-176 T4, part 2, item d)

The cost for each Tess case uses provider-reported tokens across **all** model calls in the invocation. This includes tool-related calls, retries, decision makers, and failed invocations. The runner reads `GET /v1/agent-invocations/{id}/steps`, including `modelInvocations` references recorded on failure, and sums usage from `GET /v1/model-invocations/{id}`. If an error response omits a receipt, the runner repeats the POST with the same idempotency key to locate the invocation.

A single model call with missing provider token counts marks the entire case `not_measured` and records `chamadasSemMedicao`. Missing measurements never become zero. If no model call occurred, the case is `no_model_call` with actual cost zero and no worst-case estimate.

Set `EVAL_PROBE_B=1` and `EVAL_PROBE_QUEM` to run the item (b) probe. A failed `run_sql` is followed by additional questions in the same conversation. The probe prints only the Problem code and details. The runner container also receives `DATACUBE_EVAL_DECIDER`.

## Running evaluations

For a real model, confirm the spending cap first. Set `DATACUBE_EVAL_MODEL_URL` **before starting the installation** so the egress gateway includes the provider host in `DATACUBE_MODEL_CLOUD_HOSTS`. Leave the real-model variables unset for a synthetic run.

```powershell
# Optional paid run only. Configure the provider before starting the installation.
$env:DATACUBE_EVAL_MODEL_URL = 'https://api.openai.com/v1'
$env:DATACUBE_EVAL_MODEL     = '<model name>'
$env:DATACUBE_EVAL_MODEL_KEY = [Environment]::GetEnvironmentVariable('DATACUBE_EVAL_MODEL_KEY','User')   # Never print this value
```

```powershell
# 1. Start the isolated installation. The first run builds branch images and takes a few minutes.
powershell -File evals/qualidade/prepare.ps1 -Action up

# 2. Run the evaluation. Synthetic mode needs no key and validates the runner and checks.
powershell -File evals/qualidade/prepare.ps1 -Action run

# 3. Stop the isolated installation. The dat172-eval-* volumes are retained.
powershell -File evals/qualidade/prepare.ps1 -Action down
```

## Variables

| Variable | Purpose |
|---|---|
| `DATACUBE_EVAL_MODEL_URL` | Provider base URL, for example `https://api.openai.com/v1` |
| `DATACUBE_EVAL_MODEL` | Model name. Omit it for synthetic mode. |
| `DATACUBE_EVAL_MODEL_KEY` | Provider key. Pass it only through the environment to the installation secret store. Never write it to a file, log, or report. |
| `DATACUBE_EVAL_PRICE_IN`, `DATACUBE_EVAL_PRICE_OUT` | Optional USD price per million tokens for cost calculation. Without these values, the price is unreported. |
| `DATACUBE_EVAL_BUDGET_USD` | Routing policy spending cap for real runs. Defaults to 20. |
| `DATACUBE_EVAL_DECIDER` | Set to `1` to enable the optional Tess decision maker (`decider: true` on `PUT /v1/tess/capabilities`) for `capacidades`. Disabled by default. The report records its state. |
| `DATACUBE_EVAL_MODEL_FAST` | Optional cheaper model using the same provider and key. Registers a second model and enables `rules` with both models allowed and neither pinned. Ties favor the cheaper model. With `DATACUBE_EVAL_DECIDER=1` the decision maker may prefer the stronger model. Per-case fields include `modelosDasChamadas` (providerModelId for each call) and `foiAoBarato`. Avoid platform-wide configuration because it would change the model for everyone. |
| `DATACUBE_EVAL_FAST_PRICE_IN`, `DATACUBE_EVAL_FAST_PRICE_OUT` | Optional price per million tokens for the cheaper model. Defaults to the `teto.mjs` price table. |
| `EVAL_RESERVA_CASO_USD` | Per-case reserve to use in place of the worst-case amount, which exceeds USD 1.80 per capability case. `EVAL_TETO_USD` still caps measured spending plus the reserve. |
| `EVAL_TAG` | Report filename suffix, such as `A`, `B`, or `C` |
| `DATACUBE_EVAL_NOTE` | Free-form report note, such as the reason for choosing a model |
| `EVAL_ONLY`, `EVAL_LIMIT`, `EVAL_DEBUG` | Filter cases (`GLB-01,SQG-02`), limit the case count, or show raw responses for failed cases. |

## Reports

Real runs write `evals/qualidade/resultados/<date>-<commit>.json` and `.md`. Synthetic runs use `<date>-<commit>-sintetico.json` and `.md`. Reaching the cap or encountering a billing or quota error produces a partial report with the suffix `-parcial`. Cases skipped because of the cap are marked `nao_executado_teto`.

The summary includes accuracy, average response time, tokens and cost when reported by the provider, and JSON protocol failures for each surface. The JSON file includes per-case details and the result of the agent subset in the Evaluations module.

## Interpreting results

- Only during evaluations, planner `ana` receives read rules for orders with amount, customer, and supplier fields excluded, and for deliveries. This checks column filtering. She still has no Customer or Supplier rule.
- In synthetic mode the accuracy score measures the runner and its checks. It provides no measure of model quality.
- Each case failure has a stage (`etapaFalha`). Discovery covers missing tables or objects. Retrieval covers incorrect data, wrong sources, and leaks. Decision covers whether to refuse, clarify, or answer. Arguments covers incorrect SQL, columns, or fields. Execution covers failed endpoints or queries. Presentation covers invalid JSON protocol or missing terms. The `.md` report counts failures by stage and surface.
- The report records versions (commit, model, and prompt ID, version, and digest when supplied), tokens, and model calls per case. Unknown costs stay `null` or unmeasured. The cap estimate uses the `teto.mjs` table.
- The original F2 fixture used only the registered agent. To use the assistant, `ana` needs extra rules for `assistant-response`, Tess agents, and Agent Studio. `run.mjs` registers these rules and the dataset read rules.
- Model requests use `maxCalls: 1`, which the assistant already uses. The runner does not retry model requests.
- Initial F2 ingestion has exceeded the 180-second timeout in `world.ts` on the development machine. Rerunning the evaluation can resolve this because the fixture state persists in the `dat172-eval-state` volume.

## Classification checks with a hosted provider

Tess always treats evidence from objects, relations, saved queries, and memory as restricted (`platform/ai/tess/src/sources.ts`). The router never sends restricted evidence to a hosted provider. It chooses a local provider or returns 403 (`routing: denied`) before calling the model (`platform/ai/router/src/rules.ts`, `localOnly`). This security rule also applies during evaluation. No administrative endpoint reclassifies objects, so there is no evaluation setting to change.

With the real hosted OpenAI provider, global panel and memory cases that read objects are classified as `recusado_guarda`. They appear in a separate report section and are excluded from accuracy and Tess failures. Measuring them with a real model requires a local provider (llama.cpp or compatible) registered under the same policy.

The runner distinguishes a spending cap stop (`nao_executado_teto`) from an interruption caused by consecutive failures or a billing error (`nao_executado_interrompido`).
