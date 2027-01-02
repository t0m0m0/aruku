import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';

import { odptCenterKeySecret, odptChallengeKeySecret, timetablePackBucket } from '../params';
import { refreshTimetablePacks } from '../timetable-pack/refresh';

export async function refreshPacksFromOdpt(): Promise<void> {
  const bucket = getStorage().bucket(timetablePackBucket.value());
  const results = await refreshTimetablePacks({
    fetch: (url) => fetch(url),
    keys: {
      ODPT_CENTER_KEY: odptCenterKeySecret.value(),
      ODPT_CHALLENGE_KEY: odptChallengeKeySecret.value(),
    },
    now: () => new Date(),
    upload: (path, gzipped) =>
      bucket.file(path).save(Buffer.from(gzipped), {
        contentType: 'application/gzip',
        resumable: false,
      }),
    log: (event) => {
      if (event.status === 'failure' || event.status === 'skipped') {
        logger.write({ severity: 'WARNING', message: String(event.event), ...event });
      } else {
        logger.info(String(event.event), event);
      }
    },
  });
  const skipped = results.filter((r) => r.status === 'skipped').map((r) => r.group);
  if (skipped.length > 0) {
    throw new Error(`時刻表パックを更新できなかったグループ: ${skipped.join(', ')}`);
  }
}
