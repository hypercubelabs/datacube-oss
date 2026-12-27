export const schemas = {
  "ObjectTagsRequest": {
    "type": "object",
    "properties": {
      "tags": {
        "type": "array",
        "maxItems": 50,
        "items": {
          "type": "object",
          "properties": {
            "key": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256,
              "pattern": "^(?:(?:system|class|ai)\\.)?[^\\s.=<>%&?\\\\*/\\u0000-\\u001f\\u007f](?:[^.=<>%&?\\\\*/\\u0000-\\u001f\\u007f]*[^\\s.=<>%&?\\\\*/\\u0000-\\u001f\\u007f])?$"
            },
            "value": {
              "type": "string",
              "maxLength": 256
            }
          },
          "required": [
            "key"
          ],
          "additionalProperties": false
        }
      }
    },
    "required": [
      "tags"
    ],
    "additionalProperties": false
  },
  "ObjectTags": {
    "type": "object",
    "properties": {
      "tags": {
        "type": "array",
        "maxItems": 50,
        "items": {
          "type": "object",
          "properties": {
            "key": {
              "type": "string",
              "minLength": 1,
              "maxLength": 256
            },
            "value": {
              "type": "string",
              "maxLength": 256
            },
            "governed": {
              "type": "boolean"
            },
            "system": {
              "type": "boolean"
            },
            "inheritedFrom": {
              "type": "object",
              "properties": {"kind": {"type": "string"}, "id": {"type": "string"}},
              "required": ["kind", "id"],
              "additionalProperties": false
            }
          },
          "required": [
            "key",
            "governed",
            "system"
          ],
          "additionalProperties": false
        }
      },
      "revision": {
        "type": "integer",
        "minimum": 1
      }
    },
    "required": [
      "tags",
      "revision"
    ],
    "additionalProperties": false
  },
  "ObjectTagKeys": {
    "type": "object",
    "properties": {
      "items": {
        "type": "array",
        "maxItems": 200,
        "items": {
          "type": "object",
          "properties": {
            "key": {
              "type": "string",
              "maxLength": 256
            },
            "values": {
              "type": "array",
              "maxItems": 100,
              "items": {
                "type": "string",
                "maxLength": 256
              }
            }
          },
          "required": [
            "key",
            "values"
          ],
          "additionalProperties": false
        }
      }
    },
    "required": [
      "items"
    ],
    "additionalProperties": false
  }
};
export const examples = {ObjectTagsRequest:{tags:[{key:'domain',value:'sales'}]},ObjectTags:{tags:[],revision:1},ObjectTagKeys:{items:[]}};
export const rejected = Object.keys(schemas).map(schema=>({schema,name:schema+': obrigatório',data:{}}));
export const endpoints = [['get','/v1/tags/{kind}/{id}','fundacao','ObjectTags'],['put','/v1/tags/{kind}/{id}','fundacao','ObjectTags','ObjectTagsRequest'],['get','/v1/tags/keys','fundacao','ObjectTagKeys']];
export function decorateOperation(method,path,op){if(path==='/v1/tags/keys')op.parameters=[{name:'prefix',in:'query',schema:{type:'string',maxLength:256,pattern:'^[^\u0000]*$'}},{name:'valuePrefix',in:'query',schema:{type:'string',maxLength:256,pattern:'^[^\u0000]*$'},description:'Prefix literal and sensitive to capitals of the values of the same tag corresponding to prefix. Filtered before the limits and after authorization, including allowedValues of governed tags. Absent preserves previous behavior; empty seeks all values. Present deletes valueless tags and unmatched keys. Keeps limites/budget of autocomplete without ensuring integral enumeration.'}];if(path==='/v1/tags/{kind}/{id}'){const k=op.parameters.find(p=>p.name==='kind');if(k)k.schema={type:'string',enum:['catalog','schema','dataset','column','job','pipeline','compute','notebook','dashboard','compute_pool','volume','view','function','model','file','alert','tess_agent']};if(method==='put')for(const name of ['IfMatch','IdempotencyKey'])if(!op.parameters.some(p=>p.$ref?.endsWith('/'+name)))op.parameters.push({$ref:'#/components/parameters/'+name});}}
