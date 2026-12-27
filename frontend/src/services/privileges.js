// Privileges of the Grant dialog (catalog, schema, table and volume), grouped as in the reference product. Only the privileges the installation
// can store (levelsFor in permissions-api.js) can be picked; the others are listed, disabled, so the dialog reads the same everywhere.
import {phrase} from '../core/i18n.js';
import {levelsFor} from './permissions-api.js';

export const GRANT_KINDS = ['metric_view', 'catalog', 'schema', 'dataset', 'volume', 'function'];
const GROUPS = [
  [phrase('Prerequisite'), ['USE CATALOG', 'USE SCHEMA']],
  [phrase('Metadata'), ['APPLY TAG', 'BROWSE']],
  [phrase('Read'), ['EXECUTE', 'READ FEATURE', 'READ SECRET', 'READ VOLUME', 'REFERENCE SECRET', 'SELECT', 'USE CONNECTION']],
  [phrase('Edit'), ['DELETE', 'INSERT', 'MODIFY', 'REFRESH', 'UPDATE', 'WRITE SECRET', 'WRITE VOLUME']],
  [phrase('Create'), ['CREATE CONNECTION', 'CREATE FUNCTION', 'CREATE MATERIALIZED VIEW', 'CREATE MODEL', 'CREATE SCHEMA', 'CREATE TABLE', 'CREATE VOLUME']],
  [phrase('Other'), ['ALL PRIVILEGES', 'EXTERNAL USE SCHEMA', 'MANAGE', 'READ METADATA']],
];
const ONLY = {
  schema: new Set(['CREATE CONNECTION', 'CREATE SCHEMA']),
  dataset: new Set(['EXECUTE', 'READ FEATURE', 'READ SECRET', 'READ VOLUME', 'REFERENCE SECRET', 'USE CONNECTION', 'WRITE SECRET', 'WRITE VOLUME', 'CREATE CONNECTION', 'CREATE FUNCTION', 'CREATE MATERIALIZED VIEW', 'CREATE MODEL', 'CREATE SCHEMA', 'CREATE TABLE', 'CREATE VOLUME', 'EXTERNAL USE SCHEMA']),
  volume: new Set(['EXECUTE', 'READ FEATURE', 'READ SECRET', 'REFERENCE SECRET', 'SELECT', 'USE CONNECTION', 'DELETE', 'INSERT', 'MODIFY', 'REFRESH', 'UPDATE', 'WRITE SECRET', 'CREATE CONNECTION', 'CREATE FUNCTION', 'CREATE MATERIALIZED VIEW', 'CREATE MODEL', 'CREATE SCHEMA', 'CREATE TABLE', 'CREATE VOLUME', 'EXTERNAL USE SCHEMA', 'READ METADATA']),
};
// A function has EXECUTE, APPLY TAG and MANAGE.
ONLY.metric_view = new Set(GROUPS.flatMap(([, list]) => list).filter(privilege => !['SELECT', 'MANAGE'].includes(privilege)));
ONLY.function = new Set(GROUPS.flatMap(([, list]) => list).filter(privilege => !['EXECUTE', 'APPLY TAG', 'MANAGE'].includes(privilege)));
// The level a privilege is stored as, or null when this installation cannot store it for the kind.
export function levelOf(kind, privilege) {
  const levels = levelsFor(kind);
  if (levels.includes(privilege)) return privilege;
  if (privilege === 'MANAGE' && levels.includes('manage')) return 'manage';
  return null;
}
export const privilegeGroups = kind => GROUPS.map(([name, list]) => [name, list.filter(privilege => !(ONLY[kind]?.has(privilege)))]).filter(([, list]) => list.length);
export const isSupported = (kind, privilege) => levelOf(kind, privilege) !== null;
const PRESETS = {
  'Data Reader': ['USE CATALOG', 'USE SCHEMA', 'EXECUTE', 'READ VOLUME', 'SELECT'],
  'Data Editor': ['USE CATALOG', 'USE SCHEMA', 'EXECUTE', 'READ VOLUME', 'SELECT', 'MODIFY', 'WRITE VOLUME', 'CREATE VOLUME'],
  'Data Owner': ['ALL PRIVILEGES'],
};
export const presetNames = Object.keys(PRESETS);
// The privileges of a preset that apply to the kind and that this installation can store.
export const presetPrivileges = (kind, name) => {
  const listed = new Set(privilegeGroups(kind).flatMap(([, list]) => list));
  return (PRESETS[name] || []).filter(privilege => listed.has(privilege) && isSupported(kind, privilege));
};
