import { mutate, pagePath, request, segment } from '../real/api.js';

export const CUSTOM_SOURCE='community-custom-connector';
export const KAFKA_SOURCE='databricks-apache-kafka';
export const DICOMWEB_SOURCE='community-dicomweb-vna-pacs';
export const HL7_SOURCE='community-hl7-v2';
export const FHIR_SOURCE='community-fhir-r4';
const definitions = '/v1/custom-connectors';
const connections = '/v1/custom-connections';
const schedules = '/v1/custom-schedules';
async function list(path, signal) {
  const rows = [];
  let cursor;
  do {
    const {body} = await request(pagePath(path,cursor,100),{signal});
    rows.push(...body.items);
    cursor = body.nextCursor;
  } while (cursor && rows.length < 1000);
  return rows;
}
const command = async (path, body, revision) => (await mutate(path,body,{etag:'"'+revision+'"'})).body;
export const customConnectorsApi = {
  prepareKafka: async () => (await mutate(definitions+'/presets/kafka',{})).body,
  prepareDicomweb: async () => (await mutate(definitions+'/presets/dicomweb',{})).body,
  prepareHl7: async () => (await mutate(definitions+'/presets/hl7-v2',{})).body,
  prepareFhir: async () => (await mutate(definitions+'/presets/fhir-r4',{})).body,
  definitions: signal => list(definitions,signal),
  connections: signal => list(connections,signal),
  register: async body => (await mutate(definitions,body)).body,
  connect: async body => (await mutate(connections,body)).body,
  test: connection => command(connections+'/'+segment(connection.ref.id)+'/test',{},connection.revision),
  describe: (connection,source) => command(connections+'/'+segment(connection.ref.id)+'/describe',source,connection.revision),
  ingest: (connection,body) => command(connections+'/'+segment(connection.ref.id)+'/ingestions',body,connection.revision),
  schedule: async body => (await mutate(schedules,body)).body,
  schedules: signal => list(schedules,signal),
  scheduleState: (schedule,action) => command(schedules+'/'+segment(schedule.ref.id)+'/'+action,{},schedule.revision),
  operation: async (id,signal) => (await request('/v1/custom-ingestions/'+segment(id),{signal})).body,
};
