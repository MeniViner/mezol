// Approximate city centers for the published pilot markets, not municipal
// boundaries or branch locations. Distances are computed on the device.
const markets = {
  ashkelon: { label: 'אשקלון', lat: 31.67, lng: 34.57, reachKm: 9 },
  'ness-ziona': { label: 'נס ציונה', lat: 31.9293, lng: 34.7987, reachKm: 5 },
  'tel-aviv': { label: 'תל אביב–יפו', lat: 32.08, lng: 34.78, reachKm: 9 },
} as const;

export type ShoppingRegion = {
  id: string;
  label?: string;
  name?: string;
  display_name?: string;
  resolved_stores?: number;
};

function market(id: string) {
  return Object.hasOwn(markets, id) ? markets[id as keyof typeof markets] : undefined;
}

export function regionLabel(row: ShoppingRegion) {
  return row.label ?? row.name ?? row.display_name ?? market(row.id)?.label ??
    (row.id === 'demo-region' ? 'אזור לדוגמה' : row.id);
}

export function nearbyRegion(regions: ShoppingRegion[], coords: Pick<GeolocationCoordinates, 'latitude' | 'longitude' | 'accuracy'>) {
  if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude) ||
      !Number.isFinite(coords.accuracy) || coords.accuracy < 0 || coords.accuracy > 3000) return undefined;
  // At these short distances, a local equirectangular projection is sufficient.
  return regions.flatMap(region => {
    const center = market(region.id);
    if (!center || !region.resolved_stores) return [];
    const dx = (coords.longitude - center.lng) * Math.cos(center.lat * Math.PI / 180);
    const dy = coords.latitude - center.lat;
    const km = Math.hypot(dx, dy) * 111.2;
    return km + coords.accuracy / 1000 <= center.reachKm ? [{ region, km }] : [];
  }).sort((a, b) => a.km - b.km)[0]?.region;
}
