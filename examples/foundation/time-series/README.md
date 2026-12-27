# Humidity in the collection reserve (DAT-122)

Use `units.csv` and `climate.csv` from the fictional foundation package. The sample contains no real measurements. The time series links dataset observations to each unit through `unit_id` without creating a separate object per measurement.

## Check the mapping

1. Load the package in a prepared installation using [the main walkthrough](../README.md). Keep the receipt to locate the datasets. These steps start no containers and leave the installation on port 8470 unchanged.
2. After publishing `climate.csv`, the loader adds **humidity** to **Unit (example)** (`example-unit`) automatically. Resume an earlier load with the same receipt. The loader checks revisions and idempotency to prevent duplicate datasets and observations.
3. Open **Ontology Manager → Unit (example) → Properties**. Verify the API name `humidity`, display name `Relative humidity (example)`, unit `%` and series ID property `unit_id`.
4. Inspect the dataset published from `climate.csv`. Its series ID column is `unit_id`, timestamp column is `observed_at` and value column is `relative_humidity`, a decimal with precision 6 and scale 2. The mapping is fixed and the metadata is editable. If `humidity` already uses a different mapping, the loader rejects the update and preserves the definition. It also rejects types changed outside the receipt.

## Check readings and access

1. Open **EX-U03** in Object Explorer. In **Time series**, select **2026-10-29 09:00 → 2026-10-29 17:00 UTC**. After indexing, verify the eight values **48, 49, 55, 67, 72, 65, 56, 50**. Peak humidity is **72% at 13:00 UTC**. The table preserves exact values and the chart leaves gaps unfilled.
2. Set the range to **11:00 → 14:00 UTC**. You should see **55, 67, 72**. The start is inclusive and the end exclusive. Open **EX-U01** and **EX-U02**. Each should show an empty series without readings from EX-U03. A source awaiting indexing should display that state explicitly.
3. Return to the Manager, edit the display name or unit, save and inspect the series after projection. Editing other type metadata should preserve the time series mapping. Removing the property should preserve the dataset.
4. With two test sessions, restrict read access to the time series property, the key or the source value column. The restricted session must receive no points, counts, snapshot or series state. A rejected query should clear earlier results from the interface. Restore permissions when finished.

## Query API

Send `POST /v1/objects/{objectId}/time-series/{property}/query` with `from`, `to`, `limit` (1–1,000) and an optional `cursor`. The API returns observations in ascending order for `[from,to)`. Follow `nextCursor` until it is `null`. The interface loads 1,000 points per page up to 10,000 points, then indicates when to narrow the range. A change in generation, object revision or policy invalidates the cursor.

Quiver's earlier time aggregation still counts and groups objects. This series reads a separate observation dataset.

Automated tests use dedicated fixtures to verify microseconds, duplicate timestamps with equivalent offsets, atomic replacement, empty sources, RLS, revocation and the HTTP contract. Visual validation still requires running these steps in a browser.
