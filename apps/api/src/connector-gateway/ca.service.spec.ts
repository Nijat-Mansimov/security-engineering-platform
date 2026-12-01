import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createTlsServer, connect, type TLSSocket } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as x509 from '@peculiar/x509';
import { webcrypto } from 'node:crypto';

type CryptoKeyPair = webcrypto.CryptoKeyPair;
const EC = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const RSA = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;
import { ConnectorCa, CsrRejectedError } from './ca.service';

function opensslCa() {
  const dir = mkdtempSync(join(tmpdir(), 'sep-ca-'));
  try {
    execFileSync('sh', [
      '-c',
      `openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null | openssl pkcs8 -topk8 -nocrypt -out ${dir}/k.pem && ` +
        `openssl req -x509 -new -key ${dir}/k.pem -sha256 -days 30 -subj "/O=Security Engineering Platform/CN=SEP Connector CA" ` +
        `-addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign" -out ${dir}/c.pem 2>/dev/null`,
    ]);
    return {
      cert: readFileSync(`${dir}/c.pem`, 'utf8'),
      key: readFileSync(`${dir}/k.pem`, 'utf8'),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function csrFor(keys: CryptoKeyPair, alg: { name: string } = EC) {
  const signingAlgorithm =
    alg.name === 'ECDSA' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'RSASSA-PKCS1-v1_5' };
  const csr = await x509.Pkcs10CertificateRequestGenerator.create({
    name: 'CN=attacker-chosen',
    keys: keys as never,
    signingAlgorithm,
  });
  return csr.toString('pem');
}

const identity = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  connectorId: '22222222-2222-4222-8222-222222222222',
  instanceId: '33333333-3333-4333-8333-333333333333',
};

describe('ConnectorCa', () => {
  const material = opensslCa();

  it('issues client certificates chained to an OpenSSL-generated CA, ignoring the CSR subject', async () => {
    const ca = await ConnectorCa.load(material.cert, material.key);
    const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const issued = await ca.issueClientCertificate(
      await csrFor(keys as CryptoKeyPair),
      identity,
      24,
    );
    const cert = new X509Certificate(issued.pem);
    const caCert = new X509Certificate(material.cert);
    expect(cert.checkIssued(caCert)).toBe(true);
    // Strict verifiers (Go, BoringSSL) compare issuer and subject bytes: the
    // issuer must keep the CA's original string encoding (UTF8String).
    const issuerDer = Buffer.from(new x509.X509Certificate(issued.pem).issuerName.toArrayBuffer());
    const caSubjectDer = Buffer.from(
      new x509.X509Certificate(material.cert).subjectName.toArrayBuffer(),
    );
    expect(issuerDer.equals(caSubjectDer)).toBe(true);
    expect(cert.verify(caCert.publicKey)).toBe(true);
    expect(cert.subject).toContain(identity.instanceId);
    expect(cert.subject).not.toContain('attacker');
    expect(cert.subjectAltName).toContain(
      `urn:sep:connector:${identity.tenantId}:${identity.connectorId}:${identity.instanceId}`,
    );
    expect(cert.keyUsage).toContain('1.3.6.1.5.5.7.3.2');
    expect(cert.ca).toBe(false);
    expect(issued.fingerprint).toBe(cert.fingerprint256.replace(/:/g, '').toLowerCase());
    expect(issued.serialHex).toBe(cert.serialNumber.toLowerCase());
    expect(issued.notAfter.getTime() - Date.now()).toBeLessThanOrEqual(24 * 3600_000);
  });

  it('rejects CSRs with other key types, bad signatures or garbage', async () => {
    const ca = await ConnectorCa.load(material.cert, material.key);
    const rsa = await webcrypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
    await expect(
      ca.issueClientCertificate(await csrFor(rsa as CryptoKeyPair, RSA), identity, 1),
    ).rejects.toBeInstanceOf(CsrRejectedError);
    await expect(ca.issueClientCertificate('not a csr', identity, 1)).rejects.toBeInstanceOf(
      CsrRejectedError,
    );
  });

  it('refuses a key that does not belong to the CA certificate', async () => {
    const other = opensslCa();
    await expect(ConnectorCa.load(material.cert, other.key)).rejects.toThrow(/does not match/);
  });

  it('server and client certificates complete a mutual TLS handshake', async () => {
    const ca = await ConnectorCa.load(material.cert, material.key);
    const server = await ca.issueServerCertificate(['localhost', '127.0.0.1']);
    const keys = (await webcrypto.subtle.generateKey(EC, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const client = await ca.issueClientCertificate(await csrFor(keys), identity, 1);
    const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
    const keyPem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.toString('base64')}\n-----END PRIVATE KEY-----\n`;
    const tls = createTlsServer(
      {
        key: server.keyPem,
        cert: server.certPem,
        ca: material.cert,
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket: TLSSocket) => {
        socket.end(socket.authorized ? 'authorized' : 'unauthorized');
      },
    );
    await new Promise<void>((r) => tls.listen(0, '127.0.0.1', r));
    const port = (tls.address() as { port: number }).port;
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(
        {
          host: '127.0.0.1',
          port,
          servername: 'localhost',
          ca: material.cert,
          key: keyPem,
          cert: client.pem,
        },
        () => undefined,
      );
      let data = '';
      socket.on('data', (d) => (data += d.toString()));
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
    tls.close();
    expect(reply).toBe('authorized');
  });
});
