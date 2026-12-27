# Capability catalog coverage · DAT-197

HTTP contract digest `sha256:8b29628caee05a07500eb9a9c8f799ec0e62ca8e818d3a0aa817e2183c2ff2d0`. Version `sha256:9f5d1f41379dc620068f43351e96f823d13e8cc5e681277e73b6ae6fffe215f6`.

The reviewed list in pilot.json (tess-t4-pilot-v1) contains **6 eligible operations**.
The manifest covers **6/6**. The Fastify test checks that the handlers exist. This report makes no claims about authorization, execution or model quality.

## Pilot

| Operation | Reviewed mode | Owner |
|---|---|---|
| GET /v1/pipelines/{id}/versions/{version} | read | Transformation |
| GET /v1/runs/{id} | read | Foundation |
| GET /v1/runs/{id}/attempts/{attemptId} | read | Foundation |
| POST /v1/dashboards | proposal-only | Applications |
| POST /v1/database-connections | proposal-only | Data |
| POST /v1/database-connections/{id}/ingestions | proposal-only | Data |

## Scope and exclusions

- **Error logs** — Coverage is limited to structured run failures and attempt metadata. No public operation exposes stdout or stderr. Downloading and interpreting raw logs requires a dedicated contract and handler. Owner: Foundation.
- **Write proposals** — The checks only verify that catalog entries match the API contract and registered handlers. The target routes write directly. Execution remains disabled until proposals and human approval bound to the input and preview digests are implemented. Owner: Tess + Applications + Data.
- **Other scenarios** — The pilot excludes MCP, routing, memory, action execution, publishing and integration of the catalog with Tess. Owner: Tess.

## Reviewed HTTP endpoints outside the pilot

Every route in runs, pipelines, ingestion and dashboards must appear in the pilot or in this list. The test fails for an unclassified route.

| Excluded operation | Reason | Owner |
|---|---|---|
| POST /zerobus/v1/tables/{table}/insert | The pilot does not submit records directly using service credentials. | dados |
| POST /v1/custom-connectors/presets/kafka | Installing the Apache Kafka connector definition and configuring continuous ingestion are outside the pilot. | dados |
| POST /v1/custom-connectors/presets/dicomweb | Installing the DICOMweb connector definition and configuring clinical data ingestion are outside the pilot. | dados |
| POST /v1/custom-connectors/presets/hl7-v2 | Installing the HL7 v2 connector definition and configuring clinical data ingestion are outside the pilot. | dados |
| POST /v1/custom-connectors/presets/fhir-r4 | Installing the FHIR R4 connector definition and configuring clinical data ingestion are outside the pilot. | dados |
| POST /v1/custom-connectors | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-connectors | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-connectors/{id} | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-connections | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-connections | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-connections/{id} | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-connections/{id}/test | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-connections/{id}/describe | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-connections/{id}/ingestions | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-ingestions/{id} | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-schedules | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-schedules | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| GET /v1/custom-schedules/{id} | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-schedules/{id}/pause | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| POST /v1/custom-schedules/{id}/resume | The pilot excludes ingestion with user-supplied Python code, including secret storage, execution and destination configuration. | dados |
| DELETE /v1/compute-pools/{id} | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| DELETE /v1/dashboards/{id} | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| DELETE /v1/dashboards/{id}/schedules | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| DELETE /v1/declarative-pipelines/{id} | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/compute-pools | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| GET /v1/compute-pools/{id} | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| GET /v1/connectors | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/connectors/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/dashboards | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| GET /v1/dashboards/{id} | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| GET /v1/dashboards/{id}/draft | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| GET /v1/dashboards/{id}/schedules | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| GET /v1/dashboards/{id}/versions/{version} | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| GET /v1/database-connections | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/database-connections/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/database-connections/{id}/schemas | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/database-connections/{id}/tables | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/database-ingestions/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/declarative-pipelines | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/declarative-pipelines/{id} | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/declarative-pipelines/{id}/events | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/declarative-pipelines/{id}/graph | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/declarative-pipelines/{id}/updates | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/declarative-pipelines/{id}/updates/{updateId} | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/engines | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| GET /v1/engines/{id}/capabilities | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| GET /v1/ingestions | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/ingestions/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/ingestion-uploads/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/object-storage-connections | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/object-storage-connections/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/object-storage-ingestions/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/object-storage-operations/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/object-storage-operations/{id}/content | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/object-storage-schedules | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| GET /v1/volumes/{id}/external-operations/{operationId} | The database ingestion proposal uses SecretRef and excludes external volume operations such as listing, downloading and uploading files or creating and deleting folders. | Data |
| GET /v1/volumes/{id}/external-operations/{operationId}/content | The database ingestion proposal uses SecretRef and excludes external volume operations such as listing, downloading and uploading files or creating and deleting folders. | Data |
| GET /v1/pipelines | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/pipelines/{id}/runs | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/pipelines/executions/{id} | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| GET /v1/runs | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| PATCH /v1/compute-pools/{id} | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| PATCH /v1/dashboards/{id} | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| PATCH /v1/declarative-pipelines/{id} | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/compute-pools | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/compute-pools/{id}/start | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/compute-pools/{id}/stop | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/connectors | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/dashboards/{id}/discard | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/unpublish | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/draft | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/publish | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/schedules | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/schedules/pause | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/schedules/resume | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/widgets/{widgetId}:read | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/dashboards/{id}/widgets/{widgetId}/runs | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| POST /v1/database-connections/{id}/test | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/declarative-pipelines | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/declarative-pipelines/{id}/updates | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/declarative-pipelines/{id}/updates/{updateId}/stop | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/ingestions | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/ingestions/{id}/drift-decision | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/ingestion-uploads | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/ingestion-uploads/{id}/complete | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| PUT /v1/ingestion-uploads/{id}/chunks/{offset} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| DELETE /v1/ingestion-uploads/{id} | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/internal/engines/{id}/submit | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/internal/runs/{id}/commit | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/internal/runs/{id}/heartbeat | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/object-storage-connections | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-connections/{id}/fetch | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-connections/{id}/ingest | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-connections/{id}/list | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-connections/{id}/test | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-schedules | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-schedules/{id}/pause | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/object-storage-schedules/{id}/resume | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/volumes/{id}/external-operations | The database ingestion proposal uses SecretRef and excludes external volume operations such as listing, downloading and uploading files or creating and deleting folders. | Data |
| POST /v1/pipelines | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/pipelines/{id}/executions | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/pipelines/{id}/versions | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/pipelines/{id}/versions/{version} | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/pipelines/{id}/versions/{version}/publish | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/pipelines/executions/{id}/advance | The pilot explains a selected pipeline version. It excludes pipeline listings, edits, execution and events. | Transformation |
| POST /v1/runs | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| POST /v1/runs/{id}/cancel | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| PUT /v1/dashboards/{id}/tags | The pilot only proposes a new dashboard draft. Viewing, editing, publishing, managing widgets and scheduling are outside its scope. | Applications |
| PUT /v1/database-connections/{id}/password | The pilot only proposes database ingestion using SecretRef. Other connectors, uploads, inspection and load management are outside its scope. | Data |
| POST /v1/connectors/{id}/lifecycle | The pilot reads run and pipeline details and proposes dashboards and database ingestion using SecretRef. Connector management, including archival, restoration and deletion, is outside its scope. | Data |
| POST /v1/connectors/{id}/start | Start submits an existing connector for execution. The pilot only proposes database ingestion using SecretRef and cannot start a connector. | Data |
| POST /v1/connectors/{id}/start-objects | This operation starts reading objects the caller previously selected in S3. The pilot cannot start a connector. | Data |
| GET /v1/engines/{id}/sizes | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| PUT /v1/compute-pools/{id}/owner | Read-only diagnostics exclude compute management, run admission and run control. | Foundation |
| GET /v1/database-schedules | The pilot only proposes database ingestion using SecretRef. Creating and managing ingestion schedules are outside its scope. | Data |
| POST /v1/database-schedules | The pilot only proposes database ingestion using SecretRef. Creating and managing ingestion schedules are outside its scope. | Data |
| GET /v1/database-schedules/{id} | The pilot only proposes database ingestion using SecretRef. Creating and managing ingestion schedules are outside its scope. | Data |
| POST /v1/database-schedules/{id}/pause | The pilot only proposes database ingestion using SecretRef. Creating and managing ingestion schedules are outside its scope. | Data |
| POST /v1/database-schedules/{id}/resume | The pilot only proposes database ingestion using SecretRef. Creating and managing ingestion schedules are outside its scope. | Data |
| GET /v1/odata-connections | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| POST /v1/odata-connections | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/odata-connections/{id} | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| POST /v1/odata-connections/{id}/test | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/odata-connections/{id}/schemas | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/odata-connections/{id}/tables | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| POST /v1/odata-connections/{id}/ingestions | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/odata-ingestions/{id} | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| PUT /v1/odata-connections/{id}/password | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/odata-schedules | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| POST /v1/odata-schedules | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/odata-schedules/{id} | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| POST /v1/odata-schedules/{id}/pause | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| POST /v1/odata-schedules/{id}/resume | Under DAT-286, the owner explicitly manages OData connections, discovery and ingestion outside the six pilot scenarios. | dados |
| GET /v1/hosted-apps/{name}/resources | Under DAT-279, the human responsible for the app manages its resource bindings outside the six pilot scenarios. | aplicacoes |
| PUT /v1/hosted-apps/{name}/resources | Under DAT-279, granting resources to the app identity requires an explicit decision outside the six pilot scenarios. | aplicacoes |
| GET /v1/hosted-apps | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| POST /v1/hosted-apps | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| GET /v1/hosted-apps/{name} | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| DELETE /v1/hosted-apps/{name} | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| GET /v1/hosted-apps/{name}/deployments | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| POST /v1/hosted-apps/{name}/deployments | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| POST /v1/hosted-apps/{name}/start | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| POST /v1/hosted-apps/{name}/stop | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| GET /v1/hosted-apps/{name}/logs | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| POST /v1/hosted-apps/{name}/tickets | Under DAT-279, people control the app runtime and use tickets to open apps. Both activities are outside the six pilot scenarios. | aplicacoes |
| GET /v1/hosted-apps/{name}/user-authorization | Reading app authorization settings is outside the diagnostic and proposal workflows in the pilot. | aplicacoes |
| PUT /v1/hosted-apps/{name}/user-authorization | Changing app authorization settings requires a separate decision by the app owner. | aplicacoes |
| PUT /v1/hosted-apps/{name}/user-authorization/consent | Only the user can grant consent to the app. The pilot cannot consent on the user's behalf. | aplicacoes |
| DELETE /v1/hosted-apps/{name}/user-authorization/consent | Revoking consent is a user decision outside the pilot. | aplicacoes |
| GET /v1/database-drivers | Driver discovery is separate from proposing a database connection or ingestion. | dados |
| PATCH /v1/database-connections/{id} | The pilot can propose a new database connection but cannot modify an existing connection. | dados |
| GET /v1/foreign-catalogs | Listing foreign catalogs is a discovery task outside the database ingestion proposal. | dados |
| POST /v1/foreign-catalogs | Creating a foreign catalog configures federated access and is outside the database ingestion proposal. | dados |
| GET /v1/foreign-catalogs/{name} | Inspecting a foreign catalog is outside the database ingestion proposal. | dados |
| GET /v1/foreign-catalogs/{name}/tables | Discovering tables in a foreign catalog is outside the database ingestion proposal. | dados |
| GET /v1/foreign-catalogs/{name}/tables/{schema}/{table} | Inspecting foreign table metadata is outside the database ingestion proposal. | dados |
| GET /v1/managed-connectors | Browsing the managed connector registry is outside the database ingestion proposal. | dados |
| POST /v1/managed-connectors/{id}/prepare | Preparing a managed connector is a separate setup step outside the database ingestion proposal. | dados |
| GET /v1/custom-connections/{id}/oauth | Checking OAuth status belongs to the managed connector authorization flow, which the pilot excludes. | dados |
| PUT /v1/custom-connections/{id}/oauth/app | Configuring an OAuth application requires separate credential management outside the pilot. | dados |
| GET /v1/custom-connections/{id}/oauth/start | Starting an interactive OAuth authorization flow requires user participation outside the pilot. | dados |
| DELETE /v1/custom-connections/{id}/oauth | Removing an OAuth authorization changes access to a connector and is outside the pilot. | dados |
| GET /v1/managed-connectors/oauth/callback | The OAuth callback completes the interactive authorization flow and is outside the pilot. | dados |

## Separate inventory

The file operations.json lists **1169 OpenAPI operations**. They do not count toward either side of the coverage ratio. A route alone does not make an operation a tool.
Other modules have not been reviewed for this pilot. Tess and the respective domain owners will review them separately.

All capabilities have executionEnabled=false. Write operations only propose changes. Future approvals and adapters must pin the underlying content and digest and recheck current authority and digests.
