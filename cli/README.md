# @datacube/cli

The Datacube command-line client (`datacube`) follows the naming and behavior of the Databricks CLI. Commands depend only on `@datacube/sdk`. Interactive mode, which starts when you run `datacube` without arguments, also uses Ink and React.

```sh
datacube configure --host https://datacube.example.com   # Prompt for a hidden token, validate it with GET /v1/session, and save it
datacube current-user me
datacube catalogs list
datacube schemas create bruto vendas
datacube volumes create vendas bruto landing
datacube api get /v1/session
datacube help --parity                                   # Show the Databricks command parity map
```

Use `datacube <group> <command> [arguments] [flags]`. Global flags include `-p/--profile`, `-o/--output text|json`, `--debug`, and `--log-level debug|info|warn|error`. Pass a request body with `--json '<json>'` or `--json @file.json`. The CLI exits with 0 on success or 1 on error and reports the server's error message.

## MCP tools

`datacube mcp --profile foundation` exposes nine MCP tools over stdio using the selected CLI profile. They cover catalogs and tables, types and objects, SQL and results, and reading or previewing actions. The server opens no listening port and cannot approve or execute actions. Running SQL saves a query and starts a run, which can consume compute. Cancellation does not erase records or reverse charges. The server allows one active call at a time, limits results to 1 MiB, and never retries automatically.

See the MCP guide in [English](https://datacube.hypercubelabs.xyz/docs/reference/mcp/) or [Brazilian Portuguese](https://datacube.hypercubelabs.xyz/docs/pt-br/reference/mcp/) for Codex and Claude Code configuration and permissions. To use a compiled checkout, build the SDK and CLI with Node.js 24, then run `node /absolute/path/cli/dist/bin.js mcp --profile foundation`.

## Working with Tess

Interactive questions report actual progress over server-sent events (SSE), including context authorization, waiting for the model, response validation, and saving. The complete text appears after confirmation and a fresh access check. Individual tokens are never streamed.

Press Esc to stop waiting and request cancellation from the model. There is no automatic fallback. A message or query may already have been committed, and the provider may still charge for the request. Check the conversation before resending. The next question after an interruption starts a new conversation. Older servers that return JSON work in a single call without replaying the question or fabricating progress updates.

When a response includes `proposals` (DAT-159), interactive mode displays a card. Press Enter to open the approval screen or `d` to review the changes. `tess exec` prints the link. A person decides on the approval screen. The CLI cannot approve or reject a proposal.

### References and commands

Type `/` to open the command palette and filter commands as you type. In a plain-text question, `@prefix` searches for objects, tables or datasets, and notebooks you can access in the current workspace. Use the arrow keys to select a match. Tab or Enter rechecks access and inserts `@[kind:id]` without submitting the question. Esc closes the list.

A reference contains only the ID. It neither attaches content nor grants the agent access to additional datasets. Email addresses, SQL, and command arguments do not open the reference list. Search results are never cached locally.

### Scripts

Run `datacube tess exec "Which orders are overdue?" --agent <id>`. The command writes plain text to stdout and exits with 0 when it receives the message. Errors go to stderr with exit code 1. Use `--output json` for `{agentId,conversationId,message}`. If you omit `--agent`, the CLI uses the only available agent. When several are available, it stops before creating a conversation.

Each invocation starts a new conversation, times out after five minutes, and makes no automatic retries. Exit code 0 confirms receipt of the message. The SQL run may still be in progress. The command opens no terminal UI or browser and writes no history or configuration. Check the conversation before resending a request with an uncertain outcome.

### Resuming conversations

In a terminal, `datacube resume` lists the 20 most recent conversations you can access. Select one with the arrow keys and Enter, or press Esc to cancel. Use `/resume` inside an existing session. With a pipe or `--output json`, the command prints summaries without opening the terminal UI.

Selecting a conversation rechecks access to the agent and history, displays the last 20 messages, and preserves your draft. The next question uses the same conversation ID. Listing and selecting conversations issue only GET requests. Transcripts stay out of local history and interrupted model calls are never replayed. A change to the conversation set or policy invalidates pagination. The resume index covers up to 10,000 of your own records and reports a quota error above that limit.

### Rendering

The footer displays the installation, user, agent, and workspace. Tess responses use standard Markdown and terminal styles for code highlighting. Long tables or narrow layouts switch to a field-by-field display for each row to preserve content. The CLI strips external terminal control sequences, never executes HTML, and never opens links automatically. Color support depends on the terminal. Scripted `tess exec` text and JSON output remain unchanged.

## Profiles and authentication

Store profiles in `~/.datacubecfg` or set `DATACUBE_CONFIG_FILE` to use another path. Sections such as `[DEFAULT]` and `[dev]` contain `host` and `token`. Flags take precedence over `DATACUBE_HOST` and `DATACUBE_TOKEN`, which take precedence over the profile selected with `--profile` or `DATACUBE_CONFIG_PROFILE`.

- `configure` accepts a token through a hidden prompt, `--token-stdin`, or `DATACUBE_TOKEN`. The CLI omits a `--token` flag to keep secrets out of command-line arguments.
- `auth profiles`, `auth describe`, and `auth env` always mask the token as `dcpat.…<last 4>`.

## E1 commands

- `configure`, `auth profiles|describe|env`, `current-user me`
- `api get|post|put|patch|delete`, `version`, `completion bash|zsh|powershell`, `help`
- `catalogs list|get|create|update`, `schemas list|get|create|update`
- `tables list|get|delete|update|update-column|list-dropped|undrop|sample`
- `volumes list|create|read|delete`

## E2 commands

- `jobs list|get|create|delete|reset|update|run-now|list-runs|get-run|cancel-run|get-run-output|pause|resume`. By default, `run-now` waits for completion. Use `--no-wait` or set a deadline such as `--timeout 90s`. A run that finishes in any state other than `succeeded` returns exit code 1. Both `get-run` and `cancel-run` also require the job ID.
- `runs list|get|cancel|get-attempt`
- `sql execute "<sql>" [--query id] [--no-wait] [--timeout]`. SQL must reference a dataset. Supply it with `--json '{"datasets":[...]}'`.
- `queries list|get|create|update|set-tags`, `query-history list`
- `warehouses list|get|create|edit|delete|start|stop`
- `alerts list|get|create|history|pause|resume`

## E3 commands

- `workspace list|get-status|mkdirs|delete|import|export`, `trash list|restore|delete`
- `fs ls|cat|cp|rm|mkdir` uses paths such as `dc:/Volumes/<catalog>/<schema>/<volume>/...`. Copying a local file to a volume with `cp` uploads it in chunks.
- `pipelines list|get|create|update|delete|start-update|stop|list-updates|get-update|list-pipeline-events`
- `dashboards` (alias `lakeview`) supports `list|get|get-published|create|update|trash|publish|create-schedule|list-schedules|delete-schedule`.
- `apps list|get|create|deploy`, `permissions get|set`
- `tokens list|create|delete` reports server rejections for create and delete.
- `service-principals list|get`, `notification-destinations list|get|create|update|delete|test`
- `connections list|get|create|test|list-schemas|list-tables`, `tess-agents list|get|chat`

`jobs get-run|cancel-run|get-run-output` accepts `<run-id> --job-id <job-id>`. The `warehouses start|stop` commands wait for `ready` or `stopped` respectively, with `--no-wait` and `--timeout` available. The complete map lives in `src/parity.ts`.

The CLI converts snake_case keys in `--json` input, including `catalog_name` and `new_settings`, to camelCase. Output with `-o json` uses Datacube API camelCase field names. `configure` requires a token with read access to the `fundacao` family. `volumes create` accepts `MANAGED` and rejects `EXTERNAL`.

## E4 commands

E4 adds verbs to existing E1 through E3 groups and introduces these command groups.

- **Ontology** includes `object-types`, `object-type-groups`, `objects`, `analyses`, `ontology-functions`, `runtimes`, `action-definitions`, `action-proposals`, `approvals`, and `action-invocations`.
- **Collaboration** includes `comments` and `presence`.
- **Governance** includes `data-quality`, `quality-monitors`, `data-classification`, `data-classifiers`, `policies`, `governed-tags`, `functions`, `governance run`, `group-nesting`, `tag-automations`, `tags`, `certification`, `access-request-destinations`, `audit`, `preferences`, and `workspace-settings`.
- **Assets** include `assets`, `datasets`, `activity`, `feedback`, `workspace-files`, `search`, `principals`, `installation`, `backups`, `engines`, `notification-deliveries`, `notebooks`, and `orchestration`.
- **AI** includes `model-providers`, `models`, `routing-policies`, `memories`, `tess`, `conversations`, `tess-assistant`, `connectors`, and `ingestions`.

Use `datacube <group> --help` to list verbs. Protected writes accept `--etag` and `--idempotency-key`. `connections set-password` reads the password only through `--password-stdin`.

`test/coverage.test.ts` runs every registered command against a mock server. It fails if a request violates the OpenAPI contract or coverage drops below 402 of the 436 routes available to tokens.

## Interactive mode

Run `datacube` without arguments in a terminal to open an interactive interface similar to the Claude CLI. Piped input, CI environments (where `CI` is set), and invocations with arguments keep the standard scripting behavior.

### Startup and the Tess cube

The CLI clears the terminal and displays the Tess cube beside three lines, following the Claude Code startup layout. The lines show the name and version, Tess with the agent and workspace, and the user and address. The cube rotates while the CLI checks `GET /v1/session` and lights up when the server responds.

The CLI asks the terminal for its attributes, cell size, and background color at startup. Terminals that support images, including Windows Terminal 1.22 and later, display the cube using sixel graphics. Other terminals use half-block characters. Set `DATACUBE_GRAPHICS=pixel` to disable the image or `DATACUBE_GRAPHICS=sixel` to force it.

The animation follows the brand timing in `fonte/tess-cube.js`. The cube rests when idle. While thinking, it rotates a quarter turn in 0.70 seconds and pauses for 0.45 seconds. When Tess replies, the top lights up and the cube rises. A pulsing outline signals an approval request. Waits longer than 10 seconds show a tesseract. The large cube appears only at startup. The small cube appears on the latest Tess response, during work, and on the proposal card. Earlier replies lose the illustration.

With `NO_COLOR`, `TERM=dumb`, or `DATACUBE_REDUCE_MOTION=1`, the cube stays still and only its color changes.

### Prompt and progress

The `❯` prompt sits between two thin lines. Shortcuts appear below, with the agent and workspace on the right. Your input appears on a light background. While a task runs, a Codex-style status line shows the thinking cube, the current stage with an animated highlight, elapsed time, and `esc to interrupt`. The preceding stage appears beside `└`. Press `?` on an empty line to show shortcuts.

### Signing in

The sign-in screen opens when a profile is missing, a token is rejected, or the installation is unreachable. You can also open it with `/login`.

- **Browser sign-in** follows the `databricks auth login` flow. The CLI reads `/.well-known/openid-configuration` from the installation, opens the OIDC sign-in screen with PKCE for the public `datacube-cli` client, and accepts the callback on an available port on 127.0.0.1. Using that identity, it creates a 90-day personal access token named `Datacube CLI · <computer>`. Only the personal token is saved.
- **Paste a token** into the hidden input field.

You can specify any installation. For a local `datacube up` instance, the CLI checks `/readyz` on `DATACUBE_PORT` or port 8470 and suggests the address. It expands `datacube.example.com` to `https://datacube.example.com`. It writes to the same `~/.datacubecfg` file as `configure`. Each installation can have its own profile, selected with `/profile`.

### Commands and keyboard controls

- **Command palette.** Type `/` to list session commands and all registered CLI commands. Newly registered commands appear automatically. Type to filter, use `↑↓` to select, `Tab` to complete, and `Esc` to close. `Enter` runs a command or completes its name if it requires arguments. Commands use the same `run` function as the binary.
- **Session commands.** Use `/login`, `/profile [<profile>]`, `/logout`, `/agent [<id>]`, `/export csv [<file>]`, `/help`, `/clear`, and `/exit`.
- **SQL.** Lines beginning with `SELECT`, `WITH`, `SHOW`, `DESCRIBE`, `EXPLAIN`, `VALUES`, or `FROM` run as `sql execute`. Results appear in a table with up to 50 rows on screen and 1,000 in `/export csv`.
- **Tess.** All other input goes to the first Tess agent in the workspace or the one selected with `/agent`. The conversation persists between questions. The CLI displays the answer and the SQL used. When Tess proposes an action, the input box shows numbered choices similar to the Codex approval prompt. You can open the approval screen, review all changes, or decide later. A person makes the decision on the approval screen.
- **Keyboard.** Use `↑↓` to browse history. `~/.datacube_history` stores one JSON line per entry and excludes tokens. Override this path with `DATACUBE_HISTORY_FILE`. `Ctrl+L` clears the screen. `Ctrl+C` clears the line. Press it twice with an empty line to exit, or use `Ctrl+D`.

Interactive mode loads [Ink](https://github.com/vadimdemedes/ink) 7 and React 19 (MIT) on demand. The implementation in `src/interactive/` leaves existing commands unchanged. Tests in `test/interactive.test.ts` use ink-testing-library and a mock server.

## Run, test, and build

Run `npm ci` in this directory to install dependencies. It links `@datacube/sdk` to `../sdk`. In development, `bin/register-dev.mjs` resolves `@datacube/sdk` to `../sdk/src/index.ts` because Node.js does not strip types from files inside `node_modules`.

```sh
node bin/datacube.mjs version     # Run from source with Node.js 24, without building
npm run check                     # tsc --noEmit
npm test                          # Unit tests for precedence, token masking, and parity
npm run test:e2e                  # End-to-end tests for E1, E2, and E4
npm run build                     # Build ../sdk first. The package binary is dist/bin.js
```

The end-to-end tests use the real API and disposable PostgreSQL containers in Docker (`dc98-pg`, `dc98-e2-pg`, and `dc98-e4-pg`, each with 256 MiB). E4 uses `DATACUBE_TEST_PG_ADMIN_URL` when set. E2 substitutes a test loop for the worker and engine.

The tests import the platform fixture from `platform/api/test/pg/world.ts` and run the binary as a child process with a temporary `DATACUBE_CONFIG_FILE`. They remove the container even on failure and leave the installation on port 8470 untouched.
