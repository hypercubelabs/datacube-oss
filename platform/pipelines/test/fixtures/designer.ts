// DAT-281 (VDP-01): .designer.ipynb in the format that the Reference Designer records (notebook Jupiter 4, an operator per code
// cell, with the YAML header between "" and the Python code generated after). The headers follow the format of public files of the
// Designer (templates source, filter, sort, Aggregate, join, prepare, unique, transform, sql and output); tables are fictitious.
export const designerCell=(yaml:string,code='# generated from the system\nout = run(config, inputs, spark)')=>({
 cell_type:'code',execution_count:0,
 metadata:{'application/vnd.databricks.v1+cell':{cellMetadata:{byteLimit:2048000,rowLimit:10000},inputWidgets:{},nuid:'00000000-0000-0000-0000-000000000000',showTitle:false,tableResultSettingsMap:{},title:''}},
 outputs:[],source:`"""\n${yaml.trim()}\n"""\n\n${code}`.split(/(?<=\n)/),
});
export const designerNotebook=(cells:unknown[],notebookName='Vendas.designer.ipynb')=>({
 cells,
 metadata:{'application/vnd.databricks.v1+notebook':{computePreferences:null,dashboards:[],environmentMetadata:{base_environment:'',environment_version:'5'},inputWidgetPreferences:null,language:'python',notebookMetadata:{},notebookName,widgets:{}},language_info:{name:'python'}},
 nbformat:4,nbformat_minor:0,
});
const input=(node:string,output='data',port='data')=>`  - node: ${node}\n    input_port: ${port}\n    output_port: ${output}`;
const op=(id:string,template:string,version:string,name:string,x:number,y:number,config:string,inputs:string[])=>`id: ${id}
template: ${template}
templateVersion: ${version}
name: ${name}
position:
  x: ${x}
  y: ${y}
description:
  text: Generated description.
  hash: 7c7e296f
previewMode: "1000"
config:
${config}
input:${inputs.length?'\n'+inputs.join('\n'):' []'}`;

/** A file with all the templates that Datacube imports, chained over two tables (sales and customers). */
export function fullDesigner(){
 return designerNotebook([
  designerCell(op('source_0','source','2.0.0','vendas',-209.5,-90.25,'  table_source:\n    tableName: main.`default`.vendas',[])),
  designerCell(op('source_1','source','2.0.0','clientes',-209.5,150,'  table_source:\n    tableName: main.`default`.Clientes',[])),
  designerCell(op('prepare_2','prepare','1.0.0','Fix types',50,-90,`  actions:
    - type: cast
      column: valor
      to: decimal(10,2)
      on_error: "null"
    - type: trim
      column: cidade
      side: both
    - type: text_case
      column: cidade
      case: upper
    - type: fill_null
      column: canal
      with: loja
    - type: replace_value
      column: canal
      match_mode: exact
      match: WEB
      with: site
      case_sensitive: false
    - type: regex_replace
      column: codigo
      pattern: "([A-Z]+)-(\\\\d+)"
      replacement: $2/$1
    - type: extract
      column: codigo
      pattern: "(\\\\d+)"
      target: numero
      group: 1
    - type: parse_date
      column: dia
      kind: date
      format: dd/MM/yyyy
    - type: formula
      target: total
      expression: valor * \`qtd\`
    - type: formula
      target: ignorado
      expression: 1
      enabled: false`,[input('source_0')])),
  designerCell(op('filter_3','filter','2.0.0','Big sales',300,-90,'  condition: total >= 100 AND canal != "site"',[input('prepare_2','prepared_data')])),
  designerCell(op('filter_4','filter','2.0.0','Recife only',300,150,"  condition: cidade = 'RECIFE'",[input('prepare_2','prepared_data')])),
  designerCell(op('sort_5','sort','1.0.0','Sorted',550,-90,`  sort_expressions:
    - columnExpr:
        expr: dia
        type: column
      sortBy: ASC
    - columnExpr:
        expr: total
        type: column
      sortBy: DESC`,[input('filter_3','filtered_data')])),
  designerCell(op('aggregate_6','aggregate','2.0.0','By city',800,-90,`  group_bys:
    - expr: cidade
      type: column
  aggregations:
    - columnExpr:
        expr: id
        type: column
      fn: COUNT
      alias: vendas
    - columnExpr:
        expr: canal
        type: column
      fn: CONCAT
      alias: canais
      separator: "|"
    - columnExpr:
        expr: total
        type: column
      fn: PERCENTILE
      alias: mediana
      percentage: 0.5
    - columnExpr:
        expr: Round(SUM(total),2)
        type: expr
      fn: "-"
      alias: soma`,[input('sort_5','sorted_data')])),
  designerCell(op('join_7','join','1.0.0','Join clientes',800,150,`  join_type: left
  join_conditions: left.cliente = right.cliente_id
  expressions:
    - "\`left\`.id"
    - "\`left\`.total"
    - "\`right\`.nome AS cliente_nome"`,[input('filter_3','excluded_data','left'),input('source_1','data','right')])),
  designerCell(op('unique_8','unique','1.0.0','Last per client',1050,150,`  unique_by_all_columns: false
  columns:
    - cliente_nome
  sort_expressions:
    - columnExpr:
        expr: total
        type: column
      sortBy: DESC`,[input('join_7','joined_data')])),
  designerCell(op('transform_9','transform','2.0.0','Rename',1300,150,`  mode: passthrough
  edits:
    - column: id
      checked: false
    - column: total
      alias: valor_total
  ordered:
    - cliente_nome`,[input('unique_8','unique_data')])),
  designerCell(op('sql_10','sql','1.0.0','Top cities',1050,-90,`  query: |-
    SELECT cidade, soma
    FROM \`by_city\` -- vendas por cidade
    WHERE soma > 0`,[input('aggregate_6','aggregated_data')]),`# generated from the system
inputs = {
    "data": [
        ctx["aggregate_6.aggregated_data"]
    ],
    "data__sources": [
        {
            "node": "aggregate_6",
            "output_port": "aggregated_data",
            "name": "By city",
            "df_name": "by_city"
        }
    ]
}`),
  designerCell(op('transform_11','transform','2.0.0','Pick',550,150,`  mode: select
  edits:
    - column: cidade
    - column: id
  ordered:
    - id`,[input('filter_4','filtered_data')])),
  designerCell(op('main.gold.top_cities','output','3.0.0','main.gold.top_cities',1300,-90,`  output_type: table
  catalog: main
  schema: gold
  table_name: Top_Cities
  write_mode: overwrite`,[input('sql_10','result')])),
 ]);
}
export const designerOp=op;
export const designerInput=input;
