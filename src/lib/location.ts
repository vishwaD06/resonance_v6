export interface GeoPoint {
  lat: number;
  lng: number;
}

const CITY_COORDINATES: Record<string, GeoPoint> = {
  // India
  pune: { lat: 18.52, lng: 73.86 },
  mumbai: { lat: 19.08, lng: 72.88 },
  bombay: { lat: 19.08, lng: 72.88 },
  navi_mumbai: { lat: 19.03, lng: 73.03 },
  thane: { lat: 19.22, lng: 72.98 },
  bengaluru: { lat: 12.97, lng: 77.59 },
  bangalore: { lat: 12.97, lng: 77.59 },
  delhi: { lat: 28.61, lng: 77.21 },
  new_delhi: { lat: 28.61, lng: 77.21 },
  gurgaon: { lat: 28.46, lng: 77.03 },
  gurugram: { lat: 28.46, lng: 77.03 },
  noida: { lat: 28.54, lng: 77.39 },
  hyderabad: { lat: 17.39, lng: 78.49 },
  chennai: { lat: 13.08, lng: 80.27 },
  kolkata: { lat: 22.57, lng: 88.36 },
  ahmedabad: { lat: 23.02, lng: 72.57 },
  jaipur: { lat: 26.91, lng: 75.79 },
  surat: { lat: 21.17, lng: 72.83 },
  nagpur: { lat: 21.15, lng: 79.09 },
  nashik: { lat: 20.0, lng: 73.79 },
  indore: { lat: 22.72, lng: 75.86 },
  chandigarh: { lat: 30.73, lng: 76.78 },
  kochi: { lat: 9.93, lng: 76.27 },
  goa: { lat: 15.3, lng: 74.12 },
  panaji: { lat: 15.5, lng: 73.83 },
  lucknow: { lat: 26.85, lng: 80.95 },
  bhopal: { lat: 23.26, lng: 77.41 },
  coimbatore: { lat: 11.02, lng: 76.96 },
  vadodara: { lat: 22.31, lng: 73.18 },

  // North America
  san_francisco: { lat: 37.77, lng: -122.42 },
  sf: { lat: 37.77, lng: -122.42 },
  oakland: { lat: 37.8, lng: -122.27 },
  berkeley: { lat: 37.87, lng: -122.27 },
  san_jose: { lat: 37.34, lng: -121.89 },
  new_york: { lat: 40.71, lng: -74.01 },
  nyc: { lat: 40.71, lng: -74.01 },
  brooklyn: { lat: 40.68, lng: -73.94 },
  manhattan: { lat: 40.78, lng: -73.97 },
  jersey_city: { lat: 40.72, lng: -74.04 },
  hoboken: { lat: 40.74, lng: -74.03 },
  austin: { lat: 30.27, lng: -97.74 },
  seattle: { lat: 47.61, lng: -122.33 },
  chicago: { lat: 41.88, lng: -87.63 },
  los_angeles: { lat: 34.05, lng: -118.24 },
  la: { lat: 34.05, lng: -118.24 },
  santa_monica: { lat: 34.02, lng: -118.49 },
  boston: { lat: 42.36, lng: -71.06 },
  cambridge: { lat: 42.37, lng: -71.11 },
  miami: { lat: 25.76, lng: -80.19 },
  denver: { lat: 39.74, lng: -104.99 },
  portland: { lat: 45.52, lng: -122.68 },
  san_diego: { lat: 32.72, lng: -117.16 },
  washington: { lat: 38.91, lng: -77.04 },
  dc: { lat: 38.91, lng: -77.04 },
  atlanta: { lat: 33.75, lng: -84.39 },
  dallas: { lat: 32.78, lng: -96.8 },
  toronto: { lat: 43.65, lng: -79.38 },
  vancouver: { lat: 49.28, lng: -123.12 },
  montreal: { lat: 45.5, lng: -73.57 },

  // Europe / Middle East / Asia-Pacific
  london: { lat: 51.51, lng: -0.13 },
  paris: { lat: 48.86, lng: 2.35 },
  berlin: { lat: 52.52, lng: 13.4 },
  amsterdam: { lat: 52.37, lng: 4.9 },
  dublin: { lat: 53.35, lng: -6.26 },
  zurich: { lat: 47.37, lng: 8.54 },
  madrid: { lat: 40.42, lng: -3.7 },
  barcelona: { lat: 41.39, lng: 2.17 },
  lisbon: { lat: 38.72, lng: -9.14 },
  dubai: { lat: 25.2, lng: 55.27 },
  abu_dhabi: { lat: 24.45, lng: 54.38 },
  singapore: { lat: 1.35, lng: 103.82 },
  tokyo: { lat: 35.68, lng: 139.65 },
  seoul: { lat: 37.57, lng: 126.98 },
  sydney: { lat: -33.87, lng: 151.21 },
  melbourne: { lat: -37.81, lng: 144.96 },
};

export function normalizeCityName(city: string): string {
  return city
    .split(',')[0]
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

export function resolveCityCoordinates(city: string): GeoPoint | null {
  const key = normalizeCityName(city);
  if (!key) return null;
  if (CITY_COORDINATES[key]) return CITY_COORDINATES[key];

  for (const [knownKey, coords] of Object.entries(CITY_COORDINATES)) {
    if (key.includes(knownKey) || knownKey.includes(key)) {
      return coords;
    }
  }
  return null;
}

export function getProfileCoordinates(profile: {
  city: string;
  lat?: number;
  lng?: number;
}): GeoPoint | null {
  if (
    typeof profile.lat === 'number' &&
    Number.isFinite(profile.lat) &&
    typeof profile.lng === 'number' &&
    Number.isFinite(profile.lng)
  ) {
    return { lat: profile.lat, lng: profile.lng };
  }
  return resolveCityCoordinates(profile.city);
}

export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function areWithinMutualDistance(
  a: { city: string; lat?: number; lng?: number },
  aMaxDistanceKm: number,
  b: { city: string; lat?: number; lng?: number },
  bMaxDistanceKm: number,
): boolean {
  const coordsA = getProfileCoordinates(a);
  const coordsB = getProfileCoordinates(b);

  if (coordsA && coordsB) {
    const distance = haversineDistanceKm(coordsA, coordsB);
    return distance <= aMaxDistanceKm && distance <= bMaxDistanceKm;
  }

  // Fallback when city coordinates are unavailable: require matching city names.
  const normA = normalizeCityName(a.city);
  const normB = normalizeCityName(b.city);
  return Boolean(normA && normB && normA === normB);
}
