import { verifyAppCheck } from '../app-check';
import { CLIENT_LOG_MAX_BYTES, parseClientLog } from '../client-log';
import { handleCors } from '../cors';
import { logClientLog } from '../metrics';
import { checkRateLimit, RATE_LIMIT } from '../rate-limiter';
import { clientIp } from '../request';
import { withRequestLatency } from '../request-latency';

export const handleClientLog = withRequestLatency('clientLog', async (req, res) => {
  if (handleCors(req, res, 'POST')) return;

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  if (!(await verifyAppCheck(req, res, { endpoint: 'clientLog' }))) return;

  if (!(await checkRateLimit(clientIp(req), RATE_LIMIT, 'clientLog'))) {
    res.status(429).json({ error: 'Too many requests' });
    return;
  }

  if (req.rawBody.byteLength > CLIENT_LOG_MAX_BYTES) {
    res.status(413).json({ error: 'Payload too large' });
    return;
  }

  const entry = parseClientLog(req.body);
  if ('error' in entry) {
    res.status(400).json({ error: entry.error });
    return;
  }

  logClientLog(entry);
  res.status(204).send('');
});
