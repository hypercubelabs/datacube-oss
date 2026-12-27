// List of dashboards (DAT-276, DSH front): the filters that the screen applies on the items that the server has already authorized
// and sent (search, owner, status, tags and domain), those that go as route parameter (Popular, Location, Last Modified)
// and example gallery templates. Pure functions for testing check without browser.
import {phrase} from '../core/i18n.js';
import {sinceDays} from './list-meta.js';
import {domainMatchesTags} from './discover-domains.js';

// Status of the "Show all filters" panel of the reference in the same order.
export const STATUS_KEYS = Object.freeze(['certified', 'deprecated', 'favorite', 'shared', 'popular']);
export const emptyFilters = () => ({owner: '', location: '', status: [], days: 0, tags: [], domains: []});
// Dominion of a dashboard by tag, with the rule that Discover uses in the tables: "domain:Nome" or "domain=Name".
export const tagDomain = tag => /^domain[:=](.+)$/i.exec(String(tag ?? ''))?.[1]?.trim() || null;
// Domains that the list offers: the Management Discover (DAT-248, GOV-03), the same source as the Discover and the Catalog.
export function dashboardDomains(u) {
  const names = new Map();
  for (const d of u.domainOptions || []) if (d?.name) names.set(d.name.toLowerCase(), d);
  return [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// Route parameters GET /v1/dashboards: Owned by me, the clicked tag, Modified this week or Last Modified (valuate the smaller
// window), Popular (opened by someone in the last 30 days, most viewed first) and Location (Workspace folder, with subfolders).
export function listFilters(u, now = Date.now()) {
  const f = u.filters ?? emptyFilters(), windows = [u.week ? 7 : 0, f.days || 0].filter(Boolean);
  return {owner: u.mine ? 'me' : undefined, tag: u.tag || undefined, modifiedSince: windows.length ? sinceDays(Math.min(...windows), now) : undefined, sort: u.sort || 'relevance', popular: f.status.includes('popular') || undefined, parentId: f.location || undefined};
}
// What the screen filters on the items read: name text, chosen owner, favorite, certified or deprecated
// certification, shared with me, all tagged tags and any of the domains marked.
export function visibleDashboards(u) {
  const q = String(u.query || '').toLowerCase(), f = u.filters ?? emptyFilters(), status = new Set(f.status);
  const certification = ['certified', 'deprecated'].filter(key => status.has(key));
  const domains = f.domains.map(name => (u.domainOptions || []).find(d => d?.name?.toLowerCase() === name.toLowerCase()) || {name, tagKey: null});
  return (u.items || []).filter(item => (!q || String(item.name).toLowerCase().includes(q))
    && (!f.owner || item.ownerId === f.owner)
    && (!status.has('favorite') || item.favorite === true)
    && (!certification.length || certification.includes(item.certification))
    && (!status.has('shared') || !!u.sharedIds?.has(item.id))
    && f.tags.every(tag => (item.tags || []).includes(tag))
    && (!domains.length || domains.some(domain => domainMatchesTags(domain, item.tags || []))));
}
// Reference example gallery. Each example reads the example tables he cites; without them in the installation, Import warns
// and creates nothing (Datacube does not invent data).
export const dashboardSamples = Object.freeze([
  {id: 'nyc', name: 'NYC Taxi Trip Analysis', image: '/assets/dashboards/nyc-taxi-trip.svg', tables: ['samples.nyctaxi.trips'], queries: [
    {key: 'trips_by_day', title: 'Trips by pickup day', kind: 'line', sql: "SELECT date_trunc('day', tpep_pickup_datetime) AS pickup_day, count(*) AS trips FROM samples.nyctaxi.trips GROUP BY 1 ORDER BY 1", mapping: {x: 'pickup_day', y: ['trips']}},
    {key: 'fare_by_distance', title: 'Average fare by trip distance', kind: 'bar', sql: 'SELECT round(trip_distance) AS distance_miles, avg(fare_amount) AS average_fare FROM samples.nyctaxi.trips GROUP BY 1 ORDER BY 1', mapping: {x: 'distance_miles', y: ['average_fare']}},
    {key: 'total_trips', title: 'Total trips', kind: 'counter', sql: 'SELECT count(*) AS trips FROM samples.nyctaxi.trips', mapping: {value: 'trips'}},
  ]},
  {id: 'retail', name: 'Retail Revenue & Supply Chain', image: '/assets/dashboards/retail-revenue-and-supply-chain.svg', tables: ['samples.tpch.orders'], queries: [
    {key: 'revenue_by_month', title: 'Revenue by month', kind: 'line', sql: "SELECT date_trunc('month', o_orderdate) AS order_month, sum(o_totalprice) AS revenue FROM samples.tpch.orders GROUP BY 1 ORDER BY 1", mapping: {x: 'order_month', y: ['revenue']}},
    {key: 'orders_by_priority', title: 'Orders by priority', kind: 'bar', sql: 'SELECT o_orderpriority AS priority, count(*) AS orders FROM samples.tpch.orders GROUP BY 1 ORDER BY 1', mapping: {x: 'priority', y: ['orders']}},
    {key: 'total_revenue', title: 'Total revenue', kind: 'counter', sql: 'SELECT sum(o_totalprice) AS revenue FROM samples.tpch.orders', mapping: {value: 'revenue'}},
  ]},
]);
// The dashboard document of an example, with saved queries (refs) created for it.
export function sampleDraft(sample, refs) {
  const widgets = sample.queries.map(q => ({id: 'widget-' + q.key.replace(/_/g, '-'), title: q.title, kind: q.kind, query: refs[q.key], mapping: q.mapping}));
  return {title: sample.name, pages: [{id: 'page-overview', title: phrase('Overview'), widgets}]};
}
