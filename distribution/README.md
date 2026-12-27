# Compact installation (DAT-53 / DAT-55)

On Windows, open `distribution/Datacube.vbs`. The installer runs without a terminal and opens the Datacube page once it is ready. If installation fails, a Datacube dialog appears and the installer keeps diagnostics in the installation folder. Opening a healthy, unchanged installation again launches the browser. Updates run `doctor` again and never bypass resource checks silently.

One command starts the compact profile on a single computer. It includes the API, PostgreSQL, Polaris (the Iceberg catalog), SeaweedFS (S3), an OpenTelemetry collector, the gateway and the Tess egress proxy. The host needs Docker and Docker Compose. The CLI uses `sh` on Linux, macOS and WSL, or `.cmd` and the bundled PowerShell on Windows. You can run it without installing Node.js on the host.

The PostgreSQL image is pinned by digest to `pgvector/pgvector` with PostgreSQL 18.4 and pgvector 0.8.2 (DAT-198). It keeps major version 18 and mounts `pgdata` at `/var/lib/postgresql`. Backup and restore use the same image. The additive migration `tess/0044_pgvector_probe.sql` enables `vector` and creates a single internal probe table with HNSW and FORCE RLS. Tess memory and search stay unchanged. Once you create `vector` objects, keep using an image with the extension installed for both the database and any restore target.

```sh
./distribution/cli/datacube.sh doctor     # Linux, macOS, WSL
.\distribution\cli\datacube.cmd doctor    # Windows
```

| Command | Behavior |
|---|---|
| `doctor` | Checks available RAM, VM memory, disk space, port availability and Compose. Allow at least 2,320 MiB of free RAM, preferably 3,712 MiB, and 6,144 MiB for the VM. The base profile includes 128 MiB for the Git egress proxy. The calculation uses the measured F2 peak of 1,472 MiB and a 384 MiB renderer allowance with factors of 1.25 and 2. Enabling Apps adds the reservation described below. The check reports shortages even when services are already running and leaves Docker and WSL settings unchanged. |
| `setup` / `launch` | Prepares the installation and opens the local browser. Create the first administrator in the Datacube form, which uses a secret valid for 10 minutes to link the browser to the installer. The terminal never asks for the password. On Windows, `launch` reopens an identical, healthy installation without rebuilding services. |
| `admin` | Opens the Datacube sign-in URL in a browser on this computer. PKCE, state and nonce are valid for 120 seconds. The first user association is atomic. The command never prints a token. Use `--token-stdin` for automation. |
| `up [--force]` | Runs `doctor`, generates secrets on first use, builds the API, dispatcher, gateway and egress proxy, and installs the Python and DuckDB runtimes and compact pools. Starts PostgreSQL, runs migrations, enables the application login and creates the Polaris database (`bootstrap`). Initializes the Polaris realm once (`polaris-bootstrap`), starts the remaining services (`up -d --wait`), creates the catalog and publisher credential (`storage-init`), waits for `/readyz` and prints the URL. Subsequent runs preserve secrets, identities and infrastructure records. `--force` bypasses low RAM, VM memory and disk space warnings only. It cannot override an occupied port or an outdated Compose version. |
| `down` | Stops and removes the containers. Data stays in the volumes. |
| `status` | Shows service state, health and memory usage. Metadata at `/v1/installation` requires authentication and is unavailable to the anonymous CLI probe. |
| `logs [-f] [service]` | Displays service logs. |
| `purge --yes` | Deletes containers, data volumes and secret files the CLI created. Stops if `down` fails and removes only recognized files. It rejects a nonempty folder unless it contains `installation.json` or `secrets/pg_superuser_password`. **Keeps the deletion ledger volume** (see Backup and restore). On a restored installation, it also removes the reconciliation report and empty directories created by restore. You can repeat the command. |
| `backup` | Suspends writes, makes a cold copy, verifies the copy and creates a data package and a **separate** key file (see Backup and restore). |
| `restore <backup>` | Restores to an **isolated** Compose project and blocks traffic until it has replayed the deletion ledger and reconciled the logical and physical catalogs. |
| `gate f1 --lite \| --suite [--report-dir DIR] [--keep] [--skip-c] [--force]` | Runs the F1 gate (DAT-37) against the current installation. `--lite` takes about 15 minutes and checks read access, worker termination and an isolated backup, delete, modify and restore cycle. `--suite` runs the full CI acceptance suite (`tests/f1`). During the run the API uses a test token issuer. The gate restores the API and removes its test resources even on failure or interruption. Exit codes are 0 for success, 1 for failure and 3 for a partial run that skipped backup. See `ci/portao/relatorio.mjs`. Use `gate f1 --clean` to clean up after an interrupted run. |
| `ledger-export [--out FILE]` | Exports the deletion ledger to a volume outside the backup. Both `backup` and `restore` do this automatically. `--out` also writes a copy outside Docker with a dated `FILE.meta.json`. Store these files **with the keys**. |

The CLI uses `DATACUBE_HOME` (default `<repo>/.datacube`, excluded from Git), `DATACUBE_PROJECT` (default `datacube`), `DATACUBE_PORT` (default `8470`) and `DATACUBE_READY_TIMEOUT` (default 90 seconds). For tests, point `DATACUBE_DOCTOR_FACTS` to a file of `name=value` pairs to substitute those values for live measurements.

### Access from another device

By default, Datacube listens only on `http://127.0.0.1:<port>` on this computer. To use a home network name, LAN address or Tailscale address, create `$DATACUBE_HOME/endereco.env` with the following settings.

```
DATACUBE_PUBLIC_URL=http://datacube.casa.exemplo:8470
DATACUBE_BIND=0.0.0.0
```

Run `up` or use `datacube address http://datacube.casa.exemplo:8470` with the installed CLI. Sign-in, the session cookie, the identity issuer (Dex), the SQL address and notification links all use this one address. The page still loads on `127.0.0.1`, but login there fails. `DATACUBE_BIND` specifies the listening interface. It defaults to `0.0.0.0` with a custom address and `127.0.0.1` otherwise. Use a lowercase hostname that resolves to this computer through local DNS or Tailscale. HTTP carries sessions in plaintext. Use it only on a trusted network such as your home network or Tailscale, or put an HTTPS endpoint in front of Datacube.

Hosted Apps use `app-<id>.localhost` origins available only on this computer. With a custom address, Apps run without isolated origins. To return to the default, delete the file and run `up`. Sessions at the previous address require a new login. Environment variables with the same names override the file for one invocation.

### Shared pool capacity (DAT-366)

The default installation allows 512 MiB and two concurrent runs. Installer-managed pools, including the external database pool, start on demand and stop automatically. `compact-duckdb` stays ready until another pool needs its capacity. When a run needs a stopped pool and idle pools occupy all available capacity, the run queues and the idle pools stop. If the other pools are busy, the interface reports the capacity limit. To increase it, set matching values in `api`, `dispatcher` and `socket-proxy`.

### Idle executors (DAT-142)

`DATACUBE_COMPUTE_IDLE_SECONDS` sets how long the dispatcher keeps a fresh executor ready after the last use of a compute pool. The default is 300 seconds (five minutes). Set it to 0 for immediate shutdown. Keeping an executor ready saves startup time on the next workload. When the timeout expires, the executor shuts down and releases memory. Stopping the dispatcher shuts down all executors.

Each executor runs **one job** and is then discarded. Only a fresh executor can stay on standby, preserving isolation across runs, identities and workspaces. The pool's `min_processes` setting still applies and accepts 0. `DATACUBE_PROCESS_TICK_MS` sets the reconciliation interval for executors (default 500 ms).

## Install without a source checkout (F4, DAT-189 through DAT-194)

Once a release manifest is available, the [install/](install/) scripts can install the `datacube` command. Until then, follow the source installation instructions above.

### Install and run a package

On macOS or Linux, run `sh distribution/install/install.sh`. On Windows, run `.\distribution\install\install.ps1` in PowerShell. The scripts install everything under `~/.datacube` without administrator privileges. They add the launcher (`bin/datacube` or `bin\datacube.cmd`) to your user PATH. The installation includes a single-file CLI (`cli/datacube.mjs`) and its own Node.js 24 runtime (`runtime/`), downloaded from nodejs.org and checked against `SHASUMS256.txt`.

Running `datacube` without a profile or local installation offers two choices. Install locally or connect to an existing Datacube instance. A local installation checks Docker, memory, disk space and the port, downloads the package, shows progress and opens the first administrator form in a browser. The password stays out of the terminal. The CLI then signs in through the browser and opens a Tess conversation. See `cli/src/installer/`.

Under `~/.datacube`, `releases/<version>/` contains the unpacked package. The installer keeps the previous version for rollback. `home/` is `DATACUBE_HOME` and holds secrets, `installation.json` and backups. Logs go to `logs/`. `state.json` records the version, port and project.

| Command | Behavior |
|---|---|
| `datacube install [--port N] [--project name] [--yes]` | Installs Datacube. Select another Compose project with `--project` or `DATACUBE_PROJECT` to install alongside an existing deployment without changing it. |
| `datacube update` | Updates the CLI, its Node.js runtime (verified against `SHASUMS256.txt` from nodejs.org) and Datacube. Takes a backup first and reverts to the previous version if `up` fails. **Settings → Advanced → Datacube → Update** runs this same command. |
| `datacube update --auto on\|off` | Toggles automatic CLI and Node.js updates at launch. Defaults to off. Updating Datacube itself always requires confirmation. |
| `datacube start`, `stop`, `status`, `doctor` | Starts or stops the installation, reports status or checks local resources. |
| `datacube uninstall [--delete-data]` | Removes the installation. Use `--delete-data` to remove the data too. |

The launcher reports new versions once a day.

### Build and publish a release

`release/bundle.mjs` creates `datacube-<version>.tar.gz` without source code. It bundles `distribution/` (CLI, Compose, lock and profile), `connectors/database/compose.yaml` and `distribution/release.json` with Datacube and third-party images pinned by digest. When `release.json` is present, `datacube.sh` and `datacube.ps1` skip local builds, fetch the images with `release.sh` or `release.ps1`, assign the local tags Compose expects (such as `datacube-api:local`) and reject development mode. Set `DATACUBE_PROGRESS=1` to print the `::datacube-progress::` markers that the CLI displays. With `DATACUBE_NO_BROWSER=1` the scripts leave the browser to the CLI, which reads the administrator setup link from the secrets file without printing it.

From a clean checkout with write access to the target registry, run `node distribution/release/publish.mjs --version X.Y.Z --registry REGISTRY/ORGANIZATION`. This uploads the images and writes release artifacts to `dist-release/`. Make the images available and host the package, CLI and optional installers on your chosen server. Publish `manifest.json` last.

### Windows Setup

`DatacubeSetup-X.Y.Z.exe` is an NSIS installer. It shows a welcome screen and license, checks the computer and offers to install Docker Desktop through winget with explicit confirmation. Choose the folder, address and whether to start with Windows. The installer shows progress, opens a browser at the end and creates a Start menu shortcut. It installs for the current user in the same location as `install.ps1`. Uninstall it from **Settings → Apps**, where you can choose whether to delete the data.

The installer delegates to `datacube setup check` (one line per check), `datacube setup install --progress-file` (installation and progress reporting) and `datacube open` (the shortcut starts Datacube if needed and opens the browser). Source is in [setup/](setup/). Run `node distribution/setup/build.mjs --version X.Y.Z` to build the `.exe` using `makensis`. Install NSIS with `apt install nsis` on Linux or `winget install NSIS.NSIS` on Windows. `publish.mjs` also builds the installer when `makensis` is available. The package is unsigned. Windows SmartScreen displays a warning with **More info → Run anyway**.

### Datacube for Mac (Apple silicon)

Open `Datacube-X.Y.Z-mac-arm64.dmg` (built on a Mac) or the `.zip` archive (built on any platform). Drag `Datacube.app` and the bundled uninstaller, `Desinstalar Datacube.app`, into Applications.

On first launch, the app installs Node.js and the CLI in `~/.datacube`, the location used by `install.sh`. The CLI option configures the `datacube` command for your next Terminal session. The app opens **Setup in the browser** (`datacube setup window`). The steps match Windows Setup. Review the welcome screen and license, check the Mac, use the Docker Desktop link and start button if needed, and set the port and private server access key where applicable. After the progress bar completes, use the button to create the first administrator. Setup listens only on `127.0.0.1` at a random path and uses the same functions as `setup check` and `setup install`. On subsequent launches the app starts Docker Desktop if necessary and runs `datacube open`.

Source is in [setup/macos/](setup/macos/). Run `node distribution/setup/macos/build.mjs --version X.Y.Z` to build the app, the `.zip` and, on macOS, the `.dmg` using `hdiutil`. `publish.mjs` builds these artifacts too. Logs go to `~/.datacube/logs/app.log`. Builds without an Apple developer account lack a signature and notarization. macOS blocks the first launch and offers **System Settings → Privacy & Security → Open Anyway**.

The uninstaller asks for confirmation, stops the services and removes the CLI and apps. It preserves data and backups for reinstallation.

To build installation media for a specific version, use `distribution/setup/macos/build.mjs --version X.Y.Z --media DIR`. The directory holds the manifest and its `tar.gz` with a SHA-256 checksum. The service package can include `distribution/images.tar` created with `docker image save` using the references in `release.json`. The installer verifies the hash and imports missing images into local Docker. On a Mac, `--dmg-only` builds only the disk image.

#### Resources under emulation

The compact profile uses `linux/amd64` images. On Apple silicon, Docker Desktop runs them under Rosetta, which uses more memory and takes longer. When Docker reports `arm64`, `datacube.sh` appends `home/compose-emulacao.yaml` to the Compose file list. This override applies the following adjustments.

- Container memory limits triple, with a minimum of 384 MiB. CPU limits quadruple within a range of one to two CPUs.
- Health check timeouts increase fivefold (minimum 15 seconds), `start_period` triples (minimum 60 seconds) and retries double (minimum 12).
- The Iceberg adapter's process limit rises from 256 MiB to **512 MiB** (`DATACUBE_ADAPTER_MEMORY_BYTES=536870912`) so it can start under Rosetta. Two such processes fit within the emulated dispatcher's **1,152 MiB** container limit. Native AMD64 retains the 256 MiB adapter limit and the 384 MiB dispatcher limit.

Without the container overrides, `runtime-register` exits with code 137 at 128 MiB without a diagnostic, and health checks flag `egress-notifications` as unhealthy at 0.25 CPU with a three-second timeout. For older packages lacking emulation adjustments, the CLI applies compatibility overrides to the local package copy (see `cli/src/installer/emulation.ts`).

### Package source

The default address is `https://datacube.hypercubelabs.xyz/releases`. The client sends no credentials to this address. To use a mirror, set `DATACUBE_RELEASES_URL` before installing and updating. The `github:owner/repository` source accepts a read token supplied explicitly through `DATACUBE_RELEASES_TOKEN` or requested by the terminal installer. Give it the minimum scope required. Saved tokens remain bound to the configured source.

## First F2 installation

Open `distribution/Datacube.vbs` on Windows or run `datacube setup` from the CLI. Register the first administrator in the browser linked to the installer, then sign in with your email address and password. An existing installation preserves the account, password, subject, policies, ID, data and signing keys.

Save the recovery key shown after sign-in. **Forgot password?** uses it to change the password and issues a new key. Recovery does not send email. The installation has no demo identity or dataset. The identity service runs behind the Datacube pages at `/auth/identity`. The HttpOnly backend-for-frontend (BFF) session and PKCE keep tokens out of the single-page app (SPA). See ADR-25.

To use **Connect to Tess**, allow `tess.hypercubelabs.xyz` in `$DATACUBE_HOME/model-cloud-hosts` (comma-separated hostnames) and run `up`. `DATACUBE_MODEL_CLOUD_HOSTS` overrides the file. The authorization callback uses the installation origin, with HTTPS on a server or HTTP on loopback. The administrator selects an organization in Tess. The workspace vault stores the connection key.

To use a **local model** with llama.cpp, run the server in a container. Attach it to the installation network with `docker network connect datacube_model_egress llama-local`, replacing `datacube` with your project name. Write `llama-local:8080` to `$DATACUBE_HOME/model-local-hosts` (comma-separated `host:port` entries) and run `up`. `DATACUBE_MODEL_LOCAL_HOSTS` overrides the file. An empty value denies all local destinations. Register the provider under **AI Gateway → Providers → Local model**.

Set `DATACUBE_MODEL_CLOUD_HOSTS` to exact, comma-separated hostnames before `up`. An empty list denies all cloud egress. The proxy accepts CONNECT on port 443, rejects private or mixed DNS results and pins the public IP. TLS terminates at the API and provider. The API itself has no direct internet access. Workers use `network=none`. Only the isolated proxy on the executor network has access to the Docker socket, with no published port.

Administrative grants cover queries, connectors, ingestion, runtime reads and pipeline publishing without column wildcards. `datacube policy` accepts a v1 JSON rule on stdin and prints a Datacube login URL. It requires admin membership and the default workspace, and records publication in the audit log. Run `cat regra.json | ./distribution/cli/datacube.sh policy` or, on Windows, `Get-Content -Raw regra.json | .\distribution\cli\datacube.cmd policy`. For automation, `--token-stdin` accepts `{token,rule}`.

The release candidate combines DAT-38/39 with the DAT-46 production UI. The gateway image includes the production entry build, styles, branding and fonts. It excludes the demo, QA and vendor trees. `/auth/callback` goes to the BFF. The SPA serves `/auth/setup` and `/auth/recovery`, while `POST /auth/setup/account` creates the linked account. The API handles `/v1` and health checks. The identity service handles `/auth/identity`. Local validation should cover an integrated upload and SQL query, as well as the Python adapter under its native 256 MiB limit.

After stopping the identity provider, backup places Dex SQLite data and configuration, private legacy credentials and mTLS pairs **in the key file**, separate from the regular data package. Restore requires the original keys. A single gate blocks the API, dispatcher and projection until reconciliation completes. F1 backups require a separate migration. See ADR-24.

## Optional compute in the compact installation

Create `compute.env` in `DATACUBE_HOME` using UTF-8 without a BOM. The supported keys are `DATACUBE_APPS` and `DATACUBE_LAKEBASE` (`on` or `off`), and `DATACUBE_LAKEBASE_PORT` (a decimal port distinct from the application port).

```dotenv
DATACUBE_APPS=on
DATACUBE_LAKEBASE=on
# DATACUBE_LAKEBASE_PORT=8473
```

Installation commands reread the file each time. Each key in the file overrides its corresponding process variable. The parser rejects unknown keys, duplicates, invalid values and shell content without printing values. Keep credentials out of this file. Without a file, the process options still apply and default to `off`. Updates preserve the saved configuration.

### Apps

The profile allows one App with 256 MiB and one CPU, matching the Python adapter minimum. Apps add this reservation to the 512 MiB worker budget without changing worker quotas or parallelism. With Apps enabled, the plan uses the full 6,400 MiB declared limit. `doctor` requires a 6,400 MiB VM and at least 2,640 MiB of free RAM, preferably 4,224 MiB. The CLI leaves Docker and WSL settings untouched. Disabling Apps removes the additional reservation.

Run `up` after configuring Apps. In development mode, `dev atualizar` detects the change and runs a full `up`, preparing and checking the runtime before reopening services. The applied configuration record preserves the option for subsequent updates. First activation uses the current installation without requiring a PR branch or a separate installation. To disable Apps, stop them before setting `off` or deleting the file. If an App container is still running, `up` stops the operation and leaves the container intact. Use `down` to stop the entire installation.

### Managed Datacube Database

`DATACUBE_LAKEBASE=on` provisions a separate PostgreSQL 18 instance with its own internal volume and network, 256 MiB of memory and one CPU. The API uses a non-superuser role with CREATEDB, CREATEROLE and pg_signal_backend. The installer writes the administrative URL to a private file outside `compute.env`. It preserves existing credentials and the identity marker. Setup stops if a key is missing or an existing volume lacks its marker. The main Datacube database remains separate.

#### Connection metrics

The managed bootstrap installs a monitoring function that returns only client connection counts by state for a Datacube Database owned by the calling role. Only the administrative Datacube Database role can use the function. On external servers, clients with unknown states appear as unclassified. When PostgreSQL hides a backend's type, the client connection sample is unavailable.

While the installation scheduler runs, active projects in the ready state get a sample every five minutes, subject to queue capacity. Datacube stores only aggregates for seven days. Suspension and read failures leave gaps. Removing a project deletes its samples. The history API requires **Can manage** and offers one-hour, one-day and seven-day windows.

#### Network and role access

PostgreSQL publishes no port. A 128 MiB sidecar handles WAL archiving and point-in-time recovery without network access. A 64 MiB TCP forwarder listens only on `127.0.0.1`. Its default port is the application port plus three (8473 for 8470), or 5433 if the sum exceeds 65535. Set `DATACUBE_LAKEBASE_PORT` to choose another port.

The forwarder uses the API's restore gate. It denies access if the gate is closed or inconsistent and disconnects active sessions when the gate closes. It has no secrets and can connect only to the fixed destination `lakebase:5432`. To let Docker Desktop publish the port, the forwarder alone also joins a non-internal ingress bridge network. That bridge provides an external route, so outbound traffic from the forwarder may be possible. The API and PostgreSQL stay off this network and retain their isolation. Managed mode neither connects to remote PostgreSQL instances nor broadens API egress.

Each user connects with an individual role and a one-hour token requested through **Connect** (DAT-320 and DAT-325). With **Can manage**, the connection acts as project owner. The owner role (`<database>_owner`) has neither LOGIN nor a password. The API's internal role (`<database>_api`) accepts sign-in only while the API establishes a connection. Every scheduler cycle (a few seconds), the API checks roles against current access. It revokes access and terminates open sessions when users lose group membership or admin status, or leave the workspace.

Upgrading a legacy deployment disables the shared owner password. Programs that used it must request a Connect token or use an App with the database resource. The upgrade preserves all data.

#### Continuous WAL archiving and base backups (DAT-248, CMP-05)

Datacube Database archives write-ahead log (WAL) segments to `lakebase_wal`. With `archive_timeout=300`, PostgreSQL can archive a partially filled segment every five minutes. The `lakebase-archiver` sidecar has no network or published ports. Each hour it deletes expired segments, keeping `*.history.gz` files, and writes `/wal-archive/status.json` with `lastSuccess`, `lastFailure`, a list of base backups, `restorableFrom`, `restorableTo` and `lastBaseError`. The archiver writes files atomically as `<name>.gz` using `gzip -1`. Recovery decompresses them (stage 4). Datacube Database can start while the sidecar is stopped because `depends_on` specifies `required: false` (Compose 2.20 or newer).

Set these options in the Compose environment, outside `compute.env`.

| Variable | Default | Meaning |
|---|---:|---|
| `DATACUBE_LAKEBASE_PITR_RETENTION_DAYS` | 7 | Recovery window, 2–30 days. |
| `DATACUBE_LAKEBASE_PITR_MAX_GB` | 10 | Warning threshold for the combined size of base backups and WAL. Crossing it logs a warning without shortening retention. |
| `DATACUBE_LAKEBASE_PITR_BASE_DAYS` | 7 | Days between base backups, 1–7. The first backup runs at initial startup. |

An installation backup excludes the `lakebase_wal` volume. Restoring the installation starts a fresh point-in-time recovery history.

For base backups (stage 3), the sidecar runs `pg_basebackup` in tar and gzip mode with `--wal-method=none` and `--checkpoint=fast`. It uses the shared Unix socket (`lakebase_socket` volume) without network access. The bootstrap idempotently creates `datacube_pitr` with replication privileges only, using the CLI-generated `lakebase_pitr_password` secret. The `lakebase-pg_hba.conf` file, selected by `-c hba_file` even for an existing data directory, limits that role's socket access to replication. For administration inside the container, use `docker exec -u postgres ... psql -U postgres`. Peer authentication rejects root. Other tools continue to use TCP with SCRAM.

`pg_basebackup` has a 30-minute timeout. It writes each base atomically to `/wal-archive/base/<YYYYMMDDTHHMMSSZ>/` with `backup_label`, `backup_manifest` and `meta.json`. If a backup fails, for example because the role is unavailable, the sidecar records the reason in `lastBaseError` and retries every five minutes.

The archiver retains all base backups within the recovery window and the last one before it. It removes WAL preceding the first segment of the oldest retained base, except `*.history.gz` files. `pg_basebackup` uses about 3.5 MiB. The sidecar's memory limit increased from 32 to 128 MiB to accommodate the recovery engine. A compressed base takes about 3.5 MiB for an empty database and roughly 30–50% of the data size otherwise. The default window typically retains two or three bases and seven days of compressed WAL. A five-minute archival interval corresponds to 288 segments per day under continuous activity. Lightly used segments can compress to a few KiB. Budget for three bases plus all WAL in the recovery window.

#### Point-in-time recovery (PITR, DAT-248)

The API submits jobs to `lakebase_pitr_jobs`, a volume shared only with the sidecar. Its `window.json` lets the API read the recovery window without mounting the WAL volume. The sidecar processes one job at a time with a timeout set by `LAKEBASE_PITR_RESTORE_TIMEOUT` (default 3,600 seconds). The recovery engine is `lakebase-pitr-restore.sh`.

1. Select the most recent base backup preceding the requested time. Verify that the archive covers the target time, the WAL sequence from the base's initial segment to the last segment has no gaps, every gzip file is readable and there is enough scratch space. A failed check reports the error and prevents promotion.
2. Extract the base to the sidecar-only `lakebase_pitr_scratch` volume. Start a temporary PostgreSQL instance without networking, using a private socket, `shared_buffers=16MB`, `recovery_target_time` and `recovery_target_action=promote`.
3. Dump only the source database using `pg_dump -Fc`. In one transaction, load the dump into the empty destination database created by the API. Use the `datacube_pitr_loader` role and `SET ROLE` to assume the owner's role. `pg_restore --clean --if-exists` makes the load idempotent so interrupted jobs can run again.
4. Delete scratch data on both success and failure.

The non-superuser loader can use the socket only for databases matching `lb_*_b_*`. The API grants CONNECT and membership in the project owner role only for the duration of the job. The CLI generates a dedicated `lakebase_pitr_loader_password` secret distinct from the one for `datacube_pitr`. The temporary PostgreSQL process and `gosu` require SETUID and SETGID on the sidecar. No other capabilities have been added.

During each `up` and `atualizar`, the Datacube Database bootstrap checks the mounted `pg_hba.conf` using `pg_hba_file_rules`. It reports the offending line on syntax errors and runs `pg_reload_conf()` after successful validation. PostgreSQL rereads the HBA file only after a reload, and Compose leaves the container in place when only the file contents change.

Recovery runs in the background. The sidecar continues to update `window.json` and defers base backups and garbage collection until recovery finishes. The API owns the jobs directory. The engine runs as root and writes to it only through randomly named temporary files created with O_EXCL and then renamed. It never follows symbolic links and ignores jobs and results that are symbolic links.

#### Datacube Database change data feed infrastructure (DAT-248, CMP-05, stage 1)

Datacube Database uses `wal_level=logical`, `max_replication_slots=10`, `max_wal_senders=10` and `max_slot_wal_keep_size` of 1 GiB. Set `DATACUBE_LAKEBASE_CDF_MAX_SLOT_WAL_GB` to an integer between 1 and 999 in the CLI environment. PostgreSQL invalidates stalled slots when they exceed the retention limit, bounding retained WAL. The reader uses the `test_decoding` plugin in the pinned pgvector image through SQL (`pg_logical_slot_get_changes`). Each feed has a slot named `dcf_` followed by the 32 hexadecimal digits of its ID.

Bootstrap creates and updates the non-superuser `datacube_cdf` role idempotently with LOGIN and REPLICATION. As with PITR, the CLI generates its password in `secrets/lakebase_cdf_password` across `up`, full and quick updates, backup and restore. `lakebase-pg_hba.conf` allows this role to connect only over TCP from the private API network to `lb_*` databases. It denies connections through the socket, loopback and the replication protocol. Databases deny CONNECT to PUBLIC. The role receives CONNECT when the first slot appears for a database and loses it when the last slot disappears.

Each cycle, the API publishes `cdf-status.json` to `lakebase_pitr_jobs` alongside the PITR recovery window when at least one slot exists. The report includes bytes retained per slot, percentage of the limit, `wal_status` and severity (`ok`, `warning` or `critical`). There is no public route or interface for this report yet.

A slot invalidated by the limit triggers `CdfSlotLost`. Take a new snapshot and recreate the feed to recreate its slot. Reads above 64 MiB return an explicit error without consuming changes. Further restrictions using SECURITY DEFINER functions or per-project roles remain future work. The application manages only `dcf_` slots, but the role's direct SQL privileges also cover physical slot creation and deletion of slots belonging to other feeds.

Allow additional space in `lakebase_wal`. Logical decoding adds information to archived WAL compared with `wal_level=replica`, often increasing volume by tens of percent on UPDATE and DELETE workloads. The PITR regression check used the recovery engine from `main` with this configuration.

#### Resource requirements and shutdown

After initial configuration, `DATACUBE_LAKEBASE=off` disables API and TCP access but **keeps managed PostgreSQL and its 448 MiB reservation to preserve data and backups**. The local port stays reserved. `down` stops the services and preserves data. `purge --yes` removes the Datacube Database volume and secrets, leaving the operator's `compute.env` intact.

| Options | Plan / limit (MiB) | VM / minimum free RAM / recommended free RAM (MiB) |
|---|---:|---:|
| Both off, no previous managed database | 6144 / 6144 | 6144 / 2320 / 3712 |
| Apps | 6400 / 6400 | 6400 / 2640 / 4224 |
| Managed Datacube Database | 6592 / 6592 | 6592 / 2880 / 4608 |
| Apps and managed Datacube Database | 6848 / 6848 | 6848 / 3200 / 5120 |

All options preserve Docker and WSL settings and the 512 MiB worker reservation. Changing the options triggers a full `up`. Subsequent quick updates check Datacube Database and restart stopped services. In development, the forwarder is recreated only when its code changes, so documentation edits leave connections open.

#### Backup and restore of managed databases

Installation backups include logical dumps of Datacube Database instances in `lakebase-databases.tar`, with a component entry and digest in the manifest. The separate `.keys.tar` file holds roles and SCRAM verifiers exclusively in `secrets/lakebase_globals.sql`. The data archive excludes PGDATA.

Close external clients before starting a backup. After the API and dispatcher stop, a barrier blocks new connections and waits for PostgreSQL clients to disconnect. If a client remains connected at the deadline, backup stops without exporting data or forcibly terminating the session and restores the previous limits. The barrier's recovery state persists across failures. Recovery runs before reopening the installation after a crash.

`config.tar` includes `compute-config.json` with public flags and topology only. Restore reads these settings and requires the original Datacube Database keys and an empty destination volume. It restores private roles before the logical databases. The gate stays closed until full reconciliation completes.

Restore **does not copy the source port**, even if customized. It uses the destination application port plus three, or 5433, so both installations can coexist. After restore, the operator can set another port in `compute.env` and update the installation. Restore rejects legacy backups that register Datacube Database without including its data. The source stays intact and the gate remains closed.

## Directory layout

```
compose/compact.yaml          includes services/*.yaml (one file per service)
compose/services/             postgres · otel-collector · api (+ bootstrap) · gateway · seaweedfs · polaris (+ polaris-bootstrap, storage-init) · backup (+ restore, restore-finish)
compose/gate/f1.yaml          F1 gate only (idp-teste and API variables), excluded from compact.yaml
compose/config/               nginx.conf, otel-collector.yaml, backup-tool.sh (mounted as configs)
lock/images.lock.json         every image pinned by SHA-256 digest
profiles/compact.json         per-service memory budget and doctor requirements
cli/                          datacube.sh, datacube.cmd, datacube.ps1 and their backup, restore and gate helpers (.sh and .ps1)
test/                         budget, lock, Compose, doctor, CLI (Docker test double), workflow
ci/armazenamento/             test image, sampler and memory report for armazenamento.yml
ci/backup/                    phased checks, secret scan and memory report for backup.yml
ci/portao/                    F1 gate report (SHA, runId, result per criterion and peak memory) for portao-f1.yml
```

## Reproduce the media image

The dispatcher's `media-build` stage uses the official Ubuntu archive for November 23, 2026, over HTTPS. The current mirror replaces versions of GCC 11 required by the build. APT verifies signatures and stops the build if an index fails. Before changing the snapshot date, validate the compiler, the packages in `native-lock.json` and the adapter's `treeDigest` in a clean build. The snapshot applies only to compilation.

Test extraction with the [fictional foundation documents](../examples/foundation/media/README.md). For the sample scan, automatic language detection recovered all three identifiers in the official image. Portuguese mode misread two. Check each code and page number against the original before approving the review.

## Network and container security

The API, gateway, PostgreSQL and collector use internal networks only. The `egress` service joins `outbound` and publishes the loopback ingress on `127.0.0.1`. It forwards requests to internal nginx through a separate port. The API uses `http://egress:8080` exclusively for model traffic over CONNECT and TLS. The operator sets an identical `DATACUBE_MODEL_CLOUD_HOSTS` allowlist for both processes. An empty list denies all model traffic. The egress proxy runbook covers configuration, logs and checks.

- **Notifications** use a separate `egress-notifications` service on the internal `notification_egress` network. It publishes no port. It checks SNI, enforces header and timeout limits, tries public IP addresses in sequence and records `notification_egress` events. Set `DATACUBE_NOTIFICATION_HOSTS` to the same `host:port` list in the API and proxy. Only ports 443 and 465 are supported. This list is independent of `DATACUBE_MODEL_CLOUD_HOSTS` and denies all destinations when empty. The API uses `DATACUBE_NOTIFICATION_EGRESS_PROXY=http://egress-notifications:8080` and `DATACUBE_NOTIFICATION_BASE_URL` for the origin of links in messages.
- **Git** traffic from Workspace Git folders and Git-based App deployments (DAT-248) uses its own `egress-git` service on the internal `git_egress` network, without a published port. It verifies SNI, checks for public IP addresses and records `git_egress` events. It allows end-to-end TLS on port 443 only, without interception. `DATACUBE_GIT_HOSTS` accepts exact hostnames, excluding IP addresses, ports and wildcards. The proxy blocks private, loopback and metadata addresses. Compose supplies `DATACUBE_GIT_HOSTS` and `DATACUBE_GIT_EGRESS_PROXY=http://egress-git:8080` to the API. Add a line such as `DATACUBE_GIT_HOSTS=github.com` to `$DATACUBE_HOME/git.env` (`.datacube/git.env`) and run `datacube up --force`. With no configuration, Compose allows only `github.com`. Set `DATACUBE_GIT_HOSTS=` to disable Git access.

### Container defaults

Services use `read_only`, `cap_drop: ALL`, `no-new-privileges`, memory limits with swap disabled, CPU and process limits, and rotating logs. Data lives in named volumes such as `<project>_pgdata` and `<project>_telemetry`. The collector runs as root **without capabilities** because the image has no user that owns the named volume. The PostgreSQL entrypoint starts as root to adjust data ownership, then switches to `postgres`.

### Secrets

On first use, the CLI creates secrets in `.datacube/secrets`. On Linux and macOS the directory has mode 0700 and bind-mounted secret files use mode 0444. On Windows the CLI creates the directory with a dedicated ACL before writing any files. It disables inherited repository permissions and grants access only to the current user. The next `up` tightens access to older directories with broader permissions.

- F1 secrets include database passwords and URLs, separate identity HMAC keys (`cursor_key` and `policy_key`, each 32 bytes encoded in base64), and storage credentials (`polaris_db_password`, `polaris_root_secret`, four S3 keys, `sts_signing_key` and the resulting `s3_iam.json`).
- F2 adds the vault key `secret_key`, local signing key `runtime_signing_key`, scanner credentials, `dex_config` and an F2 marker.

Services receive **file paths** through `*_FILE`. Secret values stay out of the service environment, subject to the Polaris entrypoint behavior below. If the data volume exists but the secrets directory is missing, `up` refuses to generate replacements that would make the database inaccessible.

## Storage, Polaris and SeaweedFS (DAT-33)

The installation uses the versions and image digests from F0 (ADR-03), Polaris 1.2.0-incubating and SeaweedFS 4.48. Storage services run on internal networks without host ports. Probe results appear in `/v1/installation`.

### SeaweedFS

`seaweedfs.yaml` defines the service with volume `seaweedfs_data`. S3 and STS run on a dedicated internal network, `storage`. In `mini` mode, master (9333), volume (9340) and filer (8888) accept unauthenticated connections. IAM and STS protect S3 (8333) only. `weed mini -h` exposes a single `-ip.bind`. Although `weed server` has `-s3.ip.bind`, it lacks `-bucket` and would change the configuration verified in F0.

The network boundary limits storage access to `api`, `dispatcher` and `polaris`, which already hold S3 keys. The gateway (nginx) and collector cannot resolve `seaweedfs`. The `instalacao.yml` CI check confirms that no SeaweedFS port responds from the gateway. A residual risk remains because the API and Polaris can reach the filer without IAM. The installer disables the built-in Iceberg catalog, Lance, WebDAV, administrative interface and anonymous telemetry provided by `mini`. The `-bucket=datacube` option creates the bucket.

The `s3_iam.json` secret defines identities, roles and STS settings. Neither `datacube-polaris` nor `datacube-gateway` is an administrator. Polaris assumes `DatacubeWarehouse`, restricted to `warehouse/`. The API assumes `DatacubeReader` with `GetObject` only. STS credentials last 15 minutes with a one-hour maximum.

### Polaris

`polaris.yaml` uses `relational-jdbc` persistence in the `polaris` database on the same PostgreSQL server. `bootstrap` creates the dedicated `polaris` role, the only role allowed to open that database. Polaris cannot consume secret files directly. Its entrypoint reads `/run/secrets` and exports variables only to the Polaris process.

`polaris-bootstrap` in the tools profile initializes the realm **once** and writes a marker to `polaris_state`. If the root secret goes missing, `up` refuses to generate a replacement. `storage-init` in the tools profile creates the `datacube` catalog and the `publisher` principal with only `CATALOG_MANAGE_CONTENT` for that catalog. It saves the publisher credential in `storage_client` for the API. The API never receives the realm root credential.

### Resource budget and tests

`profiles/compact.json` marks Polaris and SeaweedFS as `active`, allowing 768 MiB for Polaris (384 MiB heap) and 384 MiB for SeaweedFS (`GOMEMLIMIT` of 300 MiB). Transient services `polaris-bootstrap` (448 MiB) and `storage-init` (128 MiB) each fit within the margin. The `armazenamento.yml` job samples `docker stats` every second and records peaks in its summary and artifact. Run 39751199772 measured 269 MiB for Polaris and 128 MiB for SeaweedFS.

`DATACUBE_STS_TOKEN_DURATION` and `DATACUBE_STS_MAX_SESSION` default to `15m` and `1h` and take effect **when creating** `s3_iam.json`. Shorter durations help test expiration. CI uses `60s` to verify that expired credentials are rejected.

## Telemetry (SEC-11)

The API sends OTLP/HTTP traces to the collector. The collector writes `/var/lib/datacube/telemetry/traces.jsonl` in the `telemetry` volume with 8 MB × 3 rotation. Container logs remain JSON on stdout. Redaction happens **before writing** at two points.

1. The API (`platform/telemetry`) redacts known secrets, sensitive keys and recognizable patterns. It strips SQL literals, restricts headers to an allowlist and filters stdout and stderr.
2. The collector applies the `attributes` and `redaction` processors.

Correlate a request, run and attempt using `X-Request-Id`, `traceparent` and the internal `X-Datacube-Run-Id` and `X-Datacube-Attempt-Id` headers.

Pattern matching cannot reliably identify a random secret that has no nearby key name and was never registered with the process. The application avoids recording complete headers, bodies and parameters. Logs and traces include only the **route template** (`/v1/audit/:id`) and query parameter **names**. They omit values and the raw path because a secret might appear in `?code=` or a path segment. nginx also omits the path. PostgreSQL sets `log_min_error_statement=panic` so a failed `ALTER ROLE ... PASSWORD` statement cannot leave a password in the error log.

## Memory budget

`profiles/compact.json` records **limits**. To check actual usage, measure the running services. `test/budget.test.mjs` adds Compose `mem_limit` values and reservations (1,024 MiB for the VM and daemon, plus a 480 MiB margin). It fails if the sum exceeds the 6,144 MiB profile limit or if any Compose service lacks a budget. The current plan uses that entire allowance.

When adding a service such as an identity provider or worker, review the limit, provide a self-contained `services/<name>.yaml` defining the networks and volumes it uses, add an image lock entry, move the service from `planned` to `active` in the profile and update `requirements`.

## Tests

Run each command from the repository root.

```sh
cd distribution && npm ci && npm test        # Budget, lock, Compose, doctor (sh and PowerShell), CLI with a Docker test double
cd platform && npm run test:unit --workspace @datacube/telemetry   # Includes in-process SEC-11 checks
```

## Versioned runtimes and Functions (DAT-110, DAT-120)

A standard update from `main` applies `fundacao/0061_runtime_references.sql` and `ontologia/0011_function_current_reads.sql`. The published `0010_functions.sql` remains unchanged. No manual step or name or digest conversion is necessary. The registry retains `python-3.12-data@1`, `duckdb-python-3.12-data@1`, `node-22@1` and legacy runtimes. Existing definitions keep their references.

New Functions save IDs, reread the data before sandbox execution and revalidate output on publication and retrieval. Previews go through the Functions entry point exclusively. The API returns 404 for historical receipts whose original IDs cannot be revalidated, retaining rows and artifacts. A new invocation of the same published version still works. New jobs pin `tasks[].runtime`. Edits that omit this field preserve the selection. Notebooks can pin the Python environment by version. Jobs and pipelines register references before the first run, blocking runtime withdrawal with 409. A Python exception during a query returns `422 function_error` with a sanitized message and produces neither a result nor a success receipt.

### Update behavior

The usual `datacube up` applies the changes automatically and preserves existing data.

- **Dispatcher image.** The image grows by about **311 MB** to include the libraries for `python-3.12-data@1`. Hashed entries in `adapters/runtimes/python-3.12-data/requirements.lock` specify NumPy 2.5.3, pandas 3.0.6, PyArrow 25.0.1 and DuckDB 1.5.6. The build verifies the adapter's `treeDigest`.
- **New `<project>_worker_python_data` volume.** `runtime-init` copies the libraries once and verifies `treeDigest`. The dispatcher, proxy and runtime registration service mount the volume read-only. A new runtime version gets a new name (`@2`) and volume, preserving the previous one.
- **Digest-pinned `node` image (about 326 MB).** `up` and `restore` download the image for TypeScript Functions (`node-22@1`). If the download fails, `up` warns and continues. TypeScript Functions remain unavailable until the next successful `up`.
- **New engines.** The installer registers `python-data`, `duckdb-data` and `node-22`, each with a compact pool and a version in `fundacao.runtime_versions`. `python-3.12@1` (standard library only) remains the default for definitions without a runtime selection. It keeps its digest so existing notebooks, jobs and UDFs run as before.
- **Additive migration.** `ontologia/0010_functions.sql` adds the Functions tables with FORCE RLS.

## Development mode on port 8470

Run `datacube dev on` to enable development mode for this installation (`$DATACUBE_HOME/modo-dev`). Run `dev off` to disable it or `dev status` to check it. While enabled, `up`, `down` and `status` apply `compose/dev.yaml`.

- The API, dispatcher and their tools mount `platform/`, `workers/` and `adapters/` from this checkout read-only. To update, run `git pull` and then `datacube up`. Compose recreates services when the commit changes (`DATACUBE_DEV_COMMIT`) so they read the new code. The slow-starting `socket-proxy` receives only `DATACUBE_DEV_PROXY_CODE`, the hash of the code it loads. If that hash is unchanged, `up`, `backup` and `dev atualizar` reuse the proxy.
- The image supplies `node_modules` in a volume per dependency version. `DATACUBE_DEV_DEPS` covers npm manifests, the API and dispatcher Dockerfiles and `adapters/`. The API and dispatcher rebuild only when that version changes. The gateway, identity service and egress proxies build quickly and rebuild on every `up`.
- Enabling and disabling development mode preserves data. Data volumes, secrets, networks and limits match a standard installation.

### Quick updates (`dev atualizar` and `dev vigiar`)

`datacube dev atualizar` requires development mode and takes the operation lock. It compares the last applied commit, recorded alongside the dependency hash in `$DATACUBE_HOME/dev-aplicado.json`, with the checkout's HEAD. It reports the time for each required step.

| Change | Action |
| --- | --- |
| Dependencies (`DATACUBE_DEV_DEPS`), `distribution/compose/**`, Dockerfiles, `connectors/**`, `distribution/config/**` or basemap | Runs a full `up` and reports the reason. |
| `platform/db/migrations/**` | Runs `datacube backup`, then `bootstrap` for migrations. |
| `adapters/**`, `workers/python/**`, `runtime-init` or `runtime-register` | Runs `runtime-init` and `runtime-register`. |
| `platform/**` or `workers/**` | Recreates `api` and `dispatcher` with `--no-deps` and waits for `readyz`. Recreates `socket-proxy` only if its loaded code changes (`proxy-main`, `docker-proxy`, `docker-policy`, `compact`, `profiles`, `canonical.ts` or `adapters/`) because checking runtime volumes at startup takes several minutes. |
| `frontend/**` | Builds and publishes the interface on the host without rebuilding the gateway. |
| Only `distribution/cli/**`, tests or documentation | Records the commit. |
| Unrecognized path | Recreates `api` and `dispatcher` as a precaution. |

`cli/tela.mjs` builds the interface in `$DATACUBE_HOME/tela-build` with the same inputs as `gateway.Dockerfile`, running `npm ci` only when `package-lock.json` changes. It publishes to `$DATACUBE_HOME/tela`. The `dev.yaml` file mounts that directory at `/usr/share/nginx/html` in the `gateway-dev` image, which skips `npm run build`. To keep the page available throughout the update, the publisher adds new assets first, replaces `index.html` last and then removes stale assets. It copies `/maps/` (the basemap) from the gateway image to the same directory once per image. The build supplies `/auth-assets/`. This workflow requires Node.js on the host.

`datacube dev vigiar iniciar` starts a single background watcher. Every 60 seconds (`DATACUBE_VIGIA_INTERVALO`) it runs `git fetch origin main` in the checkout. When `origin/main` advances, the checkout is clean and the lock is free, the watcher runs `checkout --detach origin/main` and launches `dev atualizar` in a new CLI process from that checkout. The PID is in `$DATACUBE_HOME/vigia.pid` and timing logs go to `$DATACUBE_HOME/logs/vigia-YYYYMMDD.log`. Stop it with `dev vigiar parar`. `dev status` reports the applied commit and watcher state. After a failure it waits ten minutes before retrying the same commit. It inherits the launching environment, including `DATACUBE_HOME` and `DATACUBE_MODEL_CLOUD_HOSTS`.

Measurements on a development PC running on port 8470 were two seconds with no changes, 30 seconds for interface changes, one to two minutes for server changes and six minutes for a full `up` with a warm cache. The API took about 65 seconds to start from the checkout. Reading API and dispatcher source code through Docker bind mounts accounts for much of this startup time.

During a full `up`, if a runtime lacks a verification marker, `runtime-init` checks the destination's `treeDigest` before copying. It skips identical runtimes and downloads digest-pinned Python and Node.js images only if absent locally.

The development installation on port 8470 tracks `main` this way. Customer deployments use the standard image with the code built in.

## External database and object storage sources (DAT-78, DAT-145)

Enable this optional feature through `connectors/database/compose.yaml`. The default compact installation leaves it off. One egress proxy supports PostgreSQL, MySQL and **S3-compatible object storage** from Amazon S3, Cloudflare R2, MinIO, Google Cloud Storage (interoperability), Backblaze B2 and Wasabi.

For object storage, users create a connection under **Catalog → Add data → Object storage** without an administrator maintaining a hostname list. The proxy resolves the hostname and allows **only the server for that connection**, rejecting metadata and reserved addresses. Private and loopback addresses, such as MinIO on an internal network, require `DATACUBE_OBJECT_STORAGE_ALLOW_PRIVATE=true` on the proxy. For instructions, settings and limitations, see [object storage](../connectors/object-storage/README.md) and [database connectors](../connectors/database/README.md).

## Known limitations

- Only `linux/amd64` is certified. The digests come from the F0 matrix. Windows and macOS use Docker Desktop. `doctor` warns about other architectures.
- Source installations build the API image locally using `platform/Dockerfile` and a digest-pinned Node.js 24.24.0 base. Signed published images are part of F5.
- The HTTP gateway binds to 127.0.0.1 by default. Compose runs Dex with API identity enabled. Internal routes remain blocked. Readiness is public. Installation metadata and audit endpoints require authentication and appropriate policies. The F2 integration check on October 29, 2026 (DAT-53) updated the PC installation on port 8470 using only `datacube up`, without extra Compose files. It covered sign-in, ingestion, publishing and querying through the browser.

## F1 acceptance gate (DAT-37)

**Use a test installation.** While the gate runs, the API accepts the test issuer for **any tenant** so the suite can authenticate.

`datacube gate f1` (`cli/gate.sh` and `cli/gate.ps1`) runs the `tests/f1` acceptance suite or the lightweight scenario against an existing installation. It requires no Node.js installation on the host. The test code and dependencies go into `datacube-gate-code`. A test container runs on the Compose networks with read-only access to installation secrets and access to the Docker socket. The production dispatcher runs in-process with the restricted proxy.

Before starting, the CLI pulls the digest-pinned Python sandbox runtime image specified by `runtime.image` in `adapters/engines/python-sandbox/adapter.json`. The dispatcher only asks Docker to create the container and cannot fetch the image. Without this step, every run would return 503.

### Test identity and cleanup

The CLI sets `DATACUBE_COMPOSE_EXTRA` to `compose/gate/f1.yaml` and recreates the API with `DATACUBE_OIDC_*` pointing to `idp-teste` and a vault key specific to this run. `idp-teste` is a read-only JWKS server in the API image with a 64 MiB limit. It mounts **only** the public JWKS volume (`datacube-gate-shared`). The vault key resides in `datacube-gate-vault` with mode 0600 and ownership assigned to the API user. Only the API and test container mount this volume.

Cleanup first recreates the API without the override to stop accepting the test issuer. It then deletes `f1gate-*` tenants, Polaris tables and SeaweedFS files created by the gate.

- In `sh`, Ctrl+C, `kill` (TERM) and closing the terminal (HUP) trigger the same cleanup. A second signal cannot interrupt cleanup. `kill -9` bypasses it.
- **In PowerShell, only Ctrl+C triggers cleanup. Closing the window or killing the process skips cleanup.**
- After any unclean exit, run `datacube gate f1 --clean`. The `up`, `status`, `backup`, `ledger-export` and `restore` commands warn if they find `idp-teste` or a stale gate lock.

Cleanup **never deletes rows from `fundacao.deletion_ledger`**. This table is append-only. The remaining `f1gate-*` tenant rows are inert. A real backup or `ledger-export` before cleanup may have copied them to the installation ledger. Deleting them later would cause a mismatch and block every subsequent backup. `--clean` removes the `<project>-gate` project by label only when the gate left `gate-f1/restaurada.marcador`, created at the beginning of step (c). This protects unrelated projects with the same name.

### Isolated backup and restore check

Step (c) runs `datacube backup`, `ledger-export --out` and `restore` as separate processes with `--project datacube-gate`, a dedicated port and folder, and no gate override. These calls alone use a **dedicated deletion ledger volume** (`datacube-gate-ledger`), removed before and after the check. The installation ledger (`<project>_ledger`) only grows and must match the database byte for byte. Exporting test data there could leave a permanent mismatch. CI prints the ledger contents before and after the run and fails on any change.

The gate removes the data and **secret** copies from step (c) after each run, including interruptions. These include the package, key file, restore directory and exported ledger. It retains `gate-f1/log` only on failure. If `backup.sh` or `restore.sh` is missing, or `--skip-c` is set, it skips step (c) and reports **partial** status (exit code 3) with SEC-09 marked partial.

### Locking and evidence

Only one gate may run per directory. `up`, `backup` and another `gate` wait for a live gate to finish. A gate also waits for any ongoing `up` or `backup`. If `up` or `status` detects a leftover `idp-teste`, follow the prompt to run `gate f1 --clean`.

The CLI checks `DATACUBE_COMPOSE_EXTRA` and `DATACUBE_GATE_CLI` against **strict allowlists** before executing any command. The first accepts only this repository's `compose/gate/f1.yaml` path. The second accepts only the installation's `datacube.sh` or `datacube.ps1` and test doubles in `distribution/test/fixtures`. Supplying an allowed value still emits a warning.

The summary identifies the commit and whether the working tree was clean. A pass with a backup and restore test double carries a warning that it **does not count as evidence**. `ci/portao/relatorio.mjs` generates the report. If a criterion has fewer executed tests than `minTests` in `ci/portao/relatorio-lib.mjs`, it receives partial status.

## Backup and restore (DAT-35)

In F2, `DATACUBE_PROJECT` and the restore target `--project` accept at most 55 characters. The dispatcher and backup barrier must use the same `<project>-compact` identifier. When the source name approaches this limit, specify a shorter restore target.

The F2 key archive must contain exactly one regular, nonempty `idp-data/dex.db` file. The manifest covers its digest in the public `config.tar` component. The database and its private keys remain exclusively in the key archive. Before starting Dex, a network-isolated restore tool with 128 MiB checks the digest and SQLite integrity. A missing, substituted, corrupt or linked file blocks restore and keeps traffic closed. Removing `f2_initialized` cannot bypass these checks. Restore F1 backups with the F1 version that created them. Migration to F2 requires explicit identity setup. The CLI never silently creates an identity to convert an F1 backup.

The four integration workflows run `ci/setup-login.sh` before the first `up`. Only the CI harness creates an ephemeral synthetic identity through the production `setup.ts` flow with a cryptographically generated password passed on stdin and never logged. Operators still use `datacube setup` for real installations. `/readyz` is public and `/v1/installation` returns 401 without an identity. Service readiness and real first-administrator sign-in are separate checks.

### Operator procedure

In the following steps, `datacube` means `./distribution/cli/datacube.sh` or `.\distribution\cli\datacube.cmd`.

1. **Run `datacube backup`.** The CLI stops the API and any worker gracefully, stops Polaris and SeaweedFS for a **cold copy**, runs the backup tool and restarts the services even on failure. It creates `$DATACUBE_HOME/backups/<id>` with `pg_dump` exports of `datacube` and `polaris`, a copy of SeaweedFS and Polaris state, configuration, `manifest.json` and `SHA256SUMS`. In a **separate directory**, `$DATACUBE_HOME/backup-keys/<id>.keys.tar` holds installation secrets and the Polaris publisher credential. Change these directories with `--dir` and `--keys-dir` or `DATACUBE_BACKUP_DIR` and `DATACUBE_BACKUP_CHAVES_DIR`. The directories cannot be nested.
2. **Store the key file off this machine, separate from the data package.** Restore requires the key file. The data package contains no keys or PostgreSQL role passwords. `up` reconstructs the passwords from the keys.
3. **Keep an off-machine copy of the deletion ledger with the keys.** Run `datacube ledger-export --out <file>`. Store the exported ledger and metadata with the key file. The local ledger volume exists only on this machine. If the machine is lost, pass `--ledger <file>` to restore.
4. **Restore to an isolated project.** Run `datacube restore <backup-directory> [--keys <file>] [--project name] [--port n] [--ledger <file>] [--accept-ledger-from <date>]`. The defaults are project `datacube-restore`, source port plus one, folder `$DATACUBE_HOME/restores/<project>` and volumes `<project>_*`. Restore rejects the active project, existing volumes and existing containers. It preserves the running installation. After restoring databases and volumes, it starts services **with traffic blocked**, checks the database against the manifest, verifies and replays the ledger and reconciles the logical catalog with Polaris and SeaweedFS.
5. **Confirm access or diagnose the failure.** A completed restore opens traffic. An incomplete restore (exit code 1) leaves the API returning **503 with a Problem response** on every endpoint except `/healthz`. Use `details[].field` to identify the cause. `deletionLedger` means the ledger is missing, behind, from a different history or too old and awaiting approval. `reconciliation` identifies a catalog and storage mismatch. See `$DATACUBE_HOME/restores/<project>/report/reconciliation-report.json`. Without the key file, F2 stops before creating the installation, starting the API or generating secrets. Correct the issue and restore to another new project, or discard the failed target with `DATACUBE_PROJECT=<project> DATACUBE_HOME=<directory> datacube purge --yes`.

### Deletion ledger and access state

The CLI exports `fundacao.deletion_ledger` to `<project>_ledger` **outside the backup**. The volume survives `purge`. It prevents older backups from reviving records deleted after the backup. Both `backup` and `restore` export it. Restore does this first while the original installation's PostgreSQL is available, capturing any subsequent deletions. The ledger file only grows. The CLI rejects divergent histories.

Alongside the timestamp in `ledger.meta.json`, the export records **access state** at that point in time. It includes membership, groups, permission versions, tokens, administrators, invitations, markings, shares and Marketplace installations. It records identifiers only, without secrets. During restore, Datacube removes departed members, withdrawn group access and permissions, and revoked tokens (DAT-324). It closes browser sessions and never grants access that the backup lacked.

A ledger counts as **current** only when restore has just exported it from the installation that generated the backup. The active data directory's `installationId` must match the manifest. If it is missing or different, restore skips the export and treats the ledger as stale. A ledger supplied through `--ledger <file>` or `--ledger-volume`, or used with an offline source, reflects the **last export**. Restore remains **closed** (`deletionLedger`, reason `expired`) and reports the date and what could return. To proceed, explicitly accept that date with `--accept-ledger-from <date>`. It must match the ledger exactly.

If the current workspace administrator joined after the backup, restore warns when the workspace would lack an administrator. Use a newer backup. Older ledger formats lack access state. After explicit approval, restore opens traffic with a warning to review users, tokens and permissions. Also check passwords changed after the backup (the previous password returns), object ownership transfers and new filter, masking and tag-based DENY rules. These fall outside access reconciliation.

### Consistency and recovery

- **Write barrier.** `pg_dump` and volume copies must represent the same instant. The CLI first stops the API and writers. A forced termination leaves snapshot commit status uncertain and blocks backup. Polaris and SeaweedFS stop for a cold copy. The tool waits until PostgreSQL has no open or prepared transactions.
- **Storage reconciliation.** A commit accepted by Polaris but absent from the database can leave the physical pointer ahead of the logical one. This blocks the dataset because subsequent commits would fail with `base_changed`. If the physical pointer is exactly one snapshot ahead and the summary identifies its run and attempt, restore uses the execution rollback mechanism to return `main` to the logical snapshot. It records that action in the report and audit trail. Multiple excess snapshots or missing identifiers block reconciliation. The report identifies each affected dataset and the reason. Restore removes data marked for deletion by the ledger from storage.
- **Key and ledger separation.** CI scans the package, tar archives and dumps for each secret and verifies that the key file contains them all. A new keys directory is owner-only (on Windows, current user only without inheritance). An existing directory must contain only backup keys. The CLI rejects unrelated files without altering permissions. CI also verifies that the external ledger volume survives `purge`. Store a `ledger-export --out` copy with the keys.
- **Exclusive operations.** `backup` and `up` acquire `.operacao.lock` in the data directory. Two backups, or a backup and `up`, cannot run together. Backup stops if `docker compose stop` fails, a service remains running or Polaris or SeaweedFS required forced termination. The CLI always attempts to restart services and reports explicitly if that fails.
- **Slow Docker startup (DAT-154).** After a build or `wsl --shutdown`, the dispatcher's `socket-proxy` dependency may take minutes to answer `_ping`. The health check allows a 60-second `start_period`, a 10-second `timeout` and 12 attempts at 10-second intervals while still identifying a failed proxy. If `up --wait` fails during startup, restore or the restart after backup, the CLI waits for `socket-proxy` to become healthy. `DATACUBE_PROXY_TIMEOUT` defaults to 600 seconds, with a progress notice every minute. It retries `up --wait` to start any dispatcher still in `Created`.
- **Memory.** The backup tool uses the worker's 512 MiB allocation. They never run at the same time. The restore tool gets 256 MiB. CI measures backup peaks with `docker stats` and the container cgroup and includes the result in the `backup.yml` job summary.
- **Limits.** Installation backup is a cold snapshot at a single instant. It offers neither installation-wide PITR nor high availability. Ledger export runs on demand through `backup` and `restore`. If the source is offline and there is no newer file copy, **deletions since the last export are absent from the ledger and could return**. Restore keeps traffic closed until you accept the export timestamp. It never promotes the restored installation to the active one automatically.

| `backup` exit code | Meaning |
|---|---|
| **0** | Backup succeeded and services restarted. A successful second attempt reports only the delay. |
| **1** | Backup failed. |
| **3** | Backup succeeded and the package is valid, but service restart failed or timed out. The message lists the output directories. Run `datacube up`. |

## DuckDB runtime channels

The installer verifies Linux DuckDB wheels against both the lock hash and `treeDigest`. Current (1.5.6) uses `worker_duckdb` and Preview (2.0.0) uses `worker_duckdb_preview`. Each worker receives only its own read-only runtime volume and has no network access. The dispatcher and proxy verify its contents before accepting the profile. `runtime-register` publishes locally signed runtimes, default pools and the ingestion validation definition. A load definition with output is created only once a real dataset exists.

Standard DuckDB warehouses can select Preview under **Advanced options → Channel**. Stop the warehouse and wait for all pending runs and active processes to finish before changing the channel. The displayed channel follows the warehouse engine, including for legacy configurations that saved only the option. New queries use the selected channel. History retains the engine for each run.

New SQL jobs with a warehouse selected and no explicit runtime follow its channel at admission. Jobs with a saved runtime and tasks with an explicit runtime or Python UDF keep their bound version. Verify runtime compatibility before changing the channel for a warehouse used by these jobs.

## Lightweight world map and offline regions (DAT-129)

The image ships a **lightweight world map** without a fixed detailed country map. `/maps/world.pmtiles` contains **15,050,873 bytes (15.05 MB, 14.35 MiB)** in MVT/PMTiles v3 format, using Protomaps 4.15.2 at zoom levels 0–5 with OSM data from October 28, 2026. The build excludes the former 2,080,719,258-byte Brazil map. Local glyphs take 6,240,473 bytes.

[`maps/world.json`](maps/world.json) records the source, extraction command, tool version and SHA-256. The small artifact is version-controlled. [`prepare.mjs`](maps/prepare.mjs) checks its hash and size and copies it offline. Builds remain reproducible after the daily source expires.

The world map was generated with `go-pmtiles v1.31.2` using `pmtiles extract https://build.protomaps.com/20261028.pmtiles world.pmtiles --maxzoom=5`. See [Protomaps downloads and licensing](https://docs.protomaps.com/basemaps/downloads). Installation skips extraction. To verify and copy the included artifact, run `node distribution/maps/prepare.mjs <output-directory>`.

### Download a region

Sign in as an administrator, open **Settings → Workspace admin → Maps**, select a region and click **Download**. The server downloads the ZIP and public MD5 checksum from [BBBike](https://data.bbbike.org/osm/pmtiles/region/). It verifies the exact transport size and checksum, extracts only the PMTiles entry, checks its header, bounds, MVT format and Shortbread layers, then computes and saves the resulting SHA-256. The interface shows transferred and total bytes, verification, completion or the failure reason.

The catalog includes Brazil, Japan and individual European countries or regions such as France, Germany, the Alps and Andorra. This source offers no continent-wide Europe package. You can import other Shortbread regions. Setup, updates, opening a map and restarting never download regions. Network transfers do not resume automatically.

The server uses a dedicated CONNECT proxy at `egress:8082` restricted to `data.bbbike.org:443`, with a pinned public DNS result, verified TLS, no redirects and no direct fallback. The Tess and notification allowlists remain unchanged. Before downloading, the server checks for up to **six times the ZIP size plus 64 MiB** of free space to accommodate the ZIP and extraction without preallocation. It rechecks space as it writes and limits the uncompressed size. Up to four map tunnels may run concurrently. The browser communicates only with the local installation.

### Import offline

Obtain an uncompressed PMTiles v3 **Shortbread/MVT** file on another computer and transfer it using local media. Under **Maps → Import offline**, enter a name and the expected SHA-256 and select the file.

- PowerShell — `Get-FileHash -LiteralPath '<file.pmtiles>' -Algorithm SHA256`
- Linux — `sha256sum '<file.pmtiles>'`

The import checks the exact size and hash and applies the same PMTiles validation as downloads. It transfers 512 KiB chunks to avoid holding entire files in memory. If interrupted, select the same file, name and hash and choose **Import / continue**. This release supports offline import through upload only. The CLI has no file-path import command. Limits are 32 GiB per file and 100 active records per workspace. Downloads cannot use ZIP64. For large files, import the extracted PMTiles file directly.

### Storage, updates and backups

Regions live at `/var/lib/datacube/maps` on the named **`<compose-project>_map_regions`** volume outside all images. `DATACUBE_MAP_REGIONS_DIR` sets the API directory. Files are isolated by tenant and workspace hash and by region UUID. Client-supplied names never become file paths. Metadata lives in `aplicacoes.map_regions` with FORCE RLS, with its contract and owner in `contracts/concepts.yaml`. Updates reuse the volume and apply an additive migration, preserving IDs, data and settings. Avoid `down -v` and keep the volume intact.

`datacube backup` includes the entire region volume in `map-regions.tar` under manifest component `map-regions`, with size and SHA-256 recorded through `manifest.json` and `SHA256SUMS`. The API barrier also stops region downloads and waits for them to finish before copying. The backup service mounts the volume read-only. Restore extracts files, directories and numeric owners into the restored installation's empty volume alongside the database from the same package, without downloading anything.

Older packages remain valid if the database has no active regions. Active metadata without its archive blocks restore to prevent silent data loss. Preserve the original volume and create a new full backup with the current tool. Streaming keeps the entire PMTiles file out of memory and resource limits remain unchanged.

### Remove, cancel and display regions

Under **Maps**, choose **Remove** or **Cancel** for the region. Only a human administrator acting without delegation can create, import, cancel or remove regions. Each mutation uses `Idempotency-Key` and updates use `If-Match`. Active readers receive only installed regions from their own workspace. Removal stops the task and deletes only its file. After a process crash, a subsequent administrative read reconciles incomplete removals and interruptions. Regions remain unpublished while transferring or verifying. The lightweight world map stays available.

Map opens at world scale. The browser combines the lightweight world map with installed regions. Shortbread details overlay the base starting at zoom 6, using the same design tokens in both themes. Pins, drawings, relationships and the other DAT-129 tools remain available. Tiles and glyphs are local. `/v1/map-regions/{id}/tiles` serves the complete regional PMTiles file or byte ranges with session checks and workspace isolation. The map always displays **© OpenStreetMap contributors** under **ODbL 1.0**. The license text is at `/maps/LICENSE.md`. Geocoding, satellite imagery and road routing are unavailable.
