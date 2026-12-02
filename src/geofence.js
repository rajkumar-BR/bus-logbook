// Knowing from the bus positions when it arrived at and left a stop. Pure functions: no database, no clock.
//
// A bus has arrived at a stop when at least two fixes in a row are inside the stop's radius, they are at least a few seconds apart,
// and the bus was slow (a bus driving past a stop at speed does not count). Stops are in route order: once the bus has arrived at
// a stop, the stops before it are not looked at again, but later stops may be skipped (no students that day).
// It has left when two fixes in a row are clearly outside the radius (a margin stops GPS jitter at the edge from flipping it).

export const GEOFENCE = {
  minInsideFixes: 2, // fixes in a row inside the radius
  minInsideSeconds: 10, // and at least this far apart in time
  maxSlowKmh: 12, // the bus must have been this slow at some point inside (when the phone reports a speed)
  maxAccuracyM: 60, // a fix less accurate than this is ignored
  leaveMarginM: 20, // outside the radius by this much counts as left
  leaveFixes: 2, // fixes in a row outside
};

const rad = (d) => (d * Math.PI) / 180;

// Metres between two points on the earth.
export function distanceM(a, b) {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const hasPlace = (s) => Number.isFinite(Number(s.latitude)) && Number.isFinite(Number(s.longitude)) && s.latitude !== '' && s.longitude !== '';

// stops:     [{ stop_id, stop_order, latitude, longitude, radius_m }]
// positions: [{ at (ms), latitude, longitude, accuracy_m, speed_kmh }] oldest first
// events:    [{ stop_id, stop_order, arrived_at (ms or null), left_at (ms or null) }] what is already known
// Returns what newly happened: [{ kind: 'arrived' | 'left', stop_id, at (ms), latitude, longitude, accuracy_m }]
export function detect({ stops, positions, events = [], config = {} }) {
  const cfg = { ...GEOFENCE, ...config };
  const placed = stops.filter(hasPlace).map((s) => ({ ...s, latitude: Number(s.latitude), longitude: Number(s.longitude), radius_m: Number(s.radius_m) || 100, stop_order: Number(s.stop_order) || 0 }));
  const byId = new Map(placed.map((s) => [s.stop_id, s]));
  const known = new Map(events.map((e) => [e.stop_id, { arrived_at: e.arrived_at ?? null, left_at: e.left_at ?? null }]));
  const out = [];

  let lastOrder = 0; // the furthest stop the bus has arrived at
  let open = null; // { stop, arrived_at } the stop it is at now (arrived, not yet left)
  for (const [id, e] of known) {
    const stop = byId.get(id) || { stop_id: id, stop_order: Number((events.find((x) => x.stop_id === id) || {}).stop_order) || 0 };
    if (e.arrived_at == null) continue;
    lastOrder = Math.max(lastOrder, stop.stop_order);
    if (e.left_at == null && (!open || stop.stop_order >= open.stop.stop_order)) open = { stop, arrived_at: e.arrived_at };
  }

  let outside = []; // fixes in a row outside the open stop
  let candidate = null; // { stop, fixes: [] } inside a stop's radius, not yet confirmed
  for (const fix of positions) {
    if (Number.isFinite(Number(fix.accuracy_m)) && fix.accuracy_m !== '' && Number(fix.accuracy_m) > cfg.maxAccuracyM) continue;

    if (open && open.stop.latitude !== undefined && fix.at >= open.arrived_at) {
      const far = distanceM(fix, open.stop) > open.stop.radius_m + cfg.leaveMarginM;
      outside = far ? [...outside, fix] : [];
      if (outside.length >= cfg.leaveFixes) {
        out.push({ kind: 'left', stop_id: open.stop.stop_id, at: outside[0].at, latitude: outside[0].latitude, longitude: outside[0].longitude, accuracy_m: outside[0].accuracy_m });
        known.set(open.stop.stop_id, { ...known.get(open.stop.stop_id), left_at: outside[0].at });
        open = null;
        outside = [];
      }
    }

    // the nearest stop still to come that the fix is inside
    let here = null;
    for (const s of placed) {
      if (s.stop_order <= lastOrder || known.get(s.stop_id)?.arrived_at != null) continue;
      const d = distanceM(fix, s);
      if (d <= s.radius_m && (!here || d < here.d)) here = { s, d };
    }
    if (!here) { candidate = null; continue; }
    if (!candidate || candidate.stop.stop_id !== here.s.stop_id) candidate = { stop: here.s, fixes: [] };
    candidate.fixes.push(fix);
    const first = candidate.fixes[0];
    const slow = candidate.fixes.some((f) => f.speed_kmh === '' || f.speed_kmh == null || !Number.isFinite(Number(f.speed_kmh)) || Number(f.speed_kmh) <= cfg.maxSlowKmh);
    if (candidate.fixes.length >= cfg.minInsideFixes && (fix.at - first.at) / 1000 >= cfg.minInsideSeconds && slow) {
      if (open) { // it moved on to the next stop without the old one being closed: that one ended where this one began
        out.push({ kind: 'left', stop_id: open.stop.stop_id, at: first.at, latitude: first.latitude, longitude: first.longitude, accuracy_m: first.accuracy_m });
        known.set(open.stop.stop_id, { ...known.get(open.stop.stop_id), left_at: first.at });
      }
      out.push({ kind: 'arrived', stop_id: candidate.stop.stop_id, at: first.at, latitude: first.latitude, longitude: first.longitude, accuracy_m: first.accuracy_m });
      known.set(candidate.stop.stop_id, { arrived_at: first.at, left_at: null });
      lastOrder = candidate.stop.stop_order;
      open = { stop: candidate.stop, arrived_at: first.at };
      outside = [];
      candidate = null;
    }
  }
  return out;
}
