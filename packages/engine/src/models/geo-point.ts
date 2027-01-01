export class GeoPoint {
  constructor(
    readonly lat: number,
    readonly lng: number,
  ) {}

  isAt(other: GeoPoint): boolean {
    return this.lat === other.lat && this.lng === other.lng;
  }
}
