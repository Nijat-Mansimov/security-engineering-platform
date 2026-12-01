import { createHash, randomBytes, webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';

type CryptoKey = webcrypto.CryptoKey;

x509.cryptoProvider.set(webcrypto as unknown as Parameters<typeof x509.cryptoProvider.set>[0]);

const EC_IMPORT = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGNING = { name: 'ECDSA', hash: 'SHA-256' } as const;

export class CsrRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsrRejectedError';
  }
}

export interface IssuedCertificate {
  pem: string;
  serialHex: string;
  fingerprint: string;
  notBefore: Date;
  notAfter: Date;
}

export interface ConnectorIdentity {
  tenantId: string;
  connectorId: string;
  instanceId: string;
}

export function connectorSpiffeLikeUri(identity: ConnectorIdentity): string {
  return `urn:sep:connector:${identity.tenantId}:${identity.connectorId}:${identity.instanceId}`;
}

function pemBody(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '');
  const buf = Buffer.from(b64, 'base64');
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function serial(): string {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0]! & 0x7f) | 0x01; // positive, no leading zero byte
  return bytes.toString('hex');
}

export function sha256Hex(der: ArrayBuffer | Buffer): string {
  return createHash('sha256')
    .update(Buffer.from(der as ArrayBuffer))
    .digest('hex');
}

/**
 * The platform's connector CA (ADR-0016): issues the gateway's server
 * certificate and short-lived client certificates for enrolled agents from
 * agent-generated CSRs (the agent's private key never leaves its host).
 */
export class ConnectorCa {
  private constructor(
    private readonly caCert: x509.X509Certificate,
    private readonly caKey: CryptoKey,
    readonly caPem: string,
  ) {}

  static async load(certPem: string, keyPem: string): Promise<ConnectorCa> {
    const caCert = new x509.X509Certificate(certPem);
    const caKey = await webcrypto.subtle.importKey('pkcs8', pemBody(keyPem), EC_IMPORT, false, [
      'sign',
    ]);
    const basic = caCert.getExtension(x509.BasicConstraintsExtension);
    if (!basic?.ca) throw new Error('connector CA certificate is not a CA');
    // The key must belong to the certificate.
    const test = await webcrypto.subtle.sign(SIGNING, caKey, Buffer.from('sep'));
    const publicKey = await caCert.publicKey.export(EC_IMPORT, ['verify']);
    if (!(await webcrypto.subtle.verify(SIGNING, publicKey, test, Buffer.from('sep')))) {
      throw new Error('connector CA key does not match the certificate');
    }
    return new ConnectorCa(caCert, caKey, caCert.toString('pem'));
  }

  /** Server certificate for the gateway itself (ephemeral key, 30 days). */
  async issueServerCertificate(hostnames: string[]): Promise<{ certPem: string; keyPem: string }> {
    const keys = await webcrypto.subtle.generateKey(EC_IMPORT, true, ['sign', 'verify']);
    const names = hostnames.map((h) =>
      /^[0-9.]+$|:/.test(h)
        ? { type: 'ip' as const, value: h }
        : { type: 'dns' as const, value: h },
    );
    const now = Date.now();
    const cert = await x509.X509CertificateGenerator.create({
      serialNumber: serial(),
      subject: `CN=${hostnames[0]}`,
      issuer: this.caCert.subjectName,
      notBefore: new Date(now - 60_000),
      notAfter: new Date(now + 30 * 24 * 3600_000),
      signingAlgorithm: SIGNING,
      publicKey: keys.publicKey,
      signingKey: this.caKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
        new x509.SubjectAlternativeNameExtension(names, false),
        await x509.AuthorityKeyIdentifierExtension.create(this.caCert, false),
      ],
    });
    const pkcs8 = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
    const keyPem = x509.PemConverter.encode(pkcs8, 'PRIVATE KEY');
    return { certPem: `${cert.toString('pem')}\n`, keyPem };
  }

  /** Client certificate from an agent CSR. The CSR subject is ignored. */
  async issueClientCertificate(
    csrPem: string,
    identity: ConnectorIdentity,
    ttlHours: number,
  ): Promise<IssuedCertificate> {
    let csr: x509.Pkcs10CertificateRequest;
    try {
      csr = new x509.Pkcs10CertificateRequest(csrPem);
    } catch {
      throw new CsrRejectedError('CSR could not be parsed');
    }
    const algorithm = csr.publicKey.algorithm as { name?: string; namedCurve?: string };
    if (algorithm.name !== 'ECDSA' || algorithm.namedCurve !== 'P-256') {
      throw new CsrRejectedError('CSR key must be ECDSA P-256');
    }
    if (!(await csr.verify())) throw new CsrRejectedError('CSR signature is invalid');
    const publicKey = await csr.publicKey.export(EC_IMPORT, ['verify']);
    const now = Date.now();
    const notBefore = new Date(now - 60_000);
    const notAfter = new Date(now + ttlHours * 3600_000);
    const serialHex = serial();
    const cert = await x509.X509CertificateGenerator.create({
      serialNumber: serialHex,
      subject: `CN=${identity.instanceId}, O=sep-connector`,
      issuer: this.caCert.subjectName,
      notBefore,
      notAfter,
      signingAlgorithm: SIGNING,
      publicKey,
      signingKey: this.caKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth], false),
        new x509.SubjectAlternativeNameExtension(
          [{ type: 'url', value: connectorSpiffeLikeUri(identity) }],
          false,
        ),
        await x509.AuthorityKeyIdentifierExtension.create(this.caCert, false),
      ],
    });
    return {
      pem: `${cert.toString('pem')}\n`,
      serialHex,
      fingerprint: sha256Hex(cert.rawData),
      notBefore,
      notAfter,
    };
  }
}
