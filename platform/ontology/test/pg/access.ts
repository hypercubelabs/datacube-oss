// Fixture Access Scenario (SEC-02): subjects with different readings of the same four types. Each one exists in both tenants.
//   modeler defines types and reads everything (not tested as restricted
//   reader) ana Order: everything but orderedAt, only BR region (line filter); Customer without creditLimit and contactEmail; Supplier and Delivery
//   Entire Bia Order without customerId and supplierId, all lines; no rule on Customer, Supplier or Delivery
//   cid Whole Customer; no Order eva Whole
//   Order, only region outside BR (filter not_in); written only in priority dan
//   Delivery: reads everything and writes operationalDate; Order: reads all and writes priority (all
//   lines) wil Order with permission without any property
//   (403) zoe no rules
import type { TenantSession } from '@datacube/db';
import { registerRowFilter } from '@datacube/catalog';
import { A, WS, everyCustomerColumn, everyDeliveryColumn, everyOrderColumn, everySupplierColumn, principal, str } from './world.ts';
import type { World } from './world.ts';

export interface Filters {
  brOnly: string;
  notBr: string;
}

export async function seedAccess(w: World, tenant: string): Promise<Filters> {
  const installer = principal('system-installer', tenant, 'service');
  const register = (s: TenantSession, operator: 'in' | 'not_in') => registerRowFilter(s, { actor: installer, requestId: 'seed' }, { column: 'region', operator, values: [str('BR')] });
  const brOnly = (await w.run(tenant, s => register(s, 'in'))).digest;
  const notBr = (await w.run(tenant, s => register(s, 'not_in'))).digest;
  const read = (who: string, kind: string, columns: string[], digest: string | null = null, operations = ['read']) =>
    w.rule(tenant, { policyId: `${who}-${kind}-${operations.join('')}`, subject: { kind: 'human', id: who }, resource: { kind: 'object-type', id: kind }, operations, allowedColumns: columns, rowFilterDigest: digest });
  await read('ana', 'order', everyOrderColumn.filter(name => name !== 'orderedAt'), brOnly);
  await read('ana', 'customer', ['customerId', 'name', 'segment', 'region']);
  await read('ana', 'supplier', everySupplierColumn);
  await read('ana', 'delivery', everyDeliveryColumn);
  await read('bia', 'order', ['orderId', 'status', 'amount', 'region', 'promisedDate']);
  await read('cid', 'customer', everyCustomerColumn);
  await read('eva', 'order', everyOrderColumn, notBr);
  await read('eva', 'order', ['priority'], notBr, ['write']);
  await read('dan', 'delivery', everyDeliveryColumn);
  await read('dan', 'delivery', ['operationalDate'], null, ['write']);
  await read('dan', 'order', everyOrderColumn);
  await read('dan', 'order', ['priority'], null, ['write']);
  await read('wil', 'order', []);
  return { brOnly, notBr };
}

export const REGIONS = { BR: ['PED-1001', 'PED-1002', 'PED-1003', 'PED-1004'], AR: ['PED-1005', 'PED-1006'], CL: ['PED-1007', 'PED-1008'] } as const;
export { A, WS };
