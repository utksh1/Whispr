import { createServer } from 'node:http';

export function healthServer(isReady, handle = async () => false) {
  let draining = false;
  let probe;
  const server = createServer(async (req, res) => {
    const send = (code, status, extra = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ status }));
    };
    if (req.url !== '/livez' && req.url !== '/readyz') {
      if (draining) return send(503, 'not_ready');
      if (await handle(req, res)) return;
      return send(404, 'not_found');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(405, 'method_not_allowed', { allow: 'GET, HEAD' });
    }
    if (req.url === '/livez') return send(200, 'alive');
    if (draining) return send(503, 'not_ready');
    probe ??= Promise.resolve().then(isReady).then(() => true, () => false).finally(() => { probe = undefined; });
    const ready = await probe;
    return ready && !draining ? send(200, 'ready') : send(503, 'not_ready');
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 5_000;
  return { server, drain() { draining = true; } };
}
