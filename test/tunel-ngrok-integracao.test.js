// Integração do túnel com src/conector-gpt.js, 100% simulada: ngrok FALSO injetado por `opcoes.ngrok`, agendador falso,
// raiz temporária, token/domínio/URL sintéticos ("canários"). Nenhum ngrok real, nenhuma rede externa, nenhum .env real.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'CANARIO-TOKEN-integracao-31bd';
const DOMINIO = 'canario-dominio-integracao.example.invalid';
const URL_BASE = 'https://canario-url-integracao.example.invalid';

const DRIVER = `
import fs from 'node:fs';
import { iniciarConectorGPT, statusTunelGPT, pararTunelGPT } from './src/conector-gpt.js';
const roteiro = JSON.parse(process.env.ROTEIRO);
const lerLink = () => { try { return fs.readFileSync('LINK-DO-CHATGPT.txt', 'utf8'); } catch { return null; } };
const snapshots = [];
const atrasos = [];
const chamadas = [];
let fechados = 0;
const ngrok = {
  forward: async (cfg) => {
    chamadas.push({ addr: cfg.addr, token: cfg.authtoken === process.env.NGROK_TOKEN, dominio: cfg.domain === process.env.NGROK_DOMINIO, chaves: Object.keys(cfg).sort() });
    snapshots.push(lerLink());
    const passo = roteiro[Math.min(chamadas.length - 1, roteiro.length - 1)];
    if (passo === 'rede') throw Object.assign(new Error('connect ECONNREFUSED ' + process.env.NGROK_TOKEN + ' ' + process.env.NGROK_DOMINIO), { code: 'ECONNREFUSED' });
    if (passo === 'token') throw new Error('ERR_NGROK_105 ' + process.env.NGROK_TOKEN);
    return { url: () => process.env.URL_BASE, close: async () => { fechados += 1; } };
  },
};
const agendar = (fn, ms, tipo) => {
  if (tipo === 'espera') { atrasos.push(ms); const t = setImmediate(fn); return { cancelar: () => clearImmediate(t) }; }
  return { cancelar: () => {} };
};
await iniciarConectorGPT({ ngrok, tunel: { agendar, aleatorio: () => 0 } });
for (let i = 0; i < 200 && !['conectado', 'bloqueado'].includes(statusTunelGPT()?.estado); i++) await new Promise((r) => setTimeout(r, 10));
const finalLink = lerLink();
const status = statusTunelGPT();
await pararTunelGPT();
const canarioPai = process.argv[2];
const paiVazou = canarioPai ? Object.values(process.env).includes(canarioPai) : false;
console.log('RELATORIO:' + JSON.stringify({ paiVazou, snapshots, atrasos, chamadas, finalLink, status, fechados, statusDepois: statusTunelGPT() }));
process.exit(0);
`;

// Ambiente do filho: SÓ variáveis mínimas do SO (se presentes) + valores sintéticos. Nada de ...process.env.
// Email/IMAP/SMTP/WhatsApp/leitura ficam explicitamente desligados ou vazios (config.js lê estes nomes).
const VARIAVEIS_SO = ['SystemRoot', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP'];
function ambienteFilho(sinteticas) {
  const env = {};
  for (const k of VARIAVEIS_SO) if (process.env[k] !== undefined) env[k] = process.env[k];
  return {
    ...env,
    WHATSAPP: '0', GPT_WHATSAPP_LEITURA: '0',
    EMAIL_USUARIO: '', EMAIL_SENHA: '', IMAP_HOST: '', SMTP_HOST: '',
    VOZ: '0', RESUMO_IA: '0', GEMINI_API_KEY: '', CLAUDE: '0', ABRIR_PAGINA: '0',
    ...sinteticas,
  };
}

async function executar(t, { roteiro, token = TOKEN, dominio = DOMINIO, canarioPai = '' }) {
  const raiz = await mkdtemp(path.join(tmpdir(), 'vigia-tunel-'));
  t.after(() => rm(raiz, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const src = path.join(raiz, 'src');
  await mkdir(src);
  await writeFile(path.join(raiz, 'package.json'), '{"type":"module"}');
  await symlink(path.join(RAIZ_REPO, 'node_modules'), path.join(raiz, 'node_modules'), 'junction');
  for (const nome of ['conector-gpt.js', 'config.js', 'tunel-ngrok.js', 'whatsapp-banco.js', 'ferramentas-whatsapp.js', 'eventos-cotacao.js', 'email-consulta.js']) {
    await cp(path.join(RAIZ_REPO, 'src', nome), path.join(src, nome));
  }
  await writeFile(path.join(src, 'avisos.js'), 'export const log = console.log, dizer = () => {}, naFila = async () => {}, notificar = () => {};');
  await writeFile(path.join(src, 'whatsapp.js'), 'export const statusWhatsApp = () => ({ situacao: "conectado" });');
  await writeFile(path.join(raiz, 'driver.mjs'), DRIVER);
  const servidor = createServer();
  servidor.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const { port } = servidor.address();
  servidor.close();
  await once(servidor, 'close');

  const filho = spawn(process.execPath, canarioPai ? ['driver.mjs', canarioPai] : ['driver.mjs'], {
    cwd: raiz,
    env: ambienteFilho({ GPT: '1', GPT_PORTA: String(port), NGROK_TOKEN: token, NGROK_DOMINIO: dominio, URL_BASE, ROTEIRO: JSON.stringify(roteiro) }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { if (filho.exitCode === null && filho.signalCode === null) filho.kill(); });
  let saida = '';
  filho.stdout.on('data', (d) => { saida += d; });
  filho.stderr.on('data', (d) => { saida += d; });
  await once(filho, 'exit');
  const m = /RELATORIO:(.*)/.exec(saida);
  assert.ok(m, `sem relatório: ${saida.replaceAll(token || '\u0000', '[token]')}`);
  return { rel: JSON.parse(m[1]), saida, raiz, link: await readFile(path.join(raiz, 'LINK-DO-CHATGPT.txt'), 'utf8') };
}

const semCanarios = (texto, extras = []) => {
  for (const k of [TOKEN, DOMINIO, URL_BASE, ...extras]) assert.ok(!texto.includes(k), `vazou ${k.slice(0, 12)}…`);
};

test('integração: credencial canário do ambiente-pai não chega ao filho (valores nunca impressos)', async (t) => {
  const CANARIO_PAI = 'CANARIO-PAI-segredo-8d2c';
  const nomes = ['GEMINI_API_KEY', 'EMAIL_SENHA', 'ANTHROPIC_API_KEY', 'VIGIA_CANARIO_PAI'];
  const antes = Object.fromEntries(nomes.map((n) => [n, process.env[n]]));
  for (const n of nomes) process.env[n] = CANARIO_PAI;
  t.after(() => { for (const n of nomes) { if (antes[n] === undefined) delete process.env[n]; else process.env[n] = antes[n]; } });
  // inspeciona o ambiente que SERIA entregue ao filho
  const env = ambienteFilho({});
  assert.ok(!Object.values(env).includes(CANARIO_PAI), 'canário do pai vazou para o ambiente do filho');
  assert.ok(!('ANTHROPIC_API_KEY' in env) && !('VIGIA_CANARIO_PAI' in env));
  assert.equal(env.GEMINI_API_KEY, '');
  assert.equal(env.EMAIL_SENHA, '');
  assert.ok(Object.keys(env).every((k) => VARIAVEIS_SO.includes(k) || /^(WHATSAPP|GPT_WHATSAPP_LEITURA|EMAIL_USUARIO|EMAIL_SENHA|IMAP_HOST|SMTP_HOST|VOZ|RESUMO_IA|GEMINI_API_KEY|CLAUDE|ABRIR_PAGINA)$/.test(k)));
  // e o filho de fato não enxerga o canário
  const { rel, saida } = await executar(t, { roteiro: ['ok'], canarioPai: CANARIO_PAI });
  assert.equal(rel.paiVazou, false, 'o filho enxergou o canário do pai');
  assert.ok(!saida.includes(CANARIO_PAI));
});

test('integração: falhas de rede e depois sucesso; link final no formato de antes; nenhum canário em falhas/logs', async (t) => {
  const { rel, saida } = await executar(t, { roteiro: ['rede', 'rede', 'ok'] });
  assert.equal(rel.status.estado, 'conectado');
  assert.deepEqual(rel.atrasos, [10_000, 20_000]);
  assert.equal(rel.chamadas.length, 3);
  for (const c of rel.chamadas) {
    assert.equal(c.token, true);
    assert.equal(c.dominio, true);
    assert.equal(c.addr.startsWith('127.0.0.1:'), true);
    assert.deepEqual(c.chaves, ['addr', 'authtoken', 'domain']);
  }
  // o arquivo, visto ANTES da 2ª e da 3ª tentativa (estado de falha), tem texto fixo sem canários
  const falhas = rel.snapshots.slice(1);
  assert.equal(falhas.length, 2);
  for (const s of falhas) {
    assert.match(s, /ainda não ligou/);
    semCanarios(s);
  }
  // formato de sucesso preservado
  assert.match(rel.finalLink, /^Endereço do Vigia para colar no ChatGPT \(chatgpt\.com\/plugins > Adicionar servidor MCP personalizado, Sem autenticação\):\r\n\r\n/);
  assert.match(rel.finalLink, new RegExp(`\\r\\n\\r\\n${URL_BASE.replaceAll('.', '\\.')}/mcp/[\\w-]{24,}\\r\\n\\r\\n`));
  assert.match(rel.finalLink, /Guarde em segredo: quem tiver este endereço consegue enviar mensagens pelo seu WhatsApp e e-mail\.\r\n$/);
  assert.ok(!rel.finalLink.includes('ATENÇÃO'), 'com domínio não há aviso de endereço variável');
  // status seguro
  semCanarios(JSON.stringify(rel.status));
  semCanarios(JSON.stringify(rel.statusDepois ?? {}));
  assert.equal(rel.statusDepois.estado, 'parado');
  assert.equal(rel.fechados, 1, 'pararTunelGPT fecha o listener');
  // logs do processo: a linha de sucesso cita o arquivo, não o endereço
  assert.match(saida, /conector na internet \(endereço em LINK-DO-CHATGPT\.txt\)/);
  const linhasSemLink = saida.split('\n').filter((l) => !l.startsWith('RELATORIO:')).join('\n');
  semCanarios(linhasSemLink);
});

test('integração: sem domínio, o link de sucesso mantém o aviso ATENÇÃO', async (t) => {
  const { rel } = await executar(t, { roteiro: ['ok'], dominio: '' });
  assert.equal(rel.status.estado, 'conectado');
  assert.match(rel.finalLink, /ATENÇÃO: sem NGROK_DOMINIO o endereço muda toda vez que o Vigia reinicia\./);
  assert.equal(rel.chamadas[0].dominio, false);
  assert.deepEqual(rel.chamadas[0].chaves, ['addr', 'authtoken']);
});

test('integração: token recusado bloqueia sem repetir e o arquivo traz só texto fixo', async (t) => {
  const { rel, link, saida } = await executar(t, { roteiro: ['token'] });
  assert.equal(rel.status.estado, 'bloqueado');
  assert.equal(rel.status.classe, 'TOKEN');
  assert.equal(rel.chamadas.length, 1);
  assert.deepEqual(rel.atrasos, []);
  assert.match(link, /O túnel do ngrok não ligou: o token do ngrok foi recusado\./);
  semCanarios(link);
  semCanarios(JSON.stringify(rel.status));
  semCanarios(saida.split('\n').filter((l) => !l.startsWith('RELATORIO:')).join('\n'));
});

test('integração: sem token mantém o comportamento anterior e nem carrega o controlador', async (t) => {
  const { rel, link, saida } = await executar(t, { roteiro: ['ok'], token: '' });
  assert.equal(rel.chamadas.length, 0);
  assert.equal(rel.status, null);
  assert.equal(link.startsWith('O conector do ChatGPT ainda não está na internet.\r\nRode o CONECTAR-CHATGPT.bat e cole o seu token do ngrok.\r\n'), true);
  assert.match(saida, /conector pronto só neste PC/);
});
