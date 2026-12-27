import {phrase} from './i18n.js';
export const CREATE_CARDS=[
 {id:"ie",icon:"doc",title:phrase("Information Extraction"),text:phrase("Pull specific data points, entities, and fields from unstructured text."),code:"ai_extract"},
 {id:"dp",icon:"doc",title:phrase("Document Parsing"),text:phrase("Extract structured content from documents including text, tables, and metadata."),code:"ai_parse_document"},
 {id:"tc",icon:"doc",title:phrase("Text Classification"),text:phrase("Categorize text into predefined or dynamic labels."),code:"ai_classify"},
 {id:"code",icon:"agent",title:phrase("Code your own agent"),text:phrase("Build with OSS libraries and Agent Framework."),links:[{kind:"docs",label:phrase("Docs"),path:""},{kind:"agent",label:phrase("Create agent")}]},
 {id:"genie",icon:"genie",title:phrase("Tess Agent"),text:phrase("Turn your tables into an expert AI chatbot with natural language to SQL conversion."),links:[{kind:"genie",label:phrase("Open Tess")}]}
];
// Which cards each filter shows (read from the actual dialog).
export const GENIE_CHIPS={Chat:["code","genie"],Functions:["ie","dp","tc"],Structured:["code","genie"],Unstructured:["ie","dp","tc","code"],Custom:["code"]};
