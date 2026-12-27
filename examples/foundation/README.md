# Foundation example

This fictional dataset takes you from Catalog to Ontology Manager and Object Explorer using the Datacube APIs. No record represents a real person, institution, collection or measurement. Each row includes `is_example=true` and `sample_label=Fictional foundation sample`. Object types and names also include `example`. The walkthrough uses fixed values and a reference date of **October 30, 2026**.

| File | Rows | Key | Contents |
|---|---:|---|---|
| [units.csv](units.csv) | 3 | `unit_id` | Fictional locations and coordinates |
| [collection.csv](collection.csv) | 6 | `item_id` | Objects, condition and insured value |
| [loans.csv](loans.csv) | 3 | `loan_id` | One overdue, one active and one returned loan |
| [climate.csv](climate.csv) | 8 | `reading_id` | Reserve temperature and humidity readings in UTC |

The other three files reference `units.csv` through `unit_id`. Climate readings are objects with a **Unit** relationship. Loans reference items in the collection through `item_id`. The loader adds a **humidity** series to **Unit (example)**, linking it to the published climate dataset without duplicating measurements. Follow the [time series walkthrough](time-series/README.md) to check all eight readings for reserve EX-U03. `manifest.mjs` contains schemas and requests accepted by the v1 contracts.

## Check the files offline

Use Node.js 24 from the repository root. These commands work without installing Datacube or accessing the network.

```powershell
node examples/foundation/load.mjs --check
node --test examples/foundation/load.test.mjs
```

## Load an isolated test installation

The test installation needs a configured API, authentication, storage, ingestion engine and worker, and ontology projection. Use an existing identity with permission to create and read connectors, datasets and object types. The loader leaves identities and permissions unchanged.

Set `DATACUBE_TOKEN` through a private local mechanism. Never paste credentials into shared commands, documents or logs. Supply the API base URL. The local installation serves the API at `http://127.0.0.1:8470` without an `/api` suffix. Installations behind a proxy may require `/api`. The state file belongs to one identity, tenant, workspace, data version and URL.

Use this example only after provisioning the corresponding isolated installation.

```powershell
node examples/foundation/load.mjs --url http://127.0.0.1:8499/api --state .local/foundation-receipt.json
```

The loader **refuses ports 8470 and 8480 by default** to prevent accidental sample imports into an active installation. To load the local installation on port 8470 deliberately, use the root URL and add `--allow-installation`.

```powershell
node examples/foundation/load.mjs --url http://127.0.0.1:8470 --state .local/foundation-receipt.json --allow-installation
```

The loader supports the file ingestion types text, integer, decimal, boolean, date and timestamp. Fractional numbers use decimal. It never installs or starts containers or selects a destination automatically.

### What the loader does

1. Validate the files, read the session and write the receipt before creating data.
2. Submit each CSV through `/v1/connectors` and `/v1/ingestions` and wait for complete publication with no quarantined rows.
3. Create four types through `/v1/object-types` for units, collection items, loans and **Climate reading (example)**. Verify object IDs and example markers through the API.
4. Link `example-climate-reading` to a unit using the `unit` relationship on `unit_id` (DAT-155). An Automation can then detect high humidity and propose an Action. The dataset also continues to supply the unit's time series (DAT-122).

The Loan, Collection item and Climate reading types each have one initially empty operational property, respectively `loan_status`, `image_release_decision` and `inspection_status`. Actions and Functions can update only these properties. The CSV-backed columns remain read-only.

The loader automatically upgrades receipts from earlier package versions using additive changes. If a dataset lacks a new column such as `image_release`, the loader creates a second connector for the same table in `replace` mode with the `nullable_addition` policy. Using `append` would duplicate keys. The new CSV upload enters `drift_pending` and the loader selects `evolve` to upgrade the schema from 1.0 to 1.1 on the same dataset. It then creates a new version of the type with the additional properties and adds any missing types, including Climate reading.

Repeating a completed load leaves the data unchanged. When a request fails, the error includes the server code and fields without the token. A separate idempotency key for each step survives interruptions between receiving a response and writing the receipt.

### Resume and verify

After an interruption or unavailable worker, repeat **the same command with the same state file**. Completed steps stay intact. Keep the receipt until the test is complete and protect it because it contains environment identifiers. There is no automatic reset or cleanup. Use a new receipt for a fresh test installation. Existing `example-*` types without their original receipt cause a conflict without overwriting data.

In the browser, open Catalog and inspect all four datasets. Search for `example` in Ontology Manager and check the counts of three units, six items and three loans. Open each type in Explorer. Verify `is_example`, the properties, loan EX-L001 and the peak humidity of 72% in the climate dataset. Run the command again and check that IDs are unchanged. Record installation and visual verification separately from the automated loader tests.

## Sample Action for marking a loan returned (DAT-150)

The Workshop **Form** widget can use `actions/mark-loan-returned.json` with **Loan (example)**. The Action accepts a loan and sets its operational status to `Returned`. It rejects a loan that has already been returned. Publish it **after loading the data**, once `example-loan` exists. In PowerShell, use a locally configured `DATACUBE_TOKEN` and keep the value private.

```powershell
$h = @{ Authorization = "Bearer $env:DATACUBE_TOKEN"; 'Idempotency-Key' = 'example-mark-loan-returned-1'; 'Content-Type' = 'application/json' }
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8470/v1/action-definitions -Headers $h -InFile examples/foundation/actions/mark-loan-returned.json
```

Repeating the command with the same key creates no duplicates. Check that `example-mark-loan-returned` appears as published in Actions. In Workshop, select this Action in a Form widget, select EX-L001 and submit. **Loan status** changes to Returned. The CSV's `status` column stays unchanged.

### Publish Actions through the loader (DAT-153)

The publication route requires a token. A browser session alone cannot publish Actions. Add `--with-actions` to the load command and set `DATACUBE_TOKEN` locally. After loading and verifying the object types, the loader publishes Functions from `examples/foundation/functions/` and then Actions from `examples/foundation/actions/`. It checks the server before creating resources and records the results in `--state` so subsequent runs avoid duplicates.

```powershell
node examples/foundation/load.mjs --url http://127.0.0.1:8470 --state .local/foundation-receipt.json --allow-installation --with-actions
```

### Sample Function and an Action that uses it (DAT-155)

`functions/example-return-loan.json` defines **Return loan (example)** with code in `example-return-loan.ts`. The Function takes a loan and returns a list of changes setting `loan_status` to Returned. With `--with-actions`, the loader creates `ofn-exampleReturnLoan`, publishes version 1.0.0 and saves its receipt under `functions` in the state file. It checks the server first to prevent duplication.

The loader then publishes `actions/return-loan-with-function.json` as **example-return-loan-with-function**. The **Calculate with Function** rule pins version 1.0.0. If a Function does not return a change list, Action publication fails and the interface displays the server message “This Function does not return a list of changes, so it cannot calculate a rule.”

Choose **Actions → example-return-loan-with-function → Propose** and select loan EX-L001. Look for `loan_status → Returned` and “Calculated by Function … v1.0.0 · 1 change” in the preview. Approve and apply.

### High humidity automation (DAT-155)

Use **Climate reading (example)** and `actions/propose-inspection.json` (**example-propose-inspection**) to create an Automation in Automate. Each reading belongs to a unit.

1. Set the condition to **Objects added to or modified in** the **Climate reading (example)** type and filter for `relative_humidity` above 70.
2. Choose **example-propose-inspection** as the effect. Map the triggering object to `reading`.
3. Optionally add a notification destination.
4. After loading, reading EX-C005 (72%) triggers the proposal. On approval, `inspection_status` changes to “Inspection proposed”. The **Unit** link opens EX-U03.

### Sample webhook destination

The dedicated notification proxy accepts HTTPS and public IPs only. A receiver on `localhost` cannot receive the notification. To test delivery, expose a test receiver over HTTPS through a tunnel or a webhook capture service. Ask the operator to add `host:443` to `DATACUBE_NOTIFICATION_HOSTS` and restart the service. Under **Settings → Notifications**, create a Webhook destination with that URL. Use it in an Action's **Side effects after approval** or as an Automation effect. The receipt shows Queued, Delivered or the failure reason. The sample package contains no webhook URL or secret.
