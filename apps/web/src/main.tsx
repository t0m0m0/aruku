import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app';
import { appConfig } from './config';
import { calendarPart } from './features/picker/calendar-part';
import { desktopMediaQuery } from './layout/breakpoints';
import { googleMapPart } from './map/google-map-part';
import { preloadParts } from './preload-parts';

import 'virtual:aruku-fonts.css';
import '@fontsource-variable/noto-sans-jp';

import './theme/base.css';

const container = document.getElementById('root');
if (container === null) throw new Error('#root が index.html に見つからない');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

preloadParts([
  ...(appConfig.mapsApiKey !== '' ? [googleMapPart] : []),
  ...(window.matchMedia(desktopMediaQuery).matches ? [calendarPart] : []),
]);
