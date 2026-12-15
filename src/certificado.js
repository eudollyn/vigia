// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Certificado próprio (autoassinado) para a página do Vigia em HTTPS na rede local.
// Gerado aqui mesmo, sem OpenSSL: chave EC P-256 + X.509 v3 montado em DER e assinado pelo Node.
// A CHAVE do certificado é criada uma vez só; o certificado é refeito (com a mesma chave) quando o IP do PC muda,
// então os programas do notebook que "fixam" a chave pública continuam reconhecendo o PC.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// ---------- DER mínimo ----------
const tam = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const b = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag, ...partes) => { const v = Buffer.concat(partes); return Buffer.concat([Buffer.from([tag]), tam(v.length), v]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
const oid = (txt) => {
  const n = txt.split('.').map(Number);
  const b = [40 * n[0] + n[1]];
  for (const x of n.slice(2)) {
    const s = []; let v = x; s.unshift(v & 0x7f); v = Math.floor(v / 128);
    while (v > 0) { s.unshift(0x80 | (v & 0x7f)); v = Math.floor(v / 128); }
    b.push(...s);
  }
  return tlv(0x06, Buffer.from(b));
};
const inteiro = (buf) => tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const utf8 = (t) => tlv(0x0c, Buffer.from(t, 'utf8'));
const bits = (buf) => tlv(0x03, Buffer.from([0]), buf);
const octetos = (buf) => tlv(0x04, buf);
const tempo = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  const ano = d.getUTCFullYear();
  const corpo = `${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return ano < 2050 ? tlv(0x17, Buffer.from(String(ano).slice(2) + corpo)) : tlv(0x18, Buffer.from(ano + corpo));
};
const extensao = (id, critica, valor) => seq(oid(id), ...(critica ? [Buffer.from([0x01, 0x01, 0xff])] : []), octetos(valor));
const ipBytes = (ip) => Buffer.from(ip.split('.').map(Number));

/** Monta um certificado X.509 v3 autoassinado (PEM) para os nomes/IPs dados. */
export function montarCertificado({ chavePrivada, chavePublica, nomes = ['localhost'], ips = ['127.0.0.1'], dias = 1825, agora = new Date() }) {
  const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'));
  const nome = seq(set(seq(oid('2.5.4.3'), utf8('Vigia (pagina local)'))));
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; serial[0] |= 0x01;
  const inicio = new Date(agora.getTime() - 24 * 3600e3);
  const fim = new Date(agora.getTime() + dias * 24 * 3600e3);
  const spki = chavePublica.export({ type: 'spki', format: 'der' });
  const san = seq(...nomes.map((n) => tlv(0x82, Buffer.from(n))), ...ips.map((ip) => tlv(0x87, ipBytes(ip))));
  const exts = tlv(0xa3, seq(
    extensao('2.5.29.19', true, seq()),                              // basicConstraints: NÃO é autoridade (não assina outros)
    extensao('2.5.29.15', true, bits(Buffer.from([0x80]))),          // keyUsage: digitalSignature
    extensao('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),     // extKeyUsage: servidor TLS
    extensao('2.5.29.17', false, san),                               // subjectAltName
  ));
  const tbs = seq(tlv(0xa0, inteiro(Buffer.from([2]))), inteiro(serial), ecdsaSha256, nome, seq(tempo(inicio), tempo(fim)), nome, spki, exts);
  const assinatura = crypto.sign('sha256', tbs, chavePrivada);
  const der = seq(tbs, ecdsaSha256, bits(assinatura));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
}

/** Bytes da chave pública como o .NET mostra em X509Certificate.GetPublicKeyString() (o ponto EC), em hexadecimal. */
export function impressaoChavePublica(chavePublica) {
  const spki = chavePublica.export({ type: 'spki', format: 'der' });
  return spki.subarray(spki.length - 65).toString('hex').toUpperCase(); // P-256 não comprimido: 04 || X || Y
}

const gravarPrivado = (arq, dados) => { fs.writeFileSync(arq, dados, { mode: 0o600 }); try { fs.chmodSync(arq, 0o600); } catch {} };

/**
 * Garante dados/pagina-https/{chave.pem,certificado.pem} cobrindo os IPs dados.
 * → { key, cert, impressao (chave pública p/ fixar no notebook), sha256 (do certificado), arquivoCert, novo }
 */
export function garantirCertificado(pasta, ips = []) {
  fs.mkdirSync(pasta, { recursive: true });
  const arqChave = path.join(pasta, 'chave.pem'), arqCert = path.join(pasta, 'certificado.pem');
  let chavePrivada;
  try { chavePrivada = crypto.createPrivateKey(fs.readFileSync(arqChave)); } catch {}
  if (!chavePrivada) {
    chavePrivada = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    gravarPrivado(arqChave, chavePrivada.export({ type: 'pkcs8', format: 'pem' }));
  }
  const chavePublica = crypto.createPublicKey(chavePrivada);
  const todosIps = [...new Set(['127.0.0.1', ...ips])];
  let cert = null, novo = false;
  try {
    const pem = fs.readFileSync(arqCert, 'utf8');
    const x = new crypto.X509Certificate(pem);
    const vale = new Date(x.validTo).getTime() - Date.now() > 30 * 24 * 3600e3;
    const mesmaChave = x.publicKey.export({ type: 'spki', format: 'der' }).equals(chavePublica.export({ type: 'spki', format: 'der' }));
    if (vale && mesmaChave && todosIps.every((ip) => x.checkIP(ip))) cert = pem;
  } catch {}
  if (!cert) {
    cert = montarCertificado({ chavePrivada, chavePublica, nomes: ['localhost'], ips: todosIps });
    gravarPrivado(arqCert, cert);
    novo = true;
  }
  const x = new crypto.X509Certificate(cert);
  return {
    key: chavePrivada.export({ type: 'pkcs8', format: 'pem' }), cert,
    impressao: impressaoChavePublica(chavePublica),
    sha256: x.fingerprint256, arquivoCert: arqCert, novo,
  };
}
