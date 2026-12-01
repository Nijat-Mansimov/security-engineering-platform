import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  isBlockedAddress,
  OutboundBlockedError,
  OutboundRequestError,
  SafeHttpClient,
} from './index';

describe('isBlockedAddress', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:8.8.8.8',
    '64:ff9b::7f00:1',
    'not-an-ip',
  ])('blocks %s', (address) => expect(isBlockedAddress(address)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111'])('allows %s', (address) =>
    expect(isBlockedAddress(address)).toBe(false),
  );
});

describe('SafeHttpClient', () => {
  let server: Server;
  let port: number;
  let lastPath = '';

  beforeAll(async () => {
    server = createServer((req, res) => {
      lastPath = req.url ?? '';
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
      } else if (req.url === '/big') {
        res.writeHead(200).end('x'.repeat(5000));
      } else if (req.url === '/slow') {
        setTimeout(() => res.writeHead(200).end('late'), 500);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const resolver = (map: Record<string, string>) => async (host: string) => {
    const address = map[host];
    if (!address) throw new Error('NXDOMAIN');
    return [{ address, family: address.includes(':') ? 6 : 4 }];
  };

  it('rejects non-HTTPS URLs unless HTTP is explicitly allowed', async () => {
    const client = new SafeHttpClient({}, resolver({ 'siem.example': '8.8.8.8' }));
    await expect(client.resolve('http://siem.example/')).rejects.toMatchObject({
      code: 'outbound.scheme_not_allowed',
    });
    await expect(client.resolve('file:///etc/passwd')).rejects.toMatchObject({
      code: 'outbound.scheme_not_allowed',
    });
    await expect(client.resolve('https://user:pw@siem.example/')).rejects.toMatchObject({
      code: 'outbound.url_invalid',
    });
  });

  it('blocks private, loopback and metadata destinations (literal and via DNS)', async () => {
    const client = new SafeHttpClient(
      { allowHttp: true },
      resolver({ 'evil.example': '169.254.169.254', 'rebind.example': '10.0.0.5' }),
    );
    for (const url of [
      `http://127.0.0.1:${port}/`,
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data',
      'http://evil.example/',
      'http://rebind.example/',
      'http://[::ffff:127.0.0.1]/',
      'http://2130706433/',
    ]) {
      await expect(client.request({ method: 'GET', url })).rejects.toBeInstanceOf(
        OutboundBlockedError,
      );
    }
    expect(lastPath).toBe('');
  });

  it('fails closed when DNS fails', async () => {
    const client = new SafeHttpClient({}, resolver({}));
    await expect(client.resolve('https://unknown.example/')).rejects.toMatchObject({
      code: 'outbound.dns_failed',
    });
  });

  it('reaches allow-listed private hosts and pins the checked address', async () => {
    const client = new SafeHttpClient(
      { allowHttp: true, allowedPrivateHosts: ['fake-siem'] },
      resolver({ 'fake-siem': '127.0.0.1' }),
    );
    const response = await client.request({ method: 'GET', url: `http://fake-siem:${port}/ok` });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(lastPath).toBe('/ok');
  });

  it('does not follow redirects', async () => {
    const client = new SafeHttpClient(
      { allowHttp: true, allowedPrivateHosts: ['fake-siem'] },
      resolver({ 'fake-siem': '127.0.0.1' }),
    );
    const response = await client.request({
      method: 'GET',
      url: `http://fake-siem:${port}/redirect`,
    });
    expect(response.status).toBe(302);
    expect(lastPath).toBe('/redirect');
  });

  it('caps response size and enforces timeouts', async () => {
    const client = new SafeHttpClient(
      {
        allowHttp: true,
        allowedPrivateHosts: ['fake-siem'],
        maxResponseBytes: 1000,
        timeoutMs: 200,
      },
      resolver({ 'fake-siem': '127.0.0.1' }),
    );
    await expect(
      client.request({ method: 'GET', url: `http://fake-siem:${port}/big` }),
    ).rejects.toMatchObject({ code: 'outbound.response_too_large' });
    await expect(
      client.request({ method: 'GET', url: `http://fake-siem:${port}/slow` }),
    ).rejects.toBeInstanceOf(OutboundRequestError);
  });

  it('rejects header injection and hop-by-hop headers', async () => {
    const client = new SafeHttpClient(
      { allowHttp: true, allowedPrivateHosts: ['fake-siem'] },
      resolver({ 'fake-siem': '127.0.0.1' }),
    );
    await expect(
      client.request({
        method: 'GET',
        url: `http://fake-siem:${port}/`,
        headers: { 'X-A': 'a\r\nB: c' },
      }),
    ).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(
      client.request({
        method: 'GET',
        url: `http://fake-siem:${port}/`,
        headers: { Host: 'other' },
      }),
    ).rejects.toBeInstanceOf(OutboundBlockedError);
  });
});
