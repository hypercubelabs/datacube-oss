# Collection item interface with four fictional implementations

This DAT-113 extension uses fictional CSVs. Every row contains `is_example=true` and `sample_label=Fictional foundation sample`. The extension preserves the base package's data load and receipt. Use an isolated test installation and leave the active installation on port 8470 unchanged.

## Prepare the object types

In Catalog, import `documents.csv`, `photos.csv`, `plans.csv` and `objects.csv` as tables. Use strings for keys, titles and `sample_label` and a boolean for `is_example`. Create the types below, map both source properties and add a nullable string operational property called `loan_status` to each type.

| Sample type | Key | Title | File |
|---|---|---|---|
| `example-document` | `document_id` | `document_title` | `documents.csv` |
| `example-photo` | `image_code` | `caption` | `photos.csv` |
| `example-plan` | `plan_code` | `plan_title` | `plans.csv` |
| `example-object` | `item_number` | `item_name` | `objects.csv` |

1. Import `../links/exhibitions.csv` and create `example-exhibition` with key `exhibition_id`. Use **this directory's** `exhibition-items.csv` as the join dataset. Its five pairs are independent of the earlier extension. Keep that dataset intact. Use string keys `exhibition_id` and `item_id`, date fields `loan_start` and `loan_end`, and the same marker types as above.
2. On each of the four types, create a many-to-many `exhibitions` link to `example-exhibition` through this dataset. Map the source key to `item_id` and the target key to `exhibition_id`. Add `loan_start` and `loan_end` as attributes. EX-I001 appears in two exhibitions. Each other item appears in one.
3. Create and publish one concrete Action type per object type. Each accepts an object receiver `target` of its own type and a required string value parameter `new_status`. The rule sets `target.loan_status` from `new_status`. Use neither writeback nor an external function.

## Publish the interface

Open **Ontology Manager → Interfaces → New interface**. Set the API name to `example_collection_item` and display name to `Collection item (example)`. Define the following required members and publish the interface.

| Member | Definition |
|---|---|
| `item_code`, `title` | Non-nullable strings |
| `status` | Nullable string |
| `exhibitions` | Many-to-many link to `example-exhibition` |
| `update_status` | Action with a required non-nullable string parameter `status` |

On each object's **Interfaces** tab, implement the published interface version. Map `item_code` to the local key, `title` to the local title and `status` to `loan_status`. Map `exhibitions` to the local link. Bind `update_status` to the concrete published Action with receiver `target` and map the shared input `status` to `new_status`. Save a new version of each type.

## Verify behavior

1. Open the interface's **Objects** tab. Confirm four concrete identities and common columns. Check that a **contains** filter on the title searches all types. Sort, paginate and open each object.
2. Open `exhibitions` to read the dates from the join rows. From an object row, propose `update_status` with `On loan`. Complete proposal, approval and invocation. Verify `loan_status` on the concrete object.
3. Adopt each new interface version explicitly. Publishing a new Action version makes the previous binding stale for **new** proposals. Reopen the implementation and select the current version before retrying. Check rejection of missing members, incompatible shapes, revoked access and concurrent revisions.

These contract names are examples you can choose in the interface. The package does not install the objects automatically. Visual verification remains pending. Fixture tests alone do not exercise a loaded installation and live worker.
