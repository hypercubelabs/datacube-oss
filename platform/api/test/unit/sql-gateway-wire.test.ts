import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { decodeRequest, encodeReply, generated, hs2, columnarRows, i64, encodeRows } from '../../src/sql-gateway/wire.ts';
const thrift: any = createRequire(import.meta.url)('thrift');

function generatedOpenSession() {
  let body: Buffer | undefined;
  const transport = new thrift.TBufferedTransport(undefined, (data: Buffer) => { body = data; });
  const client = new hs2.service.Client(transport, thrift.TBinaryProtocol);
  client.OpenSession(new hs2.types.TOpenSessionReq({ client_protocol: 10, username: 'jdbc-user', configuration: { use: 'default' } }));
  return body!;
}

function bodyWithUnknownFields(fieldCount: number, nested = 0) {
  let body: Buffer | undefined;
  const transport = new thrift.TBufferedTransport(undefined, (data: Buffer) => { body = data; });
  const out = new thrift.TBinaryProtocol(transport);
  out.writeMessageBegin('OpenSession', thrift.Thrift.MessageType.CALL, 42);
  out.writeStructBegin('args'); out.writeFieldBegin('req', thrift.Thrift.Type.STRUCT, 1); out.writeStructBegin('req');
  for (let i = 0; i < fieldCount; i++) {
    out.writeFieldBegin(`unknown${i}`, thrift.Thrift.Type.STRING, 100); out.writeString('x'); out.writeFieldEnd();
  }
  if (nested) {
    out.writeFieldBegin('nested', thrift.Thrift.Type.STRUCT, 50); for (let i = 0; i < nested; i++) { out.writeStructBegin('nested'); out.writeFieldBegin('next', thrift.Thrift.Type.STRUCT, 1); }
    for (let i = 0; i < nested; i++) { out.writeStructEnd(); out.writeFieldEnd(); } out.writeStructEnd(); out.writeFieldEnd();
  }
  out.writeFieldStop(); out.writeStructEnd(); out.writeFieldEnd(); out.writeFieldStop(); out.writeStructEnd(); out.writeMessageEnd(); out.flush();
  return body!;
}

test('decodes a call produced by the Apache-generated Hive client and encodes the generated response', () => {
  const decoded = decodeRequest(generatedOpenSession());
  assert.equal(decoded.method, 'OpenSession');
  assert.equal(decoded.sequenceId, 1);
  assert.equal((decoded.request as any).username, 'jdbc-user');
  const response = generated('TOpenSessionResp', { status: generated('TStatus', { statusCode: 0 }), serverProtocolVersion: 10 });
  const reply = encodeReply(decoded.method, decoded.sequenceId, response);
  let received:any; thrift.TBufferedTransport.receiver((transport:any) => { received = transport; })(reply);
  const input = new thrift.TBinaryProtocol(received);
  const header = input.readMessageBegin();
  assert.deepEqual({ fname: header.fname, mtype: header.mtype, rseqid: header.rseqid }, { fname: 'OpenSession', mtype: 2, rseqid: 1 });
  let replyResult:any;
  const generatedClient = new hs2.service.Client(new thrift.TBufferedTransport(), thrift.TBinaryProtocol);
  generatedClient._reqs[1] = (error:any, result:any) => { assert.equal(error, null); replyResult = result; };
  generatedClient.recv_OpenSession(input, header.mtype, header.rseqid);
  assert.equal(replyResult.status.statusCode, 0);
});

test('columnar V6 rows preserve null bitmap, bigint, binary and decimal-as-string', () => {
  const rows = columnarRows(0n, [
    { kind: 'i64', values: [9007199254740993n, null] },
    { kind: 'binary', values: [Buffer.from([1, 2]), null] },
    { kind: 'decimal', values: ['12.340', null] },
  ]);
  assert.equal(rows.columns[0].i64Val.nulls[0], 2);
  assert.equal(rows.columns[1].binaryVal.values[0].toString('hex'), '0102');
  assert.equal(rows.columns[2].stringVal.values[0], '12.340');
});

test('rejects truncation, trailing data, duplicate fields and excessive nesting before generated decoding', () => {
  const valid = generatedOpenSession();
  assert.throws(() => decodeRequest(valid.subarray(0, valid.length - 1)), /truncated/);
  assert.throws(() => decodeRequest(Buffer.concat([valid, Buffer.from([0])])), /trailing bytes/);
  assert.throws(() => decodeRequest(bodyWithUnknownFields(2).subarray(0)), /duplicate field/);
  assert.throws(() => decodeRequest(bodyWithUnknownFields(0, hs2.limits.MAX_DEPTH + 1)), /maximum nesting depth/);
});

test('keeps Int64 exact and fails closed at typed/output boundaries', () => {
  assert.equal(i64('9223372036854775807').buffer.toString('hex'), '7fffffffffffffff');
  assert.throws(() => i64(Number.MAX_SAFE_INTEGER + 1), /safe integer/);
  assert.throws(() => encodeRows([{ name: 'x', type: 'unknown' }], [[{ type: 'unknown', value: 'x' }]]), /Unsupported logical type/);
  assert.throws(() => encodeRows([{ name: 'x', type: 'string' }], [[{ type: 'string', value: 'x'.repeat(hs2.limits.MAX_OUTPUT) }]]), /budget/);
});

// DAT-279 (CMP-02): method that the gateway does not answer receives the response from a HiveServer2 server, not an HTTP 400.
function callBody(method: string, sequenceId = 7) {
  let body: Buffer | undefined;
  const transport = new thrift.TBufferedTransport(undefined, (data: Buffer) => { body = data; });
  const out = new thrift.TBinaryProtocol(transport);
  out.writeMessageBegin(method, thrift.Thrift.MessageType.CALL, sequenceId);
  out.writeStructBegin('args'); out.writeFieldBegin('req', thrift.Thrift.Type.STRUCT, 1); out.writeStructBegin('req'); out.writeFieldStop(); out.writeStructEnd(); out.writeFieldEnd();
  out.writeFieldStop(); out.writeStructEnd(); out.writeMessageEnd(); out.flush();
  return body!;
}
function replyInput(reply: Buffer) {
  let received: any; thrift.TBufferedTransport.receiver((transport: any) => { received = transport; })(reply);
  return new thrift.TBinaryProtocol(received);
}

test('a method outside the IDL (GetLog of impyla and PyHive) gets the Thrift UNKNOWN_METHOD exception with its type field', () => {
  const decoded = decodeRequest(callBody('GetLog'));
  assert.equal(decoded.method, 'GetLog');
  assert.ok(decoded.reply);
  const input = replyInput(decoded.reply!);
  const header = input.readMessageBegin();
  assert.deepEqual({ fname: header.fname, mtype: header.mtype, rseqid: header.rseqid }, { fname: 'GetLog', mtype: thrift.Thrift.MessageType.EXCEPTION, rseqid: 7 });
  const error = new thrift.Thrift.TApplicationException(); error.read(input);
  assert.equal(error.type, thrift.Thrift.TApplicationExceptionType.UNKNOWN_METHOD);
  assert.equal(error.message, "Invalid method name: 'GetLog'");
});

test('an IDL method the gateway does not serve gets its own response with an HYC00 error status', () => {
  const decoded = decodeRequest(callBody('GetFunctions', 9));
  assert.ok(decoded.reply);
  const input = replyInput(decoded.reply!);
  const header = input.readMessageBegin();
  assert.deepEqual({ fname: header.fname, mtype: header.mtype }, { fname: 'GetFunctions', mtype: 2 });
  let result: any;
  const client = new hs2.service.Client(new thrift.TBufferedTransport(), thrift.TBinaryProtocol);
  client._reqs[9] = (error: any, value: any) => { assert.equal(error, null); result = value; };
  client.recv_GetFunctions(input, header.mtype, header.rseqid);
  assert.equal(result.status.statusCode, 3);
  assert.equal(result.status.sqlState, 'HYC00');
  assert.equal(decodeRequest(generatedOpenSession()).reply, undefined, 'a served method is decoded, not answered in advance');
});

test('a method name outside the Thrift identifier shape is still rejected before any reply', () => {
  for (const name of ['Get Log', '../GetLog', '1GetLog', 'GetLog\u0000']) assert.throws(() => decodeRequest(callBody(name)), /invalid method name/);
});
