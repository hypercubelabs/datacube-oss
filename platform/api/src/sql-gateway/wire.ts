/*
 * DAT-101 proof adapter. Wire compatibility comes from Apache Thrift-generated
 * classes (Hive 4.0.1 TCLIService.thrift); this file deliberately owns only
 * the HTTP-body boundary and its resource limits.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const thrift: any = require('thrift');
const service: any = require('./generated/TCLIService');
const types: any = require('./generated/TCLIService_types');

const MAX_BODY = 1024 * 1024;
const MAX_STRING = 256 * 1024;
const MAX_CONTAINER = 16_384;
const MAX_DEPTH = 32;
const MAX_OUTPUT = 1024 * 1024;
export class WireRefusal extends Error {
  sqlState: string;
  constructor(message: string, sqlState = 'HY001') { super(message); this.sqlState=sqlState; }
}
const ALLOWED_METHODS = new Set([
  'OpenSession', 'CloseSession', 'ExecuteStatement', 'GetOperationStatus',
  'GetResultSetMetadata', 'FetchResults', 'CancelOperation', 'CloseOperation',
  'GetInfo', 'GetCatalogs', 'GetSchemas', 'GetTables', 'GetColumns',
  'GetTableTypes', 'GetTypeInfo',
]);

type Struct = { write(output: unknown): void };
/** `reply` exists when the method is not met: the Thrift response is ready (IDL error or UNKNOWN_METHOD exception). */
type DecodedRequest = { method: string; sequenceId: number; request: Struct; reply?: Buffer };
// Thrift method name accepted in envelope (the echo in the exception UNKNOWN_METHOD never takes another character).
const METHOD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function fail(message: string): never { throw new Error(`HS2 Thrift body rejected: ${message}`); }
function need(b: Buffer, p: number, n: number) { if (p + n > b.length) fail('truncated'); }
function i32(b: Buffer, p: number) { need(b, p, 4); return b.readInt32BE(p); }

// This pass is intentionally before generated deserialization. It recognizes
// the complete TBinaryProtocol value vocabulary and rejects oversized values,
// recursion, duplicate struct fields, and trailing bytes without allocating
// request-sized strings/lists/maps.
function validateValue(b: Buffer, p: number, type: number, depth: number): number {
  if (depth > MAX_DEPTH) fail('maximum nesting depth exceeded');
  if (type === 2 || type === 3) { need(b, p, 1); return p + 1; }
  if (type === 6) { need(b, p, 2); return p + 2; }
  if (type === 8) { need(b, p, 4); return p + 4; }
  if (type === 10 || type === 4) { need(b, p, 8); return p + 8; }
  if (type === 11) {
    const size = i32(b, p); if (size < 0 || size > MAX_STRING) fail('invalid string/binary length');
    need(b, p + 4, size); return p + 4 + size;
  }
  if (type === 12) {
    const ids = new Set<number>();
    for (;;) {
      need(b, p, 1); const fieldType = b[p++]!;
      if (fieldType === 0) return p;
      need(b, p, 2); const id = b.readInt16BE(p); p += 2;
      if (ids.has(id)) fail(`duplicate field ${id}`); ids.add(id);
      p = validateValue(b, p, fieldType, depth + 1);
    }
  }
  if (type === 13) {
    need(b, p, 6); const keyType = b[p++]!, valueType = b[p++]!, size = i32(b, p); p += 4;
    if (size < 0 || size > MAX_CONTAINER) fail('invalid map length');
    for (let n = 0; n < size; n++) { p = validateValue(b, p, keyType, depth + 1); p = validateValue(b, p, valueType, depth + 1); }
    return p;
  }
  if (type === 14 || type === 15) {
    need(b, p, 5); const elementType = b[p++]!, size = i32(b, p); p += 4;
    if (size < 0 || size > MAX_CONTAINER) fail('invalid list/set length');
    for (let n = 0; n < size; n++) p = validateValue(b, p, elementType, depth + 1);
    return p;
  }
  fail(`unsupported Thrift type ${type}`);
}

function preflight(body: Buffer) {
  if (!Buffer.isBuffer(body)) fail('body is not a Buffer');
  if (body.length === 0 || body.length > MAX_BODY) fail('body length outside bounds');
  let p = 0;
  const versionAndType = i32(body, p); p += 4;
  if ((versionAndType & -65536) !== -2147418112) fail('TBinaryProtocol v1 header required');
  const messageType = versionAndType & 255;
  if (messageType === 4) fail('oneway calls are not supported');
  if (messageType !== 1) fail('only CALL messages are accepted');
  const methodLength = i32(body, p); p += 4;
  if (methodLength < 1 || methodLength > 128) fail('invalid method length');
  need(body, p, methodLength); const method = body.toString('utf8', p, p + methodLength); p += methodLength;
  if (!METHOD_NAME.test(method)) fail('invalid method name');
  const sequenceId = i32(body, p); p += 4;
  // TCLIService's single request argument is field 1 (struct).
  need(body, p, 3); const argType = body[p++], argId = body.readInt16BE(p); p += 2;
  if (argType !== 12 || argId !== 1) fail('expected args field 1 (struct)');
  p = validateValue(body, p, argType, 0);
  need(body, p, 1);
  if (body[p++] !== 0) fail('unexpected field after args request');
  if (p !== body.length) fail('trailing bytes');
  return { method, sequenceId };
}

function inputProtocol(body: Buffer) {
  let input: unknown;
  thrift.TBufferedTransport.receiver((transport: unknown) => { input = transport; })(body);
  return new thrift.TBinaryProtocol(input);
}

// Method outside the gateway (DAT-279): responds as a HiveServer2 server responds, instead of refusing HTTP.
// Hive 4.0.1 IDL method that gateway does not meet: the method's own response with TStatus error (HYC00).
// Method outside IDL (the GetLog of the impyla and PyHive, for example): the exception Thrift UNKNOWN_METHOD, as the processor of
// a Thrift server responds; these customers treat falling in the path of HiveServer2 (the log by FetchResults with fetchType 1).
function unsupportedReply(method: string, sequenceId: number): Buffer {
  if (typeof types[`T${method}Resp`] === 'function' && typeof service.Processor.prototype[`process_${method}`] === 'function')
    return encodeReply(method, sequenceId, generated(`T${method}Resp`, { status: errorStatus('Unsupported method', 'HYC00') }), true);
  // Handwritten: the TApplicationException.write of the runtime thrift@0.22 omits the type field (read `code`), and without it the
  // client does not recognize UNKNOWN_METHOD. Thrift IDL fields: 1 message (string), 2 type (i32).
  let reply: Buffer | undefined;
  const transport = new thrift.TBufferedTransport(undefined, (data: Buffer) => { reply = data; });
  const output = new thrift.TBinaryProtocol(transport);
  output.writeMessageBegin(method, thrift.Thrift.MessageType.EXCEPTION, sequenceId);
  output.writeStructBegin('TApplicationException');
  output.writeFieldBegin('message', thrift.Thrift.Type.STRING, 1); output.writeString(`Invalid method name: '${method}'`); output.writeFieldEnd();
  output.writeFieldBegin('type', thrift.Thrift.Type.I32, 2); output.writeI32(thrift.Thrift.TApplicationExceptionType.UNKNOWN_METHOD); output.writeFieldEnd();
  output.writeFieldStop(); output.writeStructEnd(); output.writeMessageEnd(); output.flush();
  if (!reply) fail('unknown method reply was not written');
  return reply;
}

export function decodeRequest(body: Buffer): DecodedRequest {
  const header = preflight(body);
  if (!ALLOWED_METHODS.has(header.method)) return { ...header, request: successStatus(), reply: unsupportedReply(header.method, header.sequenceId) };
  let request: Struct | undefined;
  const handler: Record<string, Function> = {};
  handler[header.method] = (req: Struct, done: Function) => {
    request = req;
    const Response = types[`T${header.method}Resp`];
    done(null, new Response({ status: new types.TStatus({ statusCode: 0 }), ...responseDefaults(header.method) }));
  };
  const processor = new service.Processor(handler);
  const output = new thrift.TBufferedTransport(undefined, () => {});
  processor.process(inputProtocol(body), new thrift.TBinaryProtocol(output));
  if (!request) fail('generated service did not decode request');
  return { ...header, request };
}

export function encodeReply(method: string, sequenceId: number, response: Struct, idlMethod = false): Buffer {
  if (!ALLOWED_METHODS.has(method) && !(idlMethod && METHOD_NAME.test(method))) fail(`method not allowed: ${method}`);
  if (!Number.isInteger(sequenceId)) fail('sequence id must be an int32');
  if (!response || typeof response.write !== 'function') fail('response must be a generated Thrift struct');
  let body: Buffer | undefined;
  const transport = new thrift.TBufferedTransport(undefined, (data: Buffer) => { body = data; });
  const write=transport.write.bind(transport);let outputBytes=0;
  transport.write=(data:Buffer|string)=>{outputBytes+=Buffer.byteLength(data);if(outputBytes>MAX_BODY)throw new WireRefusal('Response exceeds transport budget');write(data);};
  const output = new thrift.TBinaryProtocol(transport);
  output.writeMessageBegin(method, thrift.Thrift.MessageType.REPLY, sequenceId);
  output.writeStructBegin(`TCLIService_${method}_result`);
  output.writeFieldBegin('success', thrift.Thrift.Type.STRUCT, 0);
  response.write(output);
  output.writeFieldEnd(); output.writeFieldStop(); output.writeStructEnd(); output.writeMessageEnd(); output.flush();
  if (!body || body.length > MAX_BODY) throw new WireRefusal('Response exceeds transport budget');
  return body;
}

export function generated(name: string, values: Record<string, unknown> = {}) {
  const Constructor = types[name];
  if (typeof Constructor !== 'function') throw new Error(`Unknown generated TCLIService type: ${name}`);
  return new Constructor(values);
}

export function i64(value: bigint | number | string) {
  if (typeof value === 'number' && (!Number.isSafeInteger(value))) throw new RangeError('i64 number must be a safe integer; use bigint or decimal string');
  if (typeof value === 'string' && !/^-?\d+$/.test(value)) throw new RangeError('i64 string must be decimal');
  const integer=BigInt(value);
  if(integer < -9223372036854775808n || integer > 9223372036854775807n)throw new WireRefusal('Integer exceeds BIGINT range','22003');
  const bytes = Buffer.alloc(8); bytes.writeBigInt64BE(integer);
  return new thrift.Int64(bytes);
}

export function tableSchema(columns: Array<{ name: string; type?: string; typeId?: number; nullable?: boolean; comment?: string;precision?:number;scale?:number }>) {
  if(columns.length>1000)throw new WireRefusal('Column limit exceeded');
  for(const column of columns)if(column.typeId===undefined&&logicalTypeIds[column.type??'']===undefined)throw new Error('Unsupported logical type');
  return generated('TTableSchema', { columns: columns.map((column, position) => generated('TColumnDesc', {
    columnName: column.name, position, comment: column.comment,
    typeDesc: generated('TTypeDesc', { types: [generated('TTypeEntry', { primitiveEntry: generated('TPrimitiveTypeEntry', { type: column.typeId ?? logicalTypeIds[column.type?.toLowerCase() ?? ''],...(column.type==='decimal'?{typeQualifiers:generated('TTypeQualifiers',{qualifiers:{precision:generated('TTypeQualifierValue',{i32Value:column.precision??38}),scale:generated('TTypeQualifierValue',{i32Value:column.scale??0})}})}:{}) }) })] }),
  })) });
}

function nullBitmap(values: unknown[]) {
  const bytes = Buffer.alloc(Math.ceil(values.length / 8));
  values.forEach((value, index) => { if (value == null) bytes[index >> 3] = bytes[index >> 3]! | (1 << (index & 7)); });
  return bytes;
}

// Hive protocol V6 introduced columns. Values remain aligned with rows; nulls
// is the standard bitmap. Decimal is represented as a string column by Hive.
export function columnarRows(startRowOffset: bigint | number | string, columns: Array<{ kind: 'bool'|'byte'|'i16'|'i32'|'i64'|'double'|'string'|'binary'|'decimal'; values: unknown[] }>) {
  const field: Record<string, string> = { bool: 'boolVal', byte: 'byteVal', i16: 'i16Val', i32: 'i32Val', i64: 'i64Val', double: 'doubleVal', string: 'stringVal', decimal: 'stringVal', binary: 'binaryVal' };
  const className: Record<string, string> = { bool: 'TBoolColumn', byte: 'TByteColumn', i16: 'TI16Column', i32: 'TI32Column', i64: 'TI64Column', double: 'TDoubleColumn', string: 'TStringColumn', decimal: 'TStringColumn', binary: 'TBinaryColumn' };
  return generated('TRowSet', { startRowOffset: i64(startRowOffset), rows: [], columnCount: columns.length, columns: columns.map((column) => {
    const values = column.values.map((value) => value == null ? (column.kind === 'binary' ? Buffer.alloc(0) : column.kind === 'i64' ? i64(0) : column.kind === 'bool' ? false : column.kind === 'string' || column.kind === 'decimal' ? '' : 0) : column.kind === 'i64' ? i64(value as bigint | number | string) : value);
    return generated('TColumn', { [field[column.kind]!]: generated(className[column.kind]!, { values, nulls: nullBitmap(column.values) }) });
  }) });
}

type LogicalColumn = { name: string; type: string; nullable?: boolean; comment?: string };
type TypedValue = { type: string; value: unknown } | null;
const logicalTypeIds: Record<string, number> = { bool: 0, boolean: 0, byte: 1, tinyint: 1, i16: 2, smallint: 2, i32: 3, int: 3, integer: 4, i64: 4, bigint: 4, double: 6, float: 5, string: 7, timestamp: 8, binary: 9, decimal: 15, date: 17, varchar: 18, char: 19,geometry:7 };
function wireKind(type: string) {
  const normalized = type.toLowerCase();
  if (normalized === 'boolean') return 'bool'; if (normalized === 'tinyint') return 'byte';
  if (normalized === 'smallint') return 'i16'; if (normalized === 'int') return 'i32';
  if (normalized === 'integer' || normalized === 'bigint') return 'i64';
  if (normalized === 'float' || normalized === 'double') return 'double';
  if (normalized==='decimal') return 'decimal'; if (normalized === 'binary') return 'binary'; if (['string','date','timestamp','varchar','char','geometry'].includes(normalized)) return 'string'; throw new Error(`Unsupported logical type: ${type}`);
}
export function encodeRows(schema: LogicalColumn[], rows: TypedValue[][], startRowOffset: bigint | number | string = 0) {
  if (rows.length > 1000 || schema.length > 1000 || rows.length*schema.length>100000) throw new WireRefusal('Row or column limit exceeded');
  let bytes=schema.length*64;
  for(const row of rows)for(const cell of row){bytes+=32+(typeof cell?.value==='string'?Buffer.byteLength(cell.value):8);if(bytes>MAX_OUTPUT)throw new WireRefusal('Row output budget exceeded');}
  const columns = schema.map((column, index) => ({ kind: wireKind(column.type), values: rows.map((row) => {
    if (!Array.isArray(row) || row.length !== schema.length) throw new Error('Each row must have exactly one TypedValue per schema column');
    const value = row[index]; if (value == null || value.type === 'null') return null;
    if (value.type.toLowerCase() !== column.type.toLowerCase()) throw new Error(`TypedValue at column ${column.name} does not match ${column.type}`);
    if (column.type === 'binary' && typeof value.value === 'string') return Buffer.from(value.value, 'base64');
    if(column.type==='double'){const number=Number(value.value);if(!Number.isFinite(number))throw new WireRefusal('Non-finite double is unsupported','22003');return number;}
    if(column.type==='timestamp')return hiveTimestamp(String(value.value));
    return value.value;
  }) }));
  return columnarRows(startRowOffset, columns as any);
}
// Hive TIMESTAMP does not carry spindle. Normalizes the instant to UTC and conserves nanos.
export function hiveTimestamp(value: string) {
  const match=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!match)throw new WireRefusal('Unsupported timestamp representation','22007');
  const milliseconds=Date.parse(match[1]!+match[3]!);
  if(!Number.isFinite(milliseconds))throw new WireRefusal('Invalid timestamp','22007');
  return new Date(milliseconds).toISOString().slice(0,19).replace('T',' ')+(match[2]??'');
}
export function successStatus(infoMessages?: string[]) { return generated('TStatus', { statusCode: 0, infoMessages }); }
export function errorStatus(errorMessage: string, sqlState = 'HY000', errorCode = 0) { return generated('TStatus', { statusCode: 3, errorMessage, sqlState, errorCode }); }
function responseDefaults(method: string) {
  return method === 'OpenSession' ? {serverProtocolVersion:5} : method === 'GetInfo' ? {infoValue:generated('TGetInfoValue',{stringValue:''})} : {};
}
export function errorResponse(method:string,status:unknown) {return generated('T'+method+'Resp',{status,...responseDefaults(method)});}

export const ttypes = types;
export const hs2 = { types, service, limits: { MAX_BODY, MAX_OUTPUT, MAX_STRING, MAX_CONTAINER, MAX_DEPTH }, allowedMethods: [...ALLOWED_METHODS] };
