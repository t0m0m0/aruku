import { useId } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { privacyPolicyUrl } from '../../config';
import { ja } from '../../i18n/ja';
import { Button } from '../../shared/ui/button';
import type { AppStore } from '../../state/store';

interface LocationConsentProps {
  store: StoreApi<AppStore>;
  onChooseOrigin: () => void;
}

export function LocationConsent({ store, onChooseOrigin }: LocationConsentProps) {
  const locationKind = useStore(store, (s) => s.locationState.kind);
  const origin = useStore(store, (s) => s.origin);
  const refreshLocation = useStore(store, (s) => s.refreshLocation);
  const titleId = useId();

  if (origin !== null) return null;

  if (locationKind === 'denied') {
    return (
      <p
        className="rounded-[14px] bg-burnt-soft px-3.5 py-3 text-[13px] leading-relaxed font-semibold text-ink"
        role="status"
      >
        {ja.locationDeniedNotice}
      </p>
    );
  }

  if (locationKind !== 'unasked') return null;

  return (
    <section
      className="rounded-[22px] border border-border bg-card px-4 py-4 shadow-card-subtle"
      aria-labelledby={titleId}
    >
      <h2 id={titleId} className="text-[15px] font-extrabold text-ink">
        {ja.locationConsentTitle}
      </h2>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[13px] leading-relaxed text-ink-2">
        {ja.locationConsentDetails.map(({ term, detail }) => (
          <div key={term} className="contents">
            <dt className="font-bold">{term}</dt>
            <dd>{detail}</dd>
          </div>
        ))}
      </dl>
      <a
        className="inline-flex min-h-tap-min items-center text-[12px] font-semibold text-ink-2 underline underline-offset-2"
        href={privacyPolicyUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        {ja.legalPrivacyPolicy}
      </a>
      <div className="flex flex-col gap-2 desktop:flex-row">
        <Button className="desktop:flex-1" onClick={() => void refreshLocation()}>
          {ja.searchUseCurrentLocation}
        </Button>
        <Button className="desktop:flex-1" variant="outline" onClick={onChooseOrigin}>
          {ja.locationConsentChooseOrigin}
        </Button>
      </div>
    </section>
  );
}
