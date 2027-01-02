import { deferredPart } from '../../shared/deferred-part';

export const calendarPart = deferredPart(
  async () => (await import('../../shared/ui/calendar')).Calendar,
);
