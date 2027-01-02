import { deferredPart } from '../shared/deferred-part';

export const googleMapPart = deferredPart(async () => (await import('./google-map')).GoogleMap);
