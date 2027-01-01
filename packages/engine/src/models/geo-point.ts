export class GeoPoint {
  constructor(
    readonly lat: number,
    readonly lng: number,
  ) {}

  isAt(other: GeoPoint): boolean {
    return this.lat === other.lat && this.lng === other.lng;
  }
}

export function coordKey(p: { readonly lat: number; readonly lng: number }): string {
  return `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
}
