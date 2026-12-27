// Map Fit, like Palantir Map's Zoom to fit: frame all objects in the linked layers, not only those already loaded.
// The layers load through the visible area of the map (POST /v1/objects:geo with bundles). After a Find, which takes the map to the street level,
// only the pin found is loaded; framing the loaded pins left the map stuck in it. Here every layer is read all over the world, only with latitude
// (the server always returns latitude and longitude) and the date of the timeline when it is valid for the type; the map frames everything and, when moving,
// recharges the layers in the new area.

/** Whole world in the projection of the map (the same area as Find's search). */
export const WORLD = Object.freeze({west: -180, south: -85, east: 180, north: 85});
const plain = value => value && typeof value === 'object' && 'type' in value ? (value.type === 'null' ? null : value.value) : value;

/**
 * * Positions [longitude, latitude] of all objects of given layers.
 * layers: [{body, timeProperty}]: body is the body of the layer objects:geo (type, filters, latitude and longitude); timeProperty is the date property of
 * the timeline when it is worth to the layer. until: the time line instant (ms), or null. With until, the object after it (or no date) is out, as on
 * the map. geo(body, signal) does the reading. Returns null if the order has been cancelled. maxPages limits 1.000 pages objects per layer.
 */
export async function fitPositions(layers, geo, {until = null, signal, maxPages = 10} = {}) {
  const points = [];
  for (const {body, timeProperty} of layers) {
    const timed = until !== null && !!timeProperty;
    const select = [...new Set([body.latitudeProperty, ...(timed ? [timeProperty] : [])])];
    let cursor = null, pages = 0;
    do {
      const page = await geo({...body, bounds: WORLD, cursor, limit: 1000, select}, signal);
      if (signal?.aborted) return null;
      for (const f of page.features ?? []) {
        if (timed && !(Date.parse(plain(f.properties?.[timeProperty])) <= until)) continue;
        if (Number.isFinite(f.longitude) && Number.isFinite(f.latitude)) points.push([f.longitude, f.latitude]);
      }
      cursor = page.nextCursor ?? null;
    } while (cursor && ++pages < maxPages);
  }
  return points;
}
