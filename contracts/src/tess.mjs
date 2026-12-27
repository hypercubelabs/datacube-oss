import { tessAssistant } from './tess-assistant.mjs';
import { mediaExtraction } from './media-extraction.mjs';
import { documentParsing } from './document-parsing.mjs';
// Aditivo DAT-44.
export const tess = {
  ...mediaExtraction,
  ...documentParsing,
  "TessAgentSpec": {
    "type": "object",
    "properties": {
      "id": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
      },
      "instructions": {
        "type": "string",
        "minLength": 1,
        "maxLength": 16000
      },
      "modelPolicy": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
      },
      "tools": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "name": {
              "enum": [
                "object",
                "relation",
                "saved_query",
                "dataset",
                "policy_search",
                "semantic_search",
                "memory_recall",
                "find_tables",
                "run_sql",
                "propose_action",
                "query_objects",
                "call_function"
              ]
            },
            "maxCalls": {
              "type": "integer",
              "minimum": 1,
              "maximum": 16
            }
          },
          "required": [
            "name",
            "maxCalls"
          ],
          "additionalProperties": false
        },
        "maxItems": 12
      },
      "scope": {
        "type": "object",
        "properties": {
          "objectTypes": { "type": "array", "items": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" }, "maxItems": 8 },
          "indexIds": { "type": "array", "items": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" }, "maxItems": 8 },
          "actions": { "type": "array", "items": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" }, "maxItems": 8 },
          "datasets": { "type": "array", "items": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" }, "maxItems": 64 },
          "functions": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$" }, "version": { "type": "string", "pattern": "^(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})$" } }, "required": ["id", "version"], "additionalProperties": false }, "maxItems": 8 }
        },
        "additionalProperties": false
      },
      "maxSteps": {
        "type": "integer",
        "minimum": 1,
        "maximum": 16
      },
      "maxOutputTokens": {
        "type": "integer",
        "minimum": 64,
        "maximum": 4096
      },
      "classification": {
        "enum": [
          "public",
          "internal",
          "restricted"
        ]
      },
      "policyDocuments": {
        "type": "array",
        "items": {
          "type": "string",
          "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
        },
        "maxItems": 16
      },
      "memoryExtraction": {
        "type": "boolean"
      }
    },
    "required": [
      "id",
      "instructions",
      "modelPolicy",
      "tools",
      "maxSteps",
      "maxOutputTokens",
      "classification",
      "policyDocuments",
      "memoryExtraction"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  },
  "TessAgentVersion": {
    "type": "object",
    "properties": {
      "ref": {
        "$ref": "#/$defs/ResourceRef"
      },
      "spec": {
        "$ref": "#/$defs/TessAgentSpec"
      },
      "instructionsDigest": {
        "type": "string",
        "pattern": "^sha256:[a-f0-9]{64}$"
      }
    },
    "required": [
      "ref",
      "spec",
      "instructionsDigest"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  },
  "TessConversationRequest": {
    "type": "object",
    "properties": {
      "agent": {
        "$ref": "#/$defs/ResourceRef"
      }
    },
    "required": [
      "agent"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  },
  "TessDocumentRequest": {
    "type": "object",
    "properties": {
      "id": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
      },
      "title": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      },
      "text": {
        "type": "string",
        "minLength": 1,
        "maxLength": 16000
      },
      "classification": {
        "enum": [
          "public",
          "internal",
          "restricted"
        ]
      }
    },
    "required": [
      "id",
      "title",
      "text",
      "classification"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  },
  "TessDocument": {
    "type": "object",
    "properties": {
      "ref": {
        "$ref": "#/$defs/ResourceRef"
      },
      "document": {
        "$ref": "#/$defs/TessDocumentRequest"
      }
    },
    "required": [
      "ref",
      "document"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  },
  "TessStep": {
    "type": "object",
    "properties": {
      "kind": {
        "enum": [
          "model",
          "read",
          "propose_action"
        ]
      },
      "name": {
        "type": "string",
        "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
      },
      "inputDigest": {
        "type": "string",
        "pattern": "^sha256:[a-f0-9]{64}$"
      }
    },
    "required": [
      "kind",
      "name",
      "inputDigest"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  },
  "TessInvocation": {
    "type": "object",
    "properties": {
      "ref": {
        "$ref": "#/$defs/ResourceRef"
      },
      "agent": {
        "$ref": "#/$defs/ResourceRef"
      },
      "conversation": {
        "$ref": "#/$defs/ResourceRef"
      },
      "mode": {
        "enum": [
          "ask",
          "explain",
          "act"
        ]
      },
      "state": {
        "const": "succeeded"
      },
      "answer": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32000
      },
      "sources": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/Source"
        },
        "maxItems": 64
      },
      "steps": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/TessStep"
        },
        "maxItems": 64
      },
      "modelInvocations": {
        "type": "array",
        "items": {
          "$ref": "#/$defs/ResourceRef"
        },
        "maxItems": 16
      },
      "proposal": {
        "anyOf": [
          {
            "$ref": "#/$defs/ResourceRef"
          },
          {
            "type": "null"
          }
        ]
      },
      "requiresHumanApproval": {
        "const": true
      },
      "effects": {
        "const": 0
      },
      "memoryExtraction": {
        "enum": [
          "disabled",
          "skipped",
          "completed",
          "refused"
        ]
      }
    },
    "required": [
      "ref",
      "agent",
      "conversation",
      "mode",
      "state",
      "answer",
      "sources",
      "steps",
      "modelInvocations",
      "proposal",
      "requiresHumanApproval",
      "effects",
      "memoryExtraction"
    ],
    "additionalProperties": false,
    "description": "Additive DAT-44: limited execution, revalidated sources and Act only on proposal."
  }
};
export function tessPaths(paths) { Object.assign(paths, {
  "/v1/agents": {
    "post": {
      "operationId": "post__v1_agents",
      "tags": [
        "tess"
      ],
      "x-owner": "tess",
      "x-implementation-status": "implemented",
      "security": [
        {
          "sessionBearer": []
        }
      ],
      "parameters": [
        {
          "$ref": "#/components/parameters/RequestId"
        },
        {
          "$ref": "#/components/parameters/IdempotencyKey"
        }
      ],
      "responses": {
        "201": {
          "description": "Authorized Tess result.",
          "content": {
            "application/json": {
              "schema": {
                "$ref": "./datacube.schema.json#/$defs/TessAgentVersion"
              }
            }
          }
        },
        "400": {
          "$ref": "#/components/responses/Problem"
        },
        "401": {
          "$ref": "#/components/responses/Problem"
        },
        "403": {
          "$ref": "#/components/responses/Problem"
        },
        "404": {
          "$ref": "#/components/responses/Problem"
        },
        "409": {
          "$ref": "#/components/responses/Problem"
        },
        "422": {
          "$ref": "#/components/responses/Problem"
        },
        "503": {
          "$ref": "#/components/responses/Problem"
        }
      },
      "requestBody": {
        "required": true,
        "content": {
          "application/json": {
            "schema": {
              "$ref": "./datacube.schema.json#/$defs/TessAgentSpec"
            }
          }
        }
      }
    }
  },
  "/v1/agents/{id}/versions": {
    "post": {
      "operationId": "post__v1_agents__id__versions",
      "tags": [
        "tess"
      ],
      "x-owner": "tess",
      "x-implementation-status": "implemented",
      "security": [
        {
          "sessionBearer": []
        }
      ],
      "parameters": [
        {
          "$ref": "#/components/parameters/RequestId"
        },
        {
          "name": "id",
          "in": "path",
          "required": true,
          "schema": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
          }
        },
        {
          "$ref": "#/components/parameters/IdempotencyKey"
        }
      ],
      "responses": {
        "201": {
          "description": "Authorized Tess result.",
          "content": {
            "application/json": {
              "schema": {
                "$ref": "./datacube.schema.json#/$defs/TessAgentVersion"
              }
            }
          }
        },
        "400": {
          "$ref": "#/components/responses/Problem"
        },
        "401": {
          "$ref": "#/components/responses/Problem"
        },
        "403": {
          "$ref": "#/components/responses/Problem"
        },
        "404": {
          "$ref": "#/components/responses/Problem"
        },
        "409": {
          "$ref": "#/components/responses/Problem"
        },
        "422": {
          "$ref": "#/components/responses/Problem"
        },
        "503": {
          "$ref": "#/components/responses/Problem"
        }
      },
      "requestBody": {
        "required": true,
        "content": {
          "application/json": {
            "schema": {
              "$ref": "./datacube.schema.json#/$defs/TessAgentSpec"
            }
          }
        }
      }
    }
  },
  "/v1/conversations": {
    "post": {
      "operationId": "post__v1_conversations",
      "tags": [
        "tess"
      ],
      "x-owner": "tess",
      "x-implementation-status": "implemented",
      "security": [
        {
          "sessionBearer": []
        }
      ],
      "parameters": [
        {
          "$ref": "#/components/parameters/RequestId"
        },
        {
          "$ref": "#/components/parameters/IdempotencyKey"
        }
      ],
      "responses": {
        "201": {
          "description": "Authorized Tess result.",
          "content": {
            "application/json": {
              "schema": {
                "$ref": "./datacube.schema.json#/$defs/Conversation"
              }
            }
          }
        },
        "400": {
          "$ref": "#/components/responses/Problem"
        },
        "401": {
          "$ref": "#/components/responses/Problem"
        },
        "403": {
          "$ref": "#/components/responses/Problem"
        },
        "404": {
          "$ref": "#/components/responses/Problem"
        },
        "409": {
          "$ref": "#/components/responses/Problem"
        },
        "422": {
          "$ref": "#/components/responses/Problem"
        },
        "503": {
          "$ref": "#/components/responses/Problem"
        }
      },
      "requestBody": {
        "required": true,
        "content": {
          "application/json": {
            "schema": {
              "$ref": "./datacube.schema.json#/$defs/TessConversationRequest"
            }
          }
        }
      }
    }
  },
  "/v1/tess-documents": {
    "post": {
      "operationId": "post__v1_tess_documents",
      "tags": [
        "tess"
      ],
      "x-owner": "tess",
      "x-implementation-status": "implemented",
      "security": [
        {
          "sessionBearer": []
        }
      ],
      "parameters": [
        {
          "$ref": "#/components/parameters/RequestId"
        },
        {
          "$ref": "#/components/parameters/IdempotencyKey"
        }
      ],
      "responses": {
        "201": {
          "description": "Authorized Tess result.",
          "content": {
            "application/json": {
              "schema": {
                "$ref": "./datacube.schema.json#/$defs/TessDocument"
              }
            }
          }
        },
        "400": {
          "$ref": "#/components/responses/Problem"
        },
        "401": {
          "$ref": "#/components/responses/Problem"
        },
        "403": {
          "$ref": "#/components/responses/Problem"
        },
        "404": {
          "$ref": "#/components/responses/Problem"
        },
        "409": {
          "$ref": "#/components/responses/Problem"
        },
        "422": {
          "$ref": "#/components/responses/Problem"
        },
        "503": {
          "$ref": "#/components/responses/Problem"
        }
      },
      "requestBody": {
        "required": true,
        "content": {
          "application/json": {
            "schema": {
              "$ref": "./datacube.schema.json#/$defs/TessDocumentRequest"
            }
          }
        }
      }
    }
  },
  "/v1/tess-documents/{id}": {
    "get": {
      "operationId": "get__v1_tess_documents__id_",
      "tags": [
        "tess"
      ],
      "x-owner": "tess",
      "x-implementation-status": "implemented",
      "security": [
        {
          "sessionBearer": []
        }
      ],
      "parameters": [
        {
          "$ref": "#/components/parameters/RequestId"
        },
        {
          "name": "id",
          "in": "path",
          "required": true,
          "schema": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
          }
        }
      ],
      "responses": {
        "200": {
          "description": "Authorized Tess result.",
          "content": {
            "application/json": {
              "schema": {
                "$ref": "./datacube.schema.json#/$defs/TessDocument"
              }
            }
          }
        },
        "400": {
          "$ref": "#/components/responses/Problem"
        },
        "401": {
          "$ref": "#/components/responses/Problem"
        },
        "403": {
          "$ref": "#/components/responses/Problem"
        },
        "404": {
          "$ref": "#/components/responses/Problem"
        },
        "409": {
          "$ref": "#/components/responses/Problem"
        },
        "422": {
          "$ref": "#/components/responses/Problem"
        },
        "503": {
          "$ref": "#/components/responses/Problem"
        }
      }
    }
  },
  "/v1/agent-invocations/{id}": {
    "get": {
      "operationId": "get__v1_agent_invocations__id_",
      "tags": [
        "tess"
      ],
      "x-owner": "tess",
      "x-implementation-status": "implemented",
      "security": [
        {
          "sessionBearer": []
        }
      ],
      "parameters": [
        {
          "$ref": "#/components/parameters/RequestId"
        },
        {
          "name": "id",
          "in": "path",
          "required": true,
          "schema": {
            "type": "string",
            "pattern": "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
          }
        }
      ],
      "responses": {
        "200": {
          "description": "Authorized Tess result.",
          "content": {
            "application/json": {
              "schema": {
                "$ref": "./datacube.schema.json#/$defs/TessInvocation"
              }
            }
          }
        },
        "400": {
          "$ref": "#/components/responses/Problem"
        },
        "401": {
          "$ref": "#/components/responses/Problem"
        },
        "403": {
          "$ref": "#/components/responses/Problem"
        },
        "404": {
          "$ref": "#/components/responses/Problem"
        },
        "409": {
          "$ref": "#/components/responses/Problem"
        },
        "422": {
          "$ref": "#/components/responses/Problem"
        },
        "503": {
          "$ref": "#/components/responses/Problem"
        }
      }
    }
  }
});
paths['/v1/tess-documents/{id}/versions'] = structuredClone(paths['/v1/agents/{id}/versions']);
paths['/v1/tess-documents/{id}/versions'].post.operationId = 'post__v1_tess_documents_id_versions';
paths['/v1/tess-documents/{id}/versions'].post.requestBody.content['application/json'].schema.$ref = './datacube.schema.json#/$defs/TessDocumentRequest';
paths['/v1/tess-documents/{id}/versions'].post.responses['201'].content['application/json'].schema.$ref = './datacube.schema.json#/$defs/TessDocument';
for (const path of ['/v1/agents/{id}/versions','/v1/tess-documents/{id}/versions']) paths[path].post.parameters.push({$ref:'#/components/parameters/IfMatch'});
for (const path of ['/v1/agents/{id}','/v1/tess-documents/{id}']) paths[path].get.parameters.push({name:'version',in:'query',schema:{type:'string',pattern:'^r[1-9][0-9]*$'}});
paths["/v1/agents/{id}"].get.responses["200"].content["application/json"].schema={"anyOf":[{"$ref":"./datacube.schema.json#/$defs/Agent"},{"$ref":"./datacube.schema.json#/$defs/TessAgentVersion"}]};
paths["/v1/agents/{id}/invocations"].post.responses["200"]={"description":"Authorized Tess result.","content":{"application/json":{"schema":{"$ref":"./datacube.schema.json#/$defs/TessInvocation"}}}};
}

tess.TessInvocation.properties.citations = {type:'array',items:{type:'string',minLength:1,maxLength:128},maxItems:64};
tess.TessInvocation.required.push('citations');
// DAT-48/51: In Ask first mode the invocation to `awaiting_approval` until the person approves or rejects the step.
tess.TessInvocation.properties.state = {enum:['succeeded','awaiting_approval']};
// DAT-175 T3: result of a typed turn (the 8 operations of the wizard). For common chat the field does not exist.
// ADR-27: model and reason per step, and the summary at the end ("8 steps · 3 on Sonnet, 3 on Haiku · US$ 0.06"). Additive and optional: old receipts do not have.
tess.TessInvocation.properties.routing = {type:'object',additionalProperties:false,required:['steps','summary'],properties:{
  steps:{type:'array',maxItems:200,items:{type:'object',additionalProperties:false,required:['index','stage','model','providerModel','invocation','trace','costUsd'],properties:{index:{type:'integer',minimum:1},stage:{enum:['question','sql','read_result','repair','propose','final','typed','memory','summary']},model:{type:'string',minLength:1,maxLength:128},providerModel:{type:'string',minLength:1,maxLength:256},invocation:{type:'string',minLength:1,maxLength:128},trace:{$ref:'#/$defs/RoutingTrace'},costUsd:{anyOf:[{type:'string',pattern:'^-?(0|[1-9][0-9]*)(\.[0-9]+)?$',maxLength:128},{type:'null'}]}}}},
  summary:{type:'object',additionalProperties:false,required:['steps','costUsd','models'],properties:{steps:{type:'integer',minimum:0},costUsd:{type:'string',pattern:'^-?(0|[1-9][0-9]*)(\.[0-9]+)?$',maxLength:128},models:{type:'array',maxItems:50,items:{type:'object',additionalProperties:false,required:['model','providerModel','steps','costUsd'],properties:{model:{type:'string',minLength:1,maxLength:128},providerModel:{type:'string',minLength:1,maxLength:256},steps:{type:'integer',minimum:1},costUsd:{type:'string',pattern:'^-?(0|[1-9][0-9]*)(\.[0-9]+)?$',maxLength:128}}}}}}}};
tess.TessInvocation.properties.typed = {type:'object',additionalProperties:false,required:['operation','answer','payload','sources','usage'],properties:{operation:{enum:['notebook.generate','sql.generate','sql.explain','sql.fix','catalog.describe','catalog.ask','dashboard.widget','automation.describe']},answer:{type:'string',maxLength:32768},payload:{type:'object',additionalProperties:true},sources:{type:'array',items:{$ref:'#/$defs/Source'},maxItems:32},usage:{type:'object',additionalProperties:true},run:{$ref:'#/$defs/ResourceRef'}}};


Object.assign(tess, tessAssistant);
