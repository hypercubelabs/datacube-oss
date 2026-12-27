import { Refusal } from '@datacube/contracts-ts';
import type { ObjectTypeRequest } from '@datacube/contracts-ts';
import type { ListOptions } from './pagination.ts';

export interface TypeListOptions extends ListOptions { q?: string; group?: string }

export function metadataOf(definition: ObjectTypeRequest) {
  return {
    displayName: definition.displayName ?? definition.typeId,
    pluralName: definition.pluralName ?? definition.displayName ?? definition.typeId,
    description: definition.description ?? '',
    icon: definition.icon ?? 'cube',
    color: definition.color ?? '#6366F1',
    groups: definition.groups ?? [],
    // DAT-111: Contact point and title only appear when defined (without chosen title, the screens follow their rule).
    aliases: definition.aliases ?? [],
    ...(definition.contact === undefined ? {} : { contact: definition.contact }),
    ...(typeof definition.titleProperty === 'string' ? { titleProperty: definition.titleProperty } : {}),
    // Aba Capabilities: Only appear when someone has turned off or reconnected the key (absent = turned on).
    ...(definition.editsEnabled === undefined ? {} : { editsEnabled: definition.editsEnabled }),
    ...(definition.actionsEnabled === undefined ? {} : { actionsEnabled: definition.actionsEnabled }),
    // DAT-248: The other Capabilities keys and synchronization of the Data sources tab, also when someone moved.
    ...(definition.searchEnabled === undefined ? {} : { searchEnabled: definition.searchEnabled }),
    ...(definition.objectViewsEnabled === undefined ? {} : { objectViewsEnabled: definition.objectViewsEnabled }),
    ...(definition.timeSeriesEnabled === undefined ? {} : { timeSeriesEnabled: definition.timeSeriesEnabled }),
    ...(definition.geoEnabled === undefined ? {} : { geoEnabled: definition.geoEnabled }),
    ...(definition.geoProperties === undefined ? {} : { geoProperties: definition.geoProperties }),
    ...(definition.sourceSync === undefined ? {} : { sourceSync: definition.sourceSync }),
  };
}

// Capabilities tab keys (Palantir: "Edits" of type). With "Actions" turned off, objects of type do not enter any Action; with
// "User edits" turned off, no Action changes objects of type (property, creation, deletion, link that exits from it).
interface Capabilities { editsEnabled?: boolean; actionsEnabled?: boolean }
export const actionsAllowed = (type: Capabilities): boolean => type.actionsEnabled !== false;
export const editsAllowed = (type: Capabilities): boolean => actionsAllowed(type) && type.editsEnabled !== false;

// DAT-248: Search and indexing, Object views, Time series and Geospatial (absent = turned on) and source synchronization (absent = automatic).
interface Switches { searchEnabled?: boolean; objectViewsEnabled?: boolean; timeSeriesEnabled?: boolean; geoEnabled?: boolean; sourceSync?: 'automatic' | 'manual' }
export const searchAllowed = (type: Switches): boolean => type.searchEnabled !== false;
export const objectViewsAllowed = (type: Switches): boolean => type.objectViewsEnabled !== false;
export const timeSeriesAllowed = (type: Switches): boolean => type.timeSeriesEnabled !== false;
export const geoAllowed = (type: Switches): boolean => type.geoEnabled !== false;
export const manualSync = (type: Switches): boolean => type.sourceSync === 'manual';
const switchLabel = { search: 'Search and indexing', views: 'Object views', series: 'Time series', geo: 'Geospatial' } as const;
/** Refuse (422) a disabled Capabilities key, with the type name and where to reconnect; only after allowing the type reading. */
export function switchOff(name: string, what: keyof typeof switchLabel, field = 'type'): Refusal {
  return new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }], { message: `${switchLabel[what]} is turned off for ${name} (Ontology Manager, Capabilities).` });
}
/** Refuses (422) with the display name of the type and where to reconnect; only after allowing, not to reveal type that the person does not read. */
export function capabilityOff(name: string, what: 'edits' | 'actions', field = 'rules'): Refusal {
  return new Refusal(422, 'capability_unsupported', [{ field, reason: 'unsupported' }], {
    message: what === 'edits' ? `User edits are turned off for ${name} (Ontology Manager, Capabilities).` : `Actions are turned off for ${name} (Ontology Manager, Capabilities).`,
  });
}

export function typeFilters(options: TypeListOptions): { q: string; group: string | null } {
  if (options.q !== undefined && (typeof options.q !== 'string' || [...options.q].length > 256)) throw new Refusal(400, 'invalid_schema', [{ field: 'q', reason: 'invalid' }]);
  if (options.group !== undefined && (typeof options.group !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(options.group))) throw new Refusal(400, 'invalid_schema', [{ field: 'group', reason: 'invalid' }]);
  return { q: (options.q ?? '').trim().toLocaleLowerCase('pt-BR'), group: options.group ?? null };
}

export function matchesType(definition: ObjectTypeRequest, filters: ReturnType<typeof typeFilters>): boolean {
  const meta = metadataOf(definition);
  return (filters.group === null || meta.groups.includes(filters.group)) &&
    [definition.typeId, meta.displayName, meta.pluralName, meta.description, ...meta.aliases].some(value => value.toLocaleLowerCase('pt-BR').includes(filters.q));
}
