import { ref, str, en, arr, int, bool, literal, obj, id, time, nullable, resource } from './common.mjs';

// DAT-76: Additive contract. Notebook ( kernel planning) remains intact.
export const notebooks = {
  NotebookCell: obj({ id, kind: en('code', 'markdown'), language: en('python', 'sql', 'scala', 'r'), source: { type: 'string', maxLength: 100000 } }, ['language']),
  NotebookCreateRequest: obj({ name: str(120), parentId: id, language: en('python', 'sql', 'scala', 'r'), cells: arr(ref('NotebookCell'), 0, 100), runtime: ref('RuntimeSelection') }, ['runtime']),
  NotebookSaveRequest: obj({ cells: arr(ref('NotebookCell'), 0, 100), language: en('python', 'sql', 'scala', 'r'), runtime: ref('RuntimeSelection') }, ['language', 'runtime']),
  NotebookDocument: resource({ asset: ref('WorkspaceAsset'), version: ref('Version'), language: en('python', 'sql', 'scala', 'r'), cells: arr(ref('NotebookCell'), 0, 100), revision: int(1), executionMode: literal('stateless'), outputs: arr(ref('NotebookOutput'),0,100), runtime: ref('RuntimeSelection') }, ['outputs', 'runtime']),
  NotebookReadResponse: { oneOf: [ref('Notebook'), ref('NotebookDocument')] },
  NotebookVersionPage: obj({ items: arr(ref('NotebookDocument'), 0, 100), nextCursor: nullable(str(2048)) }),
  NotebookAutologRecord: obj({estimator:en('linear_regression','logistic_regression'),rows:int(1,1000000000),features:int(1,1000000),fitMillis:{type:'number',minimum:0,maximum:60000},fitIntercept:bool,trainingScore:{type:'number',minimum:-1e15,maximum:1}},['trainingScore']),
  NotebookExecuteRequest: obj({ version: id, cellIds: { ...arr(id, 1, 100), uniqueItems: true }, datasets: arr(ref('ResourceRef'), 0, 16), parameters: ref('ParameterValues') }, ['cellIds', 'datasets', 'parameters']),
  NotebookAdvanceRequest: obj({}),
  NotebookCellExecution: obj({ cellId: id, language: en('python', 'sql'), state: en('pending', 'running', 'succeeded', 'failed', 'canceled', 'expired'), run: nullable(ref('ResourceRef')), failureCode: nullable(id) }),
  NotebookExecution: resource({ notebook: ref('ResourceRef'), version: id, executionMode: literal('stateless'), revision: int(1), state: en('running', 'succeeded', 'failed'), cells: arr(ref('NotebookCellExecution'), 1, 100), createdAt: time }),
  // DAT-248 (E6-19): `plotly` is a Plotly (display(fig) or fig.show()) picture in a Python cell, in the Plotly JSON format (date and layout);
  // the screen draws it with plotly.js that comes in the Datacube package. The total output size remains limited by the cell envelope.
  NotebookOutput: obj({ cellId: id, run: ref('ResourceRef'), attemptId: id, kind: en('text', 'table', 'error', 'plotly'), text: { type: 'string', maxLength: 16384 }, columns: arr(str(128), 1, 100), rows: arr(arr({ anyOf: [{ type: 'string', maxLength: 2048 }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }] }, 1, 100), 0, 100), figure: ref('PlotlyFigure'), truncated: bool }, ['text', 'columns', 'rows', 'figure']),
  PlotlyFigure: { type: 'object', properties: { data: arr({ type: 'object' }, 0, 100), layout: { type: 'object' } }, required: ['data'], additionalProperties: false },
  NotebookOutputPage: obj({ items: arr(ref('NotebookOutput'), 0, 100), nextCursor: nullable(str(2048)) }),
  // DAT-248 (SQL-07, JOB-01): Run from a workspace file (.py or .sql), as in the reference. Python runs the entire file as script (sys.argv =
  // [path, *parameters]) on the same worker and sandbox on the notebook; SQL becomes a private internal consultation of the wheel, by the owner Queries.
  FileExecuteRequest: obj({ revision: int(1), parameters: arr({ type: 'string', maxLength: 10000 }, 0, 100), datasets: arr(ref('ResourceRef'), 0, 16), runtime: ref('RuntimeSelection') }, ['revision', 'parameters', 'datasets', 'runtime']),
  FileExecutionOutput: obj({ kind: en('text', 'table', 'error'), text: { type: 'string', maxLength: 16384 }, columns: arr(str(128), 1, 100), rows: arr(arr({ anyOf: [{ type: 'string', maxLength: 2048 }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }] }, 1, 100), 0, 100), truncated: bool }, ['text', 'columns', 'rows']),
  FileExecution: resource({ file: ref('ResourceRef'), fileRevision: int(1), language: en('python', 'sql'), parameters: arr({ type: 'string', maxLength: 10000 }, 0, 100), state: en('running', 'succeeded', 'failed', 'canceled', 'expired'), run: nullable(ref('ResourceRef')), failureCode: nullable(id), outputs: arr(ref('FileExecutionOutput'), 0, 10), createdAt: time }),
};
notebooks.NotebookCell.allOf = [{ if: { properties: { kind: { const: 'markdown' } } }, then: { not: { required: ['language'] } } }];
notebooks.FileExecutionOutput.allOf = [{ if: { properties: { kind: { const: 'table' } } }, then: { required: ['columns', 'rows'], not: { required: ['text'] } }, else: { required: ['text'], not: { anyOf: [{ required: ['columns'] }, { required: ['rows'] }] } } }];
notebooks.NotebookOutput.allOf = [
  { if: { properties: { kind: { const: 'table' } } }, then: { required: ['columns', 'rows'], not: { anyOf: [{ required: ['text'] }, { required: ['figure'] }] } } },
  { if: { properties: { kind: { const: 'plotly' } } }, then: { required: ['figure'], not: { anyOf: [{ required: ['text'] }, { required: ['columns'] }, { required: ['rows'] }] } } },
  { if: { properties: { kind: { enum: ['text', 'error'] } } }, then: { required: ['text'], not: { anyOf: [{ required: ['columns'] }, { required: ['rows'] }, { required: ['figure'] }] } } },
];

export const notebookEndpoints = [
  ['post', '/v1/notebooks', 'transformacao', 'NotebookDocument', 'NotebookCreateRequest'],
  ['get', '/v1/notebooks/{id}', 'transformacao', 'NotebookReadResponse'],
  ['put', '/v1/notebooks/{id}', 'transformacao', 'NotebookDocument', 'NotebookSaveRequest'],
  ['get', '/v1/notebooks/{id}/versions', 'transformacao', 'NotebookVersionPage'],
  ['get', '/v1/notebooks/{id}/versions/{version}', 'transformacao', 'NotebookDocument'],
  ['post', '/v1/notebooks/{id}/executions', 'transformacao', 'NotebookExecution', 'NotebookExecuteRequest'],
  ['get', '/v1/notebooks/{id}/executions/{executionId}', 'transformacao', 'NotebookExecution'],
  ['post', '/v1/notebooks/{id}/executions/{executionId}/advance', 'transformacao', 'NotebookExecution', 'NotebookAdvanceRequest'],
  ['get', '/v1/notebooks/{id}/executions/{executionId}/outputs', 'transformacao', 'NotebookOutputPage'],
  ['post', '/v1/files/{id}/executions', 'transformacao', 'FileExecution', 'FileExecuteRequest'],
  ['get', '/v1/files/{id}/executions/{executionId}', 'transformacao', 'FileExecution'],
  ['post', '/v1/files/{id}/executions/{executionId}/cancel', 'transformacao', 'FileExecution', 'NotebookAdvanceRequest'],
];

export function notebookPaths(paths) {
  paths['/v1/notebooks/{id}/export'] = { get: {
    operationId: 'get_notebook_export', summary: 'Exports the approved document without outputs', tags: ['transformacao'], 'x-owner': 'transformacao',
    security: [{ sessionBearer: [] }],
    parameters: [{ name: 'id', in: 'path', required: true, schema: id }, { name: 'format', in: 'query', required: true, schema: en('source', 'ipynb', 'html', 'dbc', 'rmd') }],
    responses: {
      '200': { description: 'Attached file; Content-Disposition gives the name.', content: {
        'application/octet-stream': {schema:{type:'string',format:'binary'}}, 'text/plain': { schema: { type: 'string' } }, 'application/x-ipynb+json': { schema: { type: 'string' } }, 'text/html': { schema: { type: 'string' } },
      } },
      ...Object.fromEntries(['400', '401', '404', '503'].map(status => [status, { description: 'Refuse without revealing the notebook', content: { 'application/problem+json': { schema: { $ref: './datacube.schema.json#/$defs/Problem' } } } }])),
    },
  } };
  for (const [method, path] of notebookEndpoints) {
    const op = paths[path][method];
    if (method === 'put') op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' }, { $ref: '#/components/parameters/IfMatch' });
    if (path.endsWith('/versions') || path.endsWith('/outputs')) op.parameters.push({ $ref: '#/components/parameters/Cursor' }, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } });
    if (path.startsWith('/v1/files/')) {
      if (method === 'post' && path.endsWith('/executions')) {
        op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
        op.responses['202'] = op.responses['201'];
        delete op.responses['201'];
        op.responses['202'].headers.Location = { description: 'Monitor the execution of the file, only from who started it.', schema: { type: 'string', format: 'uri-reference' } };
        op.responses['202'].links = { status: { operationId: 'get__v1_files_id_executions_executionId_', parameters: { id: '$response.body#/file/id', executionId: '$response.body#/ref/id' } } };
      }
      if (path.endsWith('/cancel')) op.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
      op.description = 'Workspace file run (DAT-248, SQL-07 and JOB-01): .py runs entire as script in the isolated Python worker (read-only closed network, rootfs, memory, CPU and limited time, only declared and authorized datasets); .sql becomes a private internal query by the owner Queries. Requires Can run in the file; the monitor and outputs are only from the one who started it.';
      continue;
    }
    if (method === 'post' && path.includes('/executions')) {
      op.responses['202'] = op.responses['201'];
      delete op.responses['201'];
      op.responses['202'].headers.Location = { description: 'Authorized execution monitor; advance uses the execution ETag, executions uses the notebook ETag.', schema: { type: 'string', format: 'uri-reference' } };
      op.responses['202'].links = { status: { operationId: 'get__v1_notebooks_id_executions_executionId_', parameters: { id: '$response.body#/notebook/id', executionId: '$response.body#/ref/id' } } };
    }
    op.description = 'Notebook stateless: a run cell, without persistent variables. advance confirms the previous run and admits the next cell in order; for the first error. Outputs only after the same run/tentativa succeeded and revalidation of identity and sources. SQL without dataset is refused by Queries service.';
  }
}
