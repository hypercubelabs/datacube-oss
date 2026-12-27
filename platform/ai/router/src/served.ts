// Serving endpoints with multiple entities served and % traffic division (SRV-02, SRV-03). Pure and synchronous, such as rules.ts.
// The endpoint is the model id that the Server endpoints screen lists; entities stay in rules.servedEndpoints of the policy (versioned together).
// Endpoint without input = 1 entity (the model itself) with 100%, the form of before.
import { randomInt } from 'node:crypto';
import type { RoutingPolicy } from '@datacube/contracts-ts';

export interface ServedEntity { name: string; model: string; trafficPercentage: number }
export interface ServedEndpoint { version: number; entities: ServedEntity[] }
type Endpoints = Record<string, ServedEndpoint>;

/** Endpoint Entities (the implicit form when there is no entry). */
export function servedEndpoint(rules: RoutingPolicy['rules'] | null | undefined, endpoint: string): ServedEndpoint {
  const found = rules?.servedEndpoints?.[endpoint];
  return found ?? { version: 1, entities: [{ name: endpoint, model: endpoint, trafficPercentage: 100 }] };
}
export const hasServedEndpoint = (rules: RoutingPolicy['rules'] | null | undefined, endpoint: string): boolean =>
  rules?.servedEndpoints?.[endpoint] !== undefined;

/** Closed error: at least one entity, names and models without repetition, integer percentages 0.100 that add up exactly 100. */
export function servedProblem(entities: readonly ServedEntity[]): string | null {
  if (!Array.isArray(entities) || entities.length < 1) return 'entities';
  if (new Set(entities.map(e => e.name)).size !== entities.length) return 'duplicate_name';
  if (new Set(entities.map(e => e.model)).size !== entities.length) return 'duplicate_model';
  if (!entities.every(e => Number.isInteger(e.trafficPercentage) && e.trafficPercentage >= 0 && e.trafficPercentage <= 100)) return 'trafficPercentage';
  return entities.reduce((sum, e) => sum + e.trafficPercentage, 0) === 100 ? null : 'traffic_sum';
}

/** Server draw: a 0.99 per request slice, taken from the random source of the process. It never comes from the client (requisition id, header or body). */
export const randomSlice = (): number => randomInt(100);

/**
 * * Weighted choice: the slice drawn by the server (0..99) falls into one of the 100 slices and each entity occupies as many slices as its percentage, in
 * the order of the list. The slice is drawn once per request and travels with the request: fallback remakes the choice without rescheduling.
 */
export function pickEntity(entities: readonly ServedEntity[], slice: number): ServedEntity {
  let upTo = 0;
  for (const entity of entities) {
    upTo += entity.trafficPercentage;
    if (slice < upTo) return entity;
  }
  return entities[entities.length - 1]!;
}

/** Entities in order of preference: the first drawn, then the other from the highest to the lowest percentage (reserve). Percentage 0 only serves as a reserve. */
export function entityOrder(entities: readonly ServedEntity[], slice: number): ServedEntity[] {
  const first = pickEntity(entities, slice);
  return [first, ...entities.filter(e => e !== first).sort((a, b) => b.trafficPercentage - a.trafficPercentage)];
}

const sameEntities = (a: readonly ServedEntity[], b: readonly ServedEntity[]): boolean =>
  a.length === b.length && a.every((e, i) => e.name === b[i]!.name && e.model === b[i]!.model && e.trafficPercentage === b[i]!.trafficPercentage);

/** The endpoint version is from the server: equal to the previous one if the entities did not change, except the previous one + 1. New policy (`previous` null): all v1. */
export function stampVersions(rules: RoutingPolicy['rules'] | undefined, previous: RoutingPolicy['rules'] | null | undefined): RoutingPolicy['rules'] | undefined {
  const next = rules?.servedEndpoints;
  if (!rules || !next) return rules;
  const before = previous?.servedEndpoints ?? {};
  const stamped: Endpoints = {};
  for (const [endpoint, value] of Object.entries(next)) {
    const old = before[endpoint] ?? servedEndpoint(undefined, endpoint);
    if (previous === null) { stamped[endpoint] = { version: 1, entities: value.entities }; continue; }
    stamped[endpoint] = { version: sameEntities(old.entities, value.entities) ? old.version : old.version + 1, entities: value.entities };
  }
  return { ...rules, servedEndpoints: stamped };
}
