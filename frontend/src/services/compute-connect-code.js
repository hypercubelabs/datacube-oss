// Generate SQL warehouse connection snippets and files for the connection dialog.
// The warehouse uses HiveServer2 over HTTP with the username "token" and a personal access token as the password.
// platform/api/test/pg/sql-gateway-clients.test.ts uses this same module to test the gateway with
// impyla, gohive, dbt-hive and Apache Hive JDBC clients in isolated containers.
// Keep this module free of browser dependencies so tests and the application share the generators.
// The connection endpoint returns hostname, port, httpPath and jdbcUrl.

export const CODE_TOOLS = Object.freeze(['Python', 'Java', 'Node.js', 'Go', 'dbt']);
export const FILE_TOOLS = Object.freeze(['Tableau', 'Power BI']);
// Pinned versions of tested clients (the same as platform/api/test/hs2-clients).
export const CLIENTS = Object.freeze({impyla: '0.24.0', gohive: 'v1.8.1', dbtHive: '1.11.2', hiveJdbc: '4.0.1', hiveDriver: '0.3.0'});
// HiveServer2 ODBC Driver that the Power BI file names (Power BI does not have JDBC; ODBC is installed separately).
export const ODBC_DRIVER = 'Cloudera ODBC Driver for Apache Hive';

const loopback = host => ['127.0.0.1', 'localhost', '::1'].includes(String(host));
const quote = value => JSON.stringify(String(value ?? ''));
const portOf = conn => Number(conn?.port) || 443;
// impyla, gohive and dbt-hive mount the URL as <origin>/<path>: the path goes without the initial bar.
const relativePath = conn => String(conn?.httpPath ?? '').replace(/^\/+/, '');
const secure = conn => !loopback(conn?.hostname);

function python(conn) {
  return [
    `# pip install impyla==${CLIENTS.impyla}`, 'import os', 'from impala.dbapi import connect', '',
    'connection = connect(',
    `    host=${quote(conn.hostname)},`, `    port=${portOf(conn)},`,
    '    use_http_transport=True,', `    http_path=${quote(relativePath(conn))},`,
    `    use_ssl=${secure(conn) ? 'True' : 'False'},`, ...(secure(conn) ? ['    verify_cert=True,'] : []),
    '    auth_mechanism="PLAIN",',
    '    # User name "token"; the password is a personal access token, read from the environment.',
    '    user="token",', '    password=os.environ["DATACUBE_TOKEN"],', ')', '',
    'cursor = connection.cursor()', 'cursor.execute("SELECT 1 AS id")', 'print(cursor.fetchall())', '',
    'cursor.close()', 'connection.close()'].join('\n');
}

function go(conn) {
  return [
    `// go get github.com/beltran/gohive@${CLIENTS.gohive}`, 'package main', '', 'import (', '\t"context"', ...(secure(conn) ? ['\t"crypto/tls"'] : []),
    '\t"fmt"', '\t"log"', '\t"os"', '', '\t"github.com/beltran/gohive"', ')', '',
    'func main() {', '\tconfiguration := gohive.NewConnectConfiguration()', '\tconfiguration.TransportMode = "http"',
    `\tconfiguration.HTTPPath = ${quote(relativePath(conn))}`, ...(secure(conn) ? ['\tconfiguration.TLSConfig = &tls.Config{}'] : []),
    '\t// User name "token"; the password is a personal access token, read from the environment.',
    '\tconfiguration.Username = "token"', '\tconfiguration.Password = os.Getenv("DATACUBE_TOKEN")',
    `\tconnection, err := gohive.Connect(${quote(conn.hostname)}, ${portOf(conn)}, "NONE", configuration)`,
    '\tif err != nil {', '\t\tlog.Fatal(err)', '\t}', '\tdefer connection.Close()', '',
    '\tctx := context.Background()', '\tcursor := connection.Cursor()', '\tdefer cursor.Close()',
    '\tcursor.Exec(ctx, "SELECT 1 AS id")', '\tif cursor.Err != nil {', '\t\tlog.Fatal(cursor.Err)', '\t}',
    '\tvar id int64', '\tfor cursor.HasMore(ctx) {', '\t\tcursor.FetchOne(ctx, &id)', '\t\tif cursor.Err != nil {', '\t\t\tlog.Fatal(cursor.Err)', '\t\t}',
    '\t\tfmt.Println(id)', '\t}', '}'].join('\n');
}

function dbt(conn) {
  return [
    `# pip install dbt-hive==${CLIENTS.dbtHive}`, '# profiles.yml (then run: dbt debug)', 'datacube:', '  target: dev', '  outputs:', '    dev:',
    '      type: hive', '      auth_type: ldap', `      host: ${quote(conn.hostname)}`, `      port: ${portOf(conn)}`,
    '      use_http_transport: true', `      http_path: ${quote(relativePath(conn))}`, `      use_ssl: ${secure(conn)}`, '      schema: default',
    '      # User name "token"; the password is a personal access token, read from the environment.',
    '      username: token', '      password: "{{ env_var(\'DATACUBE_TOKEN\') }}"'].join('\n');
}

function java(conn) {
  return [
    `// Apache Hive JDBC ${CLIENTS.hiveJdbc} (hive-jdbc-${CLIENTS.hiveJdbc}-standalone.jar on the class path).`,
    'import java.sql.Connection;', 'import java.sql.DriverManager;', 'import java.sql.ResultSet;', '',
    'public class Main {', '  public static void main(String[] args) throws Exception {',
    `    String url = ${quote(conn.jdbcUrl)};`,
    '    // User name "token"; the password is a personal access token, read from the environment.',
    '    try (Connection connection = DriverManager.getConnection(url, "token", System.getenv("DATACUBE_TOKEN"));',
    '         ResultSet schemas = connection.getMetaData().getSchemas()) {',
    '      while (schemas.next()) System.out.println(schemas.getString("TABLE_SCHEM"));', '    }', '  }', '}'].join('\n');
}

function node(conn) {
  return [
    `// npm install hive-driver@${CLIENTS.hiveDriver}`, "const hive = require('hive-driver');", 'const { TCLIService, TCLIService_types } = hive.thrift;', '',
    'async function main() {', '  const client = new hive.HiveClient(TCLIService, TCLIService_types);', '  await client.connect(',
    `    { host: ${quote(conn.hostname)}, port: ${portOf(conn)}, options: { path: ${quote(conn.httpPath)}, https: ${secure(conn)} } },`,
    '    new hive.connections.HttpConnection(),',
    '    // User name "token"; the password is a personal access token, read from the environment.',
    "    new hive.auth.PlainHttpAuthentication({ username: 'token', password: process.env.DATACUBE_TOKEN })", '  );',
    '  const session = await client.openSession({ client_protocol: TCLIService_types.TProtocolVersion.HIVE_CLI_SERVICE_PROTOCOL_V6 });',
    '  const utils = new hive.HiveUtils(TCLIService_types);',
    "  const operation = await session.getSchemas({ schemaName: '%' });",
    '  await utils.waitUntilReady(operation, false, () => {});', '  await utils.fetchAll(operation);',
    '  console.log(utils.getResult(operation).getValue());',
    '  await operation.close();', '  await session.close();', '  await client.close();', '}',
    'main().catch(error => { console.error(error); process.exitCode = 1; });'].join('\n');
}

/** Tool connection code, with actual values of the warehouse; '' for tool without proven client. */
export function connectToolCode(tool, conn) {
  if (!conn || !CODE_TOOLS.includes(tool)) return '';
  return {Python: python, Java: java, 'Node.js': node, Go: go, dbt}[tool](conn);
}

const xml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
const fileBase = name => String(name || 'datacube').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'datacube';

// Catalog table ("Open in Tableau Desktop" and "Open in Power BI Desktop", DAT-264): the HiveServer2 session database becomes
// catalog.schema (the gateway accepts catalog.schema in use:database), the JDBC URL and the ODBC Schema. Simple Catalog names only.
const NAME = /^[A-Za-z0-9_]{1,63}$/;
export function tableOf(table) {
  const parts = String(table?.fullName || '').split('.'), [catalog, schema, name] = parts.length === 3 ? parts : [table?.catalog, table?.schema, table?.name];
  return [catalog, schema, name].every(part => NAME.test(String(part ?? ''))) ? {catalog, schema, name} : null;
}
// Warehouse URL JDBC with another database: jdbc:hive2://<host>:<port>/<database>;<properties>.
const jdbcFor = (conn, table) => {
  if (!table) return conn.jdbcUrl;
  const url = String(conn.jdbcUrl ?? ''), at = /^(jdbc:hive2:\/\/[^/;?]+\/)[^;?]*(.*)$/.exec(url);
  return at ? `${at[1]}${table.catalog}.${table.schema}${at[2]}` : null;
};

// Tableau Desktop, "Other Databases (JDBC)" connector (genericjdbc class, SQL-92 dialect) with Apache Hive JDBC: the same driver and the
// same JDBC URL in Java. The file does not save password; Tableau asks user (token) and password (PAT) on opening.
// With the table, the URL opens the session in her catalog.schema and the source already comes with the table (relation), as Tableau records.
function tableau(conn, name, table) {
  const caption = table ? `${table.catalog}.${table.schema}.${table.name} (${conn.hostname})` : `${name || 'Datacube'} (${conn.hostname})`;
  const database = table ? `${table.catalog}.${table.schema}` : 'default', schema = table ? table.schema : 'default';
  return [
    "<?xml version='1.0' encoding='utf-8' ?>",
    `<datasource formatted-name='${xml(caption)}' inline='true' version='18.1' xmlns:user='http://www.tableausoftware.com/xml/user'>`,
    "  <connection class='federated'>", '    <named-connections>',
    `      <named-connection caption='${xml(caption)}' name='genericjdbc.datacube'>`,
    `        <connection class='genericjdbc' dbname='${xml(database)}' dialect='genericjdbc' jdbcproperties='' jdbcurl='${xml(jdbcFor(conn, table))}' port='${portOf(conn)}' schema='${xml(schema)}' server='${xml(conn.hostname)}' username='token' warehouse='' />`,
    '      </named-connection>', '    </named-connections>',
    ...(table ? [`    <relation connection='genericjdbc.datacube' name='${xml(table.name)}' table='[${xml(table.schema)}].[${xml(table.name)}]' type='table' />`] : []),
    '  </connection>', '</datasource>', ''].join('\n');
}

// Power BI Desktop: a PBIDS (0.1 version, a connection) with the ODBC connector; the address follows ODBC Source Reference Data
// (Odbc protocol, address.options). Keys are those of the HiveServer2 ODBC driver: HTTP transport (ThriftTransport=2),
// HTTP, SSL and user and password path (AuthMech=3). PBIDS does not carry credentials: Power BI asks the user token and PAT.
// PBIDS does not choose table: with the table, Schema is her catalog.schema and the Power BI Navigator opens in this schema.
function powerBi(conn, table) {
  const options = {Driver: ODBC_DRIVER, Host: String(conn.hostname), Port: String(portOf(conn)), Schema: table ? `${table.catalog}.${table.schema}` : 'default', HiveServerType: '2', ThriftTransport: '2', HTTPPath: relativePath(conn), SSL: secure(conn) ? '1' : '0', AuthMech: '3', UID: 'token'};
  return JSON.stringify({version: '0.1', connections: [{details: {protocol: 'odbc', address: {options}}, options: {}, mode: 'Import'}]}, null, 2) + '\n';
}

/** Tableau (.tds) or Power BI (.pbids) connection file, with real values from the warehouse; null for another tool. */
// table (optional): the Catalog table, {catalog, schema, name} (see tableOf); the file bears its name.
export function connectionFile(tool, conn, name = '', table = null) {
  if (!conn || !FILE_TOOLS.includes(tool) || tool === 'Tableau' && table && !jdbcFor(conn, table)) return null;
  const base = fileBase(table ? table.name : name);
  if (tool === 'Tableau') return {name: `${base}.tds`, type: 'application/xml', content: tableau(conn, name, table)};
  return {name: `${base}.pbids`, type: 'application/json', content: powerBi(conn, table)};
}
