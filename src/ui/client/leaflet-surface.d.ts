/** Narrow Leaflet surface used by the logistics map bundle. */

/** @unread-fields provider-input: Deno @ts-types binds DivIcon in logistics-map.ts. */
export interface DivIcon {
  readonly options: unknown;
}

/** @unread-fields provider-input: Deno @ts-types binds TileLayer in logistics-map.ts. */
interface TileLayer {
  addTo(map: LeafletMap): this;
}

/** @unread-fields provider-input: Deno @ts-types binds Marker in logistics-map.ts. */
interface Marker {
  addTo(map: LeafletMap): this;
  setLatLng(latlng: [number, number]): this;
}

/** @unread-fields provider-input: Deno @ts-types binds LeafletMap in logistics-map.ts. */
interface LeafletMap {
  getZoom(): number;
  invalidateSize(): this;
  setView(center: [number, number], zoom?: number): this;
}

export function divIcon(options: {
  className?: string;
  html?: string;
  iconAnchor?: [number, number];
  iconSize?: [number, number];
}): DivIcon;

export function map(element: HTMLElement): LeafletMap;

export function marker(
  latlng: [number, number],
  options?: { icon?: DivIcon },
): Marker;

export function tileLayer(
  urlTemplate: string,
  options?: { attribution?: string; maxZoom?: number },
): TileLayer;
