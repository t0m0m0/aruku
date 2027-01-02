import { defineSecret, defineString } from 'firebase-functions/params';

export const mapsKeySecret = defineSecret('GOOGLE_MAPS_API_KEY');
export const rateLimitHmacKeySecret = defineSecret('RATE_LIMIT_HMAC_KEY');

export function getMapsApiKey(): string {
  if (process.env.FUNCTIONS_EMULATOR === 'true') {
    return process.env.GOOGLE_MAPS_API_KEY ?? '';
  }
  return mapsKeySecret.value();
}

export const odptCenterKeySecret = defineSecret('ODPT_CENTER_KEY');
export const odptChallengeKeySecret = defineSecret('ODPT_CHALLENGE_KEY');
export const timetablePackBucket = defineString('TIMETABLE_PACK_BUCKET', {
  description: '時刻表パックを置く非公開の Cloud Storage バケット名',
});
