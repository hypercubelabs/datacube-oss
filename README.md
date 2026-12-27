<p align="center">
  <a href="https://datacube.hypercubelabs.xyz/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="./frontend/src/assets/brand/logo-dark.svg">
    <img src="./frontend/src/assets/brand/logo-light.svg" alt="Datacube" width="290">
  </picture></a>
</p>
<p align="center">
  <strong>A self-hosted data platform for SQL, notebooks and approval workflows.</strong>
</p>
<p align="center">
  <a href="#install">Install</a> ·
  <a href="#from-csv-to-sql">From CSV to SQL</a> ·
  <a href="https://datacube.hypercubelabs.xyz/docs/">Documentation</a> ·
  <a href="#development">Development</a> ·
  <a href="./LICENSE">Apache 2.0</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/sql-dark.png">
  <img src="./docs/images/sql-light.png" alt="The SQL editor joins the collection with its locations and displays the insured value at each site." width="100%">
</picture>
<p align="center"><em>Six items, three locations and one question. Which location holds the highest insured value?</em></p>

## What you can do with Datacube

Start with a table and a question. Use SQL or a notebook to explore the data, then describe the objects behind the rows. In a museum, a collection item belongs to a location and can go out on loan. A loan request can require approval before the item moves.

| Task | Where to start |
| --- | --- |
| Bring data into a workspace and inspect column types | [Connect a source](https://datacube.hypercubelabs.xyz/docs/guides/connect-a-source/) |
| Query tables, explore a notebook or schedule a pipeline | [Quickstart](https://datacube.hypercubelabs.xyz/docs/getting-started/quickstart/) |
| Connect items, locations and loans through an ontology | [Model an object](https://datacube.hypercubelabs.xyz/docs/guides/model-an-object/) |
| Decide who can request and approve a change | [Approve an action](https://datacube.hypercubelabs.xyz/docs/guides/approve-an-action/) |
| Manage access to the workspace | [Users and permissions](https://datacube.hypercubelabs.xyz/docs/operate/users-and-access/) |

**Tess** is the optional AI assistant. The example below runs locally without an AI provider or an external account.

## Install

You need Git and a running Docker engine with **Compose 2.20 or later**. The compact profile checks for 6 GiB of free disk space, 6 GiB of Docker VM memory and 2,320 MiB of available host memory. The certified image architecture is `linux/amd64`. Docker Desktop on Apple silicon uses emulation.

```sh
git clone https://github.com/hypercubelabs/datacube-oss.git
cd datacube-oss
```

Run the commands for your operating system from the repository root. `doctor` checks the machine. `setup` builds the services and opens the first administrator form in your browser.

**Linux · macOS · WSL**

```sh
./distribution/cli/datacube.sh doctor
./distribution/cli/datacube.sh setup
```

**Windows · PowerShell**

```powershell
.\distribution\cli\datacube.cmd doctor
.\distribution\cli\datacube.cmd setup
```

Create the administrator account, sign in, store your recovery key somewhere safe and name your workspace. Sign-in uses the local Dex service. After setup, open [Datacube on localhost](http://127.0.0.1:8470/).

<details>
<summary><strong>What the first sign-in looks like</strong></summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/setup-dark.png">
  <img src="./docs/images/setup-light.png" alt="Datacube prompts the administrator to create the first account on this installation." width="100%">
</picture>

</details>

<details>
<summary><strong>Restart, troubleshoot or back up an installation</strong></summary>

Use the same launcher and replace `setup` with one of the commands below.

| Command | Effect |
| --- | --- |
| `status` | Check service health and memory usage. |
| `down` | Stop the containers and keep the data volumes. |
| `up` | Start the services with the existing configuration. |

The default port is `8470`. If it is in use, set `DATACUBE_PORT` to a free port in your shell before setup. Keep the same setting for subsequent commands.

[Installation guide](https://datacube.hypercubelabs.xyz/docs/getting-started/installation/) · [Troubleshooting](https://datacube.hypercubelabs.xyz/docs/operate/troubleshooting/) · [Backup and restore](https://datacube.hypercubelabs.xyz/docs/operate/backup-and-restore/)

</details>

## From CSV to SQL

**Which location holds the highest insured value?** The [sample collection](./examples/foundation/) includes six fictional objects in three locations. You can reproduce the result at the top of this page with two small CSV files.

### 1. Load the collection

In a new workspace, choose **New → Data ingestion → Create or modify table**. Pick [collection.csv](./examples/foundation/collection.csv) from your clone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/sources-dark.png">
  <img src="./docs/images/sources-light.png" alt="Add data screen showing file upload options and data connectors." width="100%">
</picture>

Select the `workspace` catalog and `default` schema. Keep `collection` as the table name. The preview should show **six rows and nine columns**, with a numeric `insured_value`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/collection-dark.png">
  <img src="./docs/images/collection-light.png" alt="Preview of the six sample objects with their location, condition and insured value." width="100%">
</picture>

Choose **Create table**. Repeat these steps for [units.csv](./examples/foundation/units.csv), naming the second table `units`. If those names are already in use, use a fresh schema and adjust the query below.

### 2. Check the catalog

In **Catalog**, expand `workspace → default`. Wait for both tables to finish publishing. The `unit_id` column links each object in `collection` to a row in `units`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/catalog-dark.png">
  <img src="./docs/images/catalog-light.png" alt="Catalog view of the published collection table with nine columns and their types." width="100%">
</picture>

### 3. Run the query

Open **SQL Editor**, paste the query and click **Run all**. The join replaces each location ID with its name. Grouping the rows gives the item count and total insured value per location.

```sql
SELECT u.name,
       COUNT(*) AS items,
       SUM(c.insured_value) AS total_value
FROM workspace.default.collection AS c
JOIN workspace.default.units AS u ON u.unit_id = c.unit_id
GROUP BY u.name
ORDER BY total_value DESC
```

| Location | Items | Insured value |
| --- | ---: | ---: |
| **Example Collection Reserve** | 2 | **24,500.00** |
| Example River Museum | 2 | 13,100.00 |
| Example Energy Museum | 2 | 8,950.00 |

All three locations hold two objects. **Example Collection Reserve** holds more than half of the total insured value of 46,550.00. To see why, look up `EX-I003` in the collection. The electrical control panel alone accounts for 23,000.00.

**Try next** · Join [loans.csv](./examples/foundation/loans.csv) to the collection on `item_id`. Which items are on loan, and which location owns each one?

## Architecture

The compact installation runs on one machine. The web app talks to the API through a gateway. Dex handles sign-in, PostgreSQL stores application state and the dispatcher runs background jobs. Apache Polaris manages the Iceberg catalog, with SeaweedFS providing S3-compatible object storage.

| Area | Source |
| --- | --- |
| Web interface · JavaScript, ES modules and Vite | [frontend/](./frontend/) |
| API and domain services · TypeScript and Fastify | [platform/](./platform/) |
| Background execution | [workers/](./workers/) |
| API contracts | [OpenAPI](./contracts/v1/openapi.json) · [JSON Schema](./contracts/v1/datacube.schema.json) |
| Programmatic access | [SDK](./sdk/) · [CLI](./cli/) |
| Installer and deployment profiles | [distribution/](./distribution/) |

[Architecture overview](https://datacube.hypercubelabs.xyz/docs/architecture/architecture/) · [Storage](https://datacube.hypercubelabs.xyz/docs/architecture/data-and-storage/) · [Execution](https://datacube.hypercubelabs.xyz/docs/architecture/execution/) · [Security](https://datacube.hypercubelabs.xyz/docs/architecture/security/)

## Development

Use **Node.js 24** and npm for local development. From the repository root, install dependencies, validate the contracts, build the web app and check the sample data.

```sh
npm ci --prefix platform --ignore-scripts
npm ci --prefix contracts --ignore-scripts
npm ci --prefix frontend --ignore-scripts
npm run check --prefix contracts
npm run check --prefix frontend
npm run build --prefix frontend
node examples/foundation/load.mjs --check
```

The sample check validates four files and 20 rows offline. The development server needs the API and identity services for sign-in. Use a disposable PostgreSQL instance for database tests.

### Contributing

Use English for all [contributions](./CONTRIBUTING.md), including commit messages. Include steps to reproduce a bug, describe the expected behavior and list the checks you ran. For interface changes, include light and dark screenshots with fictional data. Keep credentials, recovery keys and personal data out of issues, screenshots and commits.

Datacube ships with English and Brazilian Portuguese. [Add another language](./frontend/I18N.md#adding-a-language) by contributing a locale and message catalog.

## License

Original Datacube code is available under the [Apache License 2.0](./LICENSE). Third-party components retain their own licenses. See [NOTICE](./NOTICE) for attribution.

---

<p align="center">
  <a href="https://datacube.hypercubelabs.xyz/">Datacube</a> · <a href="https://datacube.hypercubelabs.xyz/docs/">Documentation</a> · <a href="https://github.com/hypercubelabs/datacube-oss/issues">Issues</a>
</p>
