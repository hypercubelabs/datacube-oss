# Visual Data Prep (DAT-199)

A recipe is a `pipeline` asset in Catalog. `transformacao.visual_preparations` stores immutable documents and `visual_preparation_runs` links each version, run and destination. Catalog verifies the version and digest. CAS, idempotency and RLS follow the shared services. The UI uses `/v1/visual-preparations*`. Identity never comes from the request body.

The restricted compiler validates the graph, operators, columns and names. Preview saves an internal query and runs Queries/DuckDB without materializing the destination. Run compiles the same SELECT into a fixed Python artifact submitted to the existing `python-3.12-data@1` runtime. The dispatcher's authorized reader supplies the data. Output passes through staging, checksums, fencing, revalidation and the existing publisher's CAS. Execution uses the current caller. History reads the Run and never treats provisional counts as success.

A recipe publishes one Output per run. The service reuses a table only if it matches the dataset registered by the recipe itself. It cannot overwrite unrelated tables. An initial failure or cancellation can leave metadata without a snapshot and allows a retry. Table writes require current permission even for the recipe owner. Outputs start with restricted classification. Lineage uses run receipts and the pipeline binding interface.

Limits are 40 nodes, 64 edges and one input per operator, except Join with two and Combine and Code with up to eight. Preview returns 100 rows. Each run allows 1 MiB of input and output, 60 seconds and 256 MiB of memory. Unsupported worker types fail before Output admission. Decimal values up to 18 digits undergo precision and scale checks before Parquet encoding.

Focused tests include `test/unit/visual-prep.test.ts`, `test/pg/visual-prep.test.ts`, `test/docker/visual-prep.test.ts` and `frontend/scripts/visual-prep-server.test.mjs`. The Docker test uses an existing runtime image in a dedicated network-isolated container and leaves installations untouched.

## Full Visual Data Prep (DAT-281)

### Join, Combine and Code

Join supports Inner, Left, Right and Full joins and matches columns by position. With *Match case* disabled, text keys ignore case and leading or trailing whitespace. Duplicate right-side column names gain the `right_` prefix. Combine supports Union, Intersect and Except with Distinct or All. It matches by position or, for Union only, by name. *Allow missing columns* fills gaps with nulls.

Code accepts a single `SELECT` or `WITH` reading only its inputs by operator name, such as `aggregate_2`. The server rejects other commands, `;`, unterminated strings and non-input tables. Preview detects Code output columns and stores them in `config.columns`. Compiled SQL casts these columns and downstream operators require them to compile. During Run all, DuckDB has no local filesystem access and its configuration is locked.

### Import file and Export

`POST /v1/visual-preparations:import` accepts `{fileName, content}` from a `.designer.ipynb` file (Jupyter nbformat 4, up to 640 KB) and creates the preparation just like New. Designer files contain one code cell per operator, with a triple-quoted YAML header and generated code. `visual-prep-designer.ts` translates each operator. Unsupported features such as Python, visualizations, AI functions and volume files return 422 with a reason, leaving no partial import. Legacy Datacube files with the graph in `metadata.datacube` still work.

`GET /v1/visual-preparations/{id}/export` writes the same Designer format using the shared reader and writer. Table Source, Filter, Select, Rename, descending Sort, Sum/Average, Join and Output use Designer templates. Features requiring Spark SQL for exact representation use the SQL operator and read inputs by name. These include Limit, ascending Sort with nulls last, Count, Combine, the sample Source and Code itself.

On reimport, operators the reader cannot map directly become Code with equivalent SQL, including Rename, Filter *contains* and SQL operators. Combine by name enumerates input columns because Spark SQL lacks `UNION BY NAME`. Export therefore returns 422 if an upstream Code operator has undetected columns. The real DuckDB test in `test/docker/visual-prep-export.test.ts` checks identical results at every operator after export and reimport.

### Imported Code

Designer files omit SQL columns. The UI uses Preview to detect columns on each Code that feeds another operator, one at a time in graph order.

- Import saves the preparation with detected columns before opening.
- Preview of a downstream operator creates a draft.
- Run all on a saved version saves the detected columns just like Save and runs the new version.

If the user lacks execution permission or Preview fails, the preparation opens unchanged and Code prompts for Preview.

### Schedule and favorites

Schedule creates a job with a `visual_preparation` task (`visualPreparation.id`). Each execution rereads the preparation and performs Run all on the most recent saved version as the job owner. Scheduling requires permission to run it. Parameters, runtime selection and Loop over this task are unavailable. The UI lists jobs that run this preparation and creates new ones. Pause, edit and deletion live in Jobs & Pipelines.

The star uses `PUT/DELETE /v1/favorites/pipeline/{id}`. The list and Recents identify preparations as `visual_preparation` so they open in Visual data prep.

Tests include `test/unit/visual-prep-operators.test.ts`, `test/docker/visual-prep-operators.test.ts`, `platform/api/test/pg/dat281-visual-prep.test.ts` and `frontend/scripts/visual-prep-bodies.test.mjs`.
