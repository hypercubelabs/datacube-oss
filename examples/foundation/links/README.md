# Exhibitions and items in a fictional collection

This DAT-114 extension uses fictional records marked with `is_example` and `sample_label`. It preserves the base foundation package's load and receipt.

1. Follow [the main walkthrough](../README.md) to load the package into an authorized isolated installation. The `example-collection-item` type uses IDs from `../collection.csv`.
2. In Catalog, import `exhibitions.csv` as a table. Use strings for `exhibition_id`, `title` and `sample_label`, and boolean for `is_example`. Create `example-exhibition` with key `exhibition_id` and title `title`.
3. Import `exhibition-items.csv` as a separate table. Use string keys `exhibition_id` and `item_id`, date fields `loan_start` and `loan_end`, and the same marker types as above. Publish the snapshot and wait for ingestion to finish.
4. Open **Ontology Manager → Link types → Create link type**. Set **From** to **Exhibition (example)**, **To** to **Collection item (example)** and **Join method** to **Join table dataset**. Select the join table, map both keys and choose `loan_start` and `loan_end` as properties. Use **Items** as the link name from an exhibition and **Exhibitions** as the inverse.
5. Save and check the results. Each exhibition shows two items. EX-I001 belongs to two exhibitions. Dates come from each join row. Publish another version of the join dataset with a changed date and confirm the relationship updates without duplicating the pair.

Each pair must be unique. Model a loan as a separate object to represent repeated loans between the same endpoints. The dataset determines the links, so Actions cannot edit them. Readers need access to both endpoints and current, unmasked, unfiltered read access to the dataset keys.

Visual validation remains pending. Use an isolated test instance and leave existing installations on ports 8470 and 8480 unchanged.
