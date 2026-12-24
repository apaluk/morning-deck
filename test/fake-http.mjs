// A fake web service on 127.0.0.1 and a fetch that sends every https request to it, for the tests of the sync.
import http from 'node:http';
import { after } from 'node:test';

/**
 * handle(request) → { status?, body?, headers? } or a body. request: { method, url (the real https address), headers, body }.
 * Returns { fetchImpl, requests }.
 */
export async function fakeService(handle) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const request = { method: req.method, url: req.headers['x-real-url'], headers: req.headers, body: /^application\/json/.test(req.headers['content-type'] ?? '') ? JSON.parse(text) : text };
    requests.push(request);
    const out = await handle(request);
    const full = out && typeof out === 'object' && ('status' in out || 'body' in out);
    const { status = 200, body = {}, headers = {} } = full ? out : { body: out };
    res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  after(() => { server.close(); server.closeAllConnections?.(); });
  const fetchImpl = (url, init) => {
    const real = new URL(url);
    return fetch(`http://127.0.0.1:${server.address().port}${real.pathname}${real.search}`, { ...init, headers: { ...init?.headers, 'x-real-url': real.href } });
  };
  return { fetchImpl, requests };
}
