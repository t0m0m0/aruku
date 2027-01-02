import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ExactWalkAb, type ExactWalkAbMeasurements } from '@aruku/engine/bench/exact-walk-ab';
import { GeoPoint } from '@aruku/engine/models/geo-point';
import type { RouteSearchMetrics } from '@aruku/engine/services/route-diagnostics';
import { TransitApiClient } from '@aruku/engine/services/transit-api-client';
import { parseGuidancePlan } from '@aruku/engine/services/transit-plan-parser';

import { appConfig } from '../config';
import { initializeFirebaseAppCheck } from '../firebase/app-check';
import { createRouteService, createTransitClient } from '../search/route-service';
import { benchBudgetRatios, benchSlots, standardTotalMin } from './bench-cases';
import { ridesToVerify, runVerify } from './ab-verify';
import { runBench } from './bench-runner';
import type { BenchRecord } from './bench-record';
import { BenchScreen, type BenchHooks, type VerifyHooks } from './bench-screen';
import { benchPairs } from './od-pairs';
import { transitBoardApi } from './transit-board';

import '../theme/base.css';

if (!import.meta.env.DEV) throw new Error('ベンチ画面は開発時だけ使う');

const appCheck = initializeFirebaseAppCheck();

let lastMetrics: RouteSearchMetrics | null = null;
let lastAb: ExactWalkAbMeasurements | null = null;
const routeService = createRouteService({
  transitBaseUrl: appConfig.transitApiBaseUrl,
  proxyBaseUrl: appConfig.proxyBaseUrl,
  appCheck,
  createVariant: () =>
    new ExactWalkAb((measured) => {
      lastAb = measured;
    }),
  onMetrics: (m) => {
    lastMetrics = m;
  },
});

const transit = new TransitApiClient({
  transitClient: createTransitClient(),
  transitBaseUrl: appConfig.transitApiBaseUrl,
});

const pauseBetweenSearchesMs = 3000;

const total = benchPairs.length * benchSlots.length * benchBudgetRatios.length;

const run = (date: Date, hooks: BenchHooks): Promise<void> =>
  runBench(
    {
      pairs: benchPairs,
      slots: benchSlots,
      ratios: benchBudgetRatios,
      date,
      now: () => new Date(),
    },
    {
      ...hooks,
      calibrate: async (pair, departureAt) =>
        standardTotalMin(
          parseGuidancePlan(
            await transit.fetchGuidanceAt(
              new GeoPoint(pair.origin.lat, pair.origin.lng),
              new GeoPoint(pair.destination.lat, pair.destination.lng),
              departureAt,
              { purpose: 'initial' },
            ),
          ),
          departureAt,
        ),
      pause: () => new Promise((resolve) => setTimeout(resolve, pauseBetweenSearchesMs)),
      search: async (args) => {
        lastMetrics = null;
        lastAb = null;
        const plan = await routeService.plan(args);
        return { plan, metrics: lastMetrics, measured: lastAb };
      },
    },
  );

const verifyLimit = 10;

const board = transitBoardApi(createTransitClient(), appConfig.transitApiBaseUrl);

const verify = (records: BenchRecord[], hooks: VerifyHooks): Promise<void> =>
  runVerify(ridesToVerify(records, verifyLimit), { ...hooks, ...board });

const container = document.getElementById('root');
if (container === null) throw new Error('#root が bench.html に見つからない');

createRoot(container).render(
  <StrictMode>
    <BenchScreen now={() => new Date()} total={total} run={run} verify={verify} />
  </StrictMode>,
);
