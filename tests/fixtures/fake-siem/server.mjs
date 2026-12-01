// Contract stub of the Splunk REST API subset, the Cortex XSIAM correlation
// API subset and a webhook sink — for integration tests only (never a
// production component). It implements exactly the calls the adapters make,
// so it verifies our side of the contract, not the vendors' behaviour.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const SPLUNK_TOKEN = process.env.FAKE_SPLUNK_TOKEN ?? 'fake-splunk-token';
const XSIAM_KEY_ID = process.env.FAKE_XSIAM_KEY_ID ?? '7';
const XSIAM_KEY = process.env.FAKE_XSIAM_KEY ?? 'fake-xsiam-key';

let state;
const reset = () => {
  state = { savedSearches: {}, correlations: {}, nextRuleId: 100, webhooks: [], requests: 0 };
};
reset();

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function splunkAuthorized(req) {
  return req.headers.authorization === `Bearer ${SPLUNK_TOKEN}`;
}

function xsiamAuthorized(req) {
  if (req.headers['x-xdr-auth-id'] !== XSIAM_KEY_ID) return false;
  const nonce = req.headers['x-xdr-nonce'];
  const ts = req.headers['x-xdr-timestamp'];
  if (nonce && ts) {
    if (Math.abs(Date.now() - Number(ts)) > 5 * 60_000) return false;
    const expected = createHash('sha256').update(`${XSIAM_KEY}${nonce}${ts}`).digest('hex');
    return req.headers.authorization === expected;
  }
  return req.headers.authorization === XSIAM_KEY;
}

async function splunk(req, res, url) {
  if (!splunkAuthorized(req))
    return json(res, 401, { messages: [{ type: 'ERROR', text: 'Unauthorized' }] });
  if (url.pathname === '/services/server/info')
    return json(res, 200, { entry: [{ name: 'server-info', content: { version: 'stub' } }] });
  if (url.pathname === '/services/search/parser') {
    const q = url.searchParams.get('q') ?? '';
    if (q.includes('BROKEN'))
      return json(res, 400, { messages: [{ type: 'FATAL', text: 'Unknown search command' }] });
    return json(res, 200, { commands: [] });
  }
  const m = /^\/servicesNS\/([^/]+)\/([^/]+)\/saved\/searches(?:\/(.+))?$/.exec(url.pathname);
  if (!m) return json(res, 404, {});
  const name = m[3] ? decodeURIComponent(m[3]) : null;
  const form = new URLSearchParams(await readBody(req));
  if (req.method === 'GET' && name) {
    const s = state.savedSearches[name];
    return s ? json(res, 200, { entry: [{ name, content: s }] }) : json(res, 404, {});
  }
  if (req.method === 'GET') {
    return json(res, 200, {
      entry: Object.entries(state.savedSearches).map(([n, content]) => ({ name: n, content })),
    });
  }
  if (req.method === 'POST' && !name) {
    const n = form.get('name');
    if (!n || state.savedSearches[n]) return json(res, 409, {});
    state.savedSearches[n] = Object.fromEntries(form);
    state.savedSearches[n].owner = m[1];
    state.savedSearches[n].app = m[2];
    return json(res, 201, { entry: [{ name: n }] });
  }
  if (req.method === 'POST' && name) {
    if (!state.savedSearches[name]) return json(res, 404, {});
    if (form.has('name')) return json(res, 400, {});
    Object.assign(state.savedSearches[name], Object.fromEntries(form));
    return json(res, 200, { entry: [{ name }] });
  }
  if (req.method === 'DELETE' && name) {
    if (!state.savedSearches[name]) return json(res, 404, {});
    delete state.savedSearches[name];
    return json(res, 200, {});
  }
  return json(res, 405, {});
}

async function xsiam(req, res, url) {
  if (!xsiamAuthorized(req)) return json(res, 401, { reply: { err_msg: 'unauthorized' } });
  const body = JSON.parse((await readBody(req)) || '{}');
  const action = url.pathname.split('/').pop();
  if (action === 'get') {
    const filters = body.request_data?.filters ?? [];
    let objects = Object.values(state.correlations);
    for (const f of filters)
      if (f.field === 'name') objects = objects.filter((o) => o.name === f.value);
    return json(res, 200, { reply: { objects, objects_count: objects.length } });
  }
  if (action === 'insert') {
    const added = [];
    const updated = [];
    for (const obj of body.request_data ?? []) {
      if (typeof obj.xql_query !== 'string' || obj.xql_query.includes('BROKEN')) {
        return json(res, 200, {
          reply: { added_objects: [], updated_objects: [], errors: [{ msg: 'invalid xql' }] },
        });
      }
      if (obj.rule_id !== undefined) {
        const existing = Object.values(state.correlations).find((o) => o.rule_id === obj.rule_id);
        if (!existing) return json(res, 400, { reply: { err_msg: 'unknown rule_id' } });
        Object.assign(existing, obj);
        updated.push({ id: obj.rule_id });
      } else {
        const id = state.nextRuleId++;
        state.correlations[id] = { ...obj, rule_id: id };
        added.push({ id });
      }
    }
    return json(res, 200, {
      reply: { added_objects: added, updated_objects: updated, errors: [] },
    });
  }
  if (action === 'delete') {
    const ids = body.request_data?.filters?.[0]?.value ?? [];
    for (const id of ids) delete state.correlations[id];
    return json(res, 200, { reply: { objects_count: ids.length } });
  }
  return json(res, 404, {});
}

createServer(async (req, res) => {
  state.requests += 1;
  const url = new URL(req.url ?? '/', 'http://fake-siem');
  try {
    if (url.pathname === '/health') return json(res, 200, { ok: true });
    if (url.pathname === '/_test/state') return json(res, 200, state);
    if (url.pathname === '/_test/reset' && req.method === 'POST') {
      reset();
      return json(res, 200, {});
    }
    if (url.pathname.startsWith('/webhooks/')) {
      const body = await readBody(req);
      state.webhooks.push({
        path: url.pathname,
        headers: req.headers,
        body,
        receivedAt: Date.now(),
      });
      return json(res, url.pathname.endsWith('/fail') ? 500 : 200, {});
    }
    if (url.pathname.startsWith('/public_api/')) return await xsiam(req, res, url);
    return await splunk(req, res, url);
  } catch {
    return json(res, 500, {});
  }
}).listen(8088, '0.0.0.0');
