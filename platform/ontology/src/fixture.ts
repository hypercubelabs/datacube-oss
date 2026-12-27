// Synthetic flow fixture "backward order triage": Customer, Supplier, Order and Delivery. All data is invented (names, e-mails
// in .invalid domain, values) and deterministic. It serves ontology tests and the following tasks (actions, applications, Tess).
import type { LogicalColumn, LogicalSchema, ObjectTypeRequest, ResourceRef, TypedValue } from '@datacube/contracts-ts';

const column = (name: string, type: LogicalColumn['type'], nullable = false, extra: Partial<LogicalColumn> = {}): LogicalColumn => ({ name, type, nullable, ...extra });
const money = (name: string): LogicalColumn => column(name, 'decimal', false, { precision: 12, scale: 2 });

export const fixtureDatasets = { customers: 'customers', suppliers: 'suppliers', orders: 'orders', deliveries: 'deliveries' } as const;
export type FixtureDataset = keyof typeof fixtureDatasets;

export const fixtureSchemas: Record<FixtureDataset, LogicalSchema> = {
  customers: { schemaVersion: 'v1', columns: [column('customerId', 'string'), column('name', 'string'), column('segment', 'string'), column('region', 'string'), money('creditLimit'), column('contactEmail', 'string', true)] },
  suppliers: { schemaVersion: 'v1', columns: [column('supplierId', 'string'), column('name', 'string'), column('country', 'string'), column('rating', 'integer')] },
  orders: { schemaVersion: 'v1', columns: [column('orderId', 'string'), column('customerId', 'string'), column('supplierId', 'string'), column('status', 'string'), money('amount'), column('region', 'string'), column('orderedAt', 'date'), column('promisedDate', 'date')] },
  deliveries: { schemaVersion: 'v1', columns: [column('deliveryId', 'string'), column('orderId', 'string'), column('carrier', 'string'), column('promisedDate', 'date')] },
};

const s = (value: string): TypedValue => ({ type: 'string', value });
const i = (value: number): TypedValue => ({ type: 'integer', value: String(value) });
const d = (value: string): TypedValue => ({ type: 'decimal', value });
const date = (value: string): TypedValue => ({ type: 'date', value });
const nil: TypedValue = { type: 'null', value: null };

/** The rows of each dataset, in the order of the columns of `fixtureSchemas`. */
export function fixtureRows(): Record<FixtureDataset, TypedValue[][]> {
  return {
    customers: [
      [s('C-001'), s('Cliente Alfa'), s('varejo'), s('BR'), d('50000.00'), s('contato001@exemplo.invalid')],
      [s('C-002'), s('Cliente Beta'), s('industria'), s('BR'), d('120000.00'), nil],
      [s('C-003'), s('Cliente Gama'), s('servicos'), s('AR'), d('30000.00'), s('contato003@exemplo.invalid')],
      [s('C-004'), s('Cliente Delta'), s('varejo'), s('CL'), d('8000.00'), nil],
    ],
    suppliers: [
      [s('S-01'), s('Fornecedor Um'), s('BR'), i(5)],
      [s('S-02'), s('Fornecedor Dois'), s('AR'), i(3)],
    ],
    orders: [
      [s('PED-1001'), s('C-001'), s('S-01'), s('open'), d('1500.00'), s('BR'), date('2026-09-01'), date('2026-09-20')],
      [s('PED-1002'), s('C-001'), s('S-02'), s('delayed'), d('800.50'), s('BR'), date('2026-09-02'), date('2026-09-15')],
      [s('PED-1003'), s('C-002'), s('S-01'), s('shipped'), d('22000.00'), s('BR'), date('2026-09-03'), date('2026-09-18')],
      [s('PED-1004'), s('C-002'), s('S-01'), s('delayed'), d('4300.00'), s('BR'), date('2026-09-05'), date('2026-09-12')],
      [s('PED-1005'), s('C-003'), s('S-02'), s('open'), d('990.00'), s('AR'), date('2026-09-06'), date('2026-09-25')],
      [s('PED-1006'), s('C-003'), s('S-02'), s('delayed'), d('15000.00'), s('AR'), date('2026-09-07'), date('2026-09-14')],
      [s('PED-1007'), s('C-004'), s('S-01'), s('delivered'), d('300.00'), s('CL'), date('2026-09-08'), date('2026-09-16')],
      [s('PED-1008'), s('C-004'), s('S-02'), s('delayed'), d('6100.00'), s('CL'), date('2026-09-09'), date('2026-09-13')],
    ],
    deliveries: [
      [s('ENT-01'), s('PED-1001'), s('Transportadora X'), date('2026-09-20')],
      [s('ENT-02'), s('PED-1002'), s('Transportadora Y'), date('2026-09-15')],
      [s('ENT-03'), s('PED-1004'), s('Transportadora X'), date('2026-09-12')],
      [s('ENT-04'), s('PED-1006'), s('Transportadora Y'), date('2026-09-14')],
      [s('ENT-05'), s('PED-1008'), s('Transportadora X'), date('2026-09-13')],
    ],
  };
}

interface Scope {
  tenantId: string;
  workspaceId: string;
}
const ref = (scope: Scope, kind: string, id: string, version = 'current'): ResourceRef => ({ ...scope, kind, id, version });

/**
 * * The ObjectTypeRequest of each type of fixture (order of creation: Customer, Supplier, Order, Delivery, because the relationships point to types that already exist). `datasets`
 * says the real id of each dataset of origin (the catalog generates the id of the asset); Without it, it's worth the logical name.
 */
export function fixtureTypes(scope: Scope, datasets: Record<FixtureDataset, string> = fixtureDatasets): Record<'customer' | 'supplier' | 'order' | 'delivery', ObjectTypeRequest> {
  const source = (name: FixtureDataset, columnName: string) => ({ column: fixtureSchemas[name].columns.find(candidate => candidate.name === columnName)!, owner: 'source' as const, derivation: null });
  const allSource = (name: FixtureDataset) => fixtureSchemas[name].columns.map(entry => ({ column: entry, owner: 'source' as const, derivation: null }));
  const dataset = (name: FixtureDataset) => ({ dataset: ref(scope, 'dataset', datasets[name]), strategy: 'materialized' as const });
  return {
    customer: { typeId: 'customer', identifierProperty: 'customerId', properties: allSource('customers'), interfaces: [], relations: [], projection: dataset('customers') },
    supplier: { typeId: 'supplier', identifierProperty: 'supplierId', properties: allSource('suppliers'), interfaces: [], relations: [], projection: dataset('suppliers') },
    order: {
      typeId: 'order',
      identifierProperty: 'orderId',
      properties: [...allSource('orders'), { column: column('priority', 'integer', true), owner: 'operational', derivation: null }],
      interfaces: [],
      relations: [
        { name: 'customerId', targetType: ref(scope, 'object-type', 'customer'), cardinality: 'one', onDelete: 'restrict' },
        { name: 'supplierId', targetType: ref(scope, 'object-type', 'supplier'), cardinality: 'one', onDelete: 'unlink' },
      ],
      projection: dataset('orders'),
    },
    delivery: {
      typeId: 'delivery',
      identifierProperty: 'deliveryId',
      properties: [
        source('deliveries', 'deliveryId'), source('deliveries', 'orderId'), source('deliveries', 'carrier'), source('deliveries', 'promisedDate'),
        { column: column('operationalDate', 'date', true), owner: 'operational', derivation: null },
        { column: column('delayDays', 'integer', true), owner: 'derived', derivation: { function: 'days_between', arguments: ['promisedDate', 'operationalDate'] } },
        { column: column('isLate', 'boolean', true), owner: 'derived', derivation: { function: 'is_after', arguments: ['operationalDate', 'promisedDate'] } },
      ],
      interfaces: [],
      relations: [{ name: 'orderId', targetType: ref(scope, 'object-type', 'order'), cardinality: 'one', onDelete: 'tombstone' }],
      projection: dataset('deliveries'),
    },
  };
}
