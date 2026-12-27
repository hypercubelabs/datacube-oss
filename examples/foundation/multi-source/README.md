# Foundation sample with multiple sources and writeback

Every row contains fictional data marked `is_example=true` and `sample_label=Fictional foundation sample`. This sample splits the six foundation items between two sources with identical schemas. Use a dedicated, isolated test instance. Leave the installation on port 8470 unchanged.

| File | Keys | Purpose |
|---|---|---|
| `items-a.csv` | EX-I001 through EX-I003 | First source |
| `items-b.csv` | EX-I004 through EX-I006 | Second source |
| `items-a-moved.csv` | EX-I001 and EX-I002 | Replace the first source when moving EX-I003 |
| `items-b-moved.csv` | EX-I003 through EX-I006 | Replace the second source during the same move |
| `items-b-duplicate.csv` | EX-I001 and EX-I004 through EX-I006 | Intentional duplicate that must block projection |

## Walkthrough

1. Import `items-a.csv` and `items-b.csv` as two new tables through the CSV ingestion flow. Use `item_id` as a string key, `insured_value` as decimal, `is_example` as boolean and strings for the remaining fields. Wait for both datasets to finish publishing.
2. Create `example-multi-item` from the first table. Under **Data sources → Add data source**, select the second table. Once projection finishes, Explorer should show six objects with their original keys. The tab should show both sources and their snapshots.
3. Add a string operational property called `inspection_note` and a concrete Action that changes it. Under **Data sources → Create writeback dataset**, select an authorized catalog and schema and enter a new table name such as `example_item_edits`. This destination stores edits exclusively for this type. Keep it separate from the input sources.
4. Propose, approve and invoke the Action on EX-I003 with the note `Example inspection completed`. Verify the value on the object. Refresh the writeback status until it reads **Published**, then inspect the object's physical row, revision and `properties_json` in Catalog. **Waiting to publish** and **Publishing** still indicate work in progress.
5. Publish both `*-moved.csv` files to their respective sources, reusing the same datasets. After projection, six objects should remain. EX-I003 should retain its identity and note and now come from the second source. Temporary duplication or absence during the move can delay projection. Check the final result once both sources have updated.
6. Publish `items-b-duplicate.csv` to the second source. The duplicate EX-I001 key must reject the whole projection while preserving the previous objects and edit. Restore `items-b-moved.csv` and wait for recovery.
7. Remove one source on the tab. The remaining source is promoted if needed. The last source cannot be removed. Check that objects exclusive to the removed source disappear from the projection. The next writeback publication should reflect only valid edits according to the recorded operation.

## Writeback behavior

Writeback overlays operational property edits on the source data. It does not copy all input rows. Removal during reprojection publishes `operation=delete` and preserves history.

For types with writeback enabled, this version rejects manual object creation and deletion, manual link editing and operational properties containing media or attachments, including nested values. The configuration screen explains these restrictions. Partial object readers receive no automatic grant to read the dataset's complete JSON. Simulated and reverted Actions must never trigger publication.

Publication requires a configured dispatcher, storage and physical catalog. The interface queries the actual worker state.

## Automated checks and limitations

Focused checks cover identity, atomic rejection of duplicates, snapshot freshness, isolation, permissions and recovery after publication failure. The adapter check uses PyIceberg with a local SQL catalog and actual Parquet files. It verifies preservation of TypedValues, integers above 2^53 and decimals in JSON, empty publication, history retention and rejection of a stale base. End-to-end Polaris/S3 testing and browser verification of the test installation remain separate checks.
