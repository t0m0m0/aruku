import type { RoutePlan } from '@aruku/engine/models/route-plan';

import { appConfig } from '../config';
import { useDeferredPart } from '../shared/deferred-part';
import { googleMapPart } from './google-map-part';
import { StylizedMap } from './stylized-map';

interface ArukuMapProps {
  route?: RoutePlan | null;
  showRoute?: boolean;
  apiKey?: string;
}

export function ArukuMap({
  route = null,
  showRoute = true,
  apiKey = appConfig.mapsApiKey,
}: ArukuMapProps) {
  if (apiKey === '') return <StylizedMap showRoute={showRoute} />;
  return <GoogleMapWhenLoaded route={route} showRoute={showRoute} apiKey={apiKey} />;
}

function GoogleMapWhenLoaded(props: {
  route: RoutePlan | null;
  showRoute: boolean;
  apiKey: string;
}) {
  const part = useDeferredPart(googleMapPart);
  if (part.status !== 'ready') return <StylizedMap showRoute={props.showRoute} />;
  const GoogleMap = part.value;
  return <GoogleMap {...props} />;
}
