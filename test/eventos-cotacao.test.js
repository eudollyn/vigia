// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Gatilho Vigia → Dot (MCP Events) com dados FICTÍCIOS: descoberta, assinatura com desafio, webhook assinado (Standard Webhooks),
// só cotação da AMS (nunca grupo/conversa pessoal), id opaco + obter_cotacao, reenvio com o mesmo eventId, persistência,
// cancelamento e recusa de destinos não públicos. Nada sai do PC: o "Dot" é um servidor local deste teste.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as esperar } from 'node:timers/promises';
import { test } from 'node:test';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEGREDO = 'whsec_' + Buffer.from('segredo-ficticio-de-teste-32-bytes!!').toString('base64');
const DESTINO = 'https://dot.exemplo.test/webhook/vigia';

// verificação independente (como o receptor do Dot faria)
function assinaturaValida(cab, corpo, segredo = SEGREDO) {
  const k = Buffer.from(segredo.slice(6), 'base64');
  const esperada = crypto.createHmac('sha256', k).update(`${cab['webhook-id']}.${cab['webhook-timestamp']}.${corpo}`).digest('base64');
  return String(cab['webhook-signature'] || '').split(' ').some((s) => s === 'v1,' + esperada);
}

async function portaLivre() {
  const s = createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening');
  const { port } = s.address(); s.close(); await once(s, 'close'); return port;
}

async function iniciarDot(t) {
  const recebidos = [];
  const dot = { recebidos, responderDesafio: true, status: 200 };
  const srv = http.createServer(async (req, res) => {
    let corpo = ''; for await (const c of req) corpo += c;
    const ok = assinaturaValida(req.headers, corpo);
    const j = JSON.parse(corpo);
    recebidos.push({ cab: req.headers, corpo: j, assinaturaOk: ok, caminho: req.url });
    if (!ok) { res.writeHead(401); return res.end(); }
    if (j.type === 'verification') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ challenge: dot.responderDesafio ? j.challenge : 'errado' }));
    }
    res.writeHead(dot.status); res.end();
  });
  srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
  t.after(() => new Promise((ok) => { srv.closeAllConnections(); srv.close(ok); }));
  dot.origem = `http://127.0.0.1:${srv.address().port}`;
  return dot;
}

async function montarRaiz(t, preparar) {
  const raiz = await mkdtemp(path.join(tmpdir(), 'vigia-eventos-'));
  const processos = [];
  t.after(async () => { for (const p of processos) await p(); await rm(raiz, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const src = path.join(raiz, 'src');
  await mkdir(src);
  await writeFile(path.join(raiz, 'package.json'), '{"type":"module"}');
  await symlink(path.join(RAIZ_REPO, 'node_modules'), path.join(raiz, 'node_modules'), 'junction');
  for (const nome of ['conector-gpt.js', 'config.js', 'whatsapp-banco.js', 'ferramentas-whatsapp.js', 'eventos-cotacao.js', 'email-consulta.js']) {
    await cp(path.join(RAIZ_REPO, 'src', nome), path.join(src, nome));
  }
  await writeFile(path.join(src, 'avisos.js'), 'export const log = console.log, dizer = () => {}, naFila = async () => {}, notificar = () => {};');
  // WhatsApp falso: fornecedor com pedido "Evento 315105" enviado antes, conversa pessoal e grupo
  await writeFile(path.join(src, 'whatsapp.js'), `
    import { BancoWhatsApp } from './whatsapp-banco.js';
    const b = new BancoWhatsApp(':memory:');
    const ts = Math.floor(Date.now() / 1000) - 3600;
    const F = '5531000000009@s.whatsapp.net', P = '5531000000002@s.whatsapp.net';
    b.gravarContato({ jid: F, notify: 'Fornecedor Fictício' });
    b.gravarMensagem({ key: { id: 'E1', remoteJid: F, fromMe: true }, messageTimestamp: ts, message: { conversation: 'Solicitação de cotação – Evento 315105 – Chapa fictícia' } });
    b.gravarMensagem({ key: { id: 'R1', remoteJid: F, fromMe: false }, messageTimestamp: ts + 600, message: { conversation: 'Segue proposta: R$ 1.234,00, prazo 10 dias (FICTICIO)' } });
    b.gravarMensagem({ key: { id: 'P1', remoteJid: P, fromMe: false }, messageTimestamp: ts + 700, message: { conversation: 'Qual o valor do orçamento da festa?' } });
    export const bancoWhatsApp = () => b;
    export const statusWhatsApp = () => ({ situacao: 'conectado' });
    export const sincronizarHistorico = async () => ({ situacao: 'sem_resposta_do_celular' });
    export const baixarAnexo = async () => ({ situacao: 'sem_anexo' });
    let n = 0;
    export const pesquisarContatos = () => [];
    export async function enviarComArquivos(destino, texto) {
      if (destino === 'sem-whatsapp') throw new Error('O número sem-whatsapp não tem WhatsApp.');
      console.log('ENVIO_WA ' + (++n));
      return { para: 'Fornecedor Fictício', numero: '+5531000000009', ids: ['ENV' + n] };
    }
  `);
  // e-mail falso (IMAP só leitura simulado)
  await writeFile(path.join(src, 'email.js'), 'export const textoDoEmail = (m) => m.text;');
  await writeFile(path.join(src, 'enviar-email.js'), `
    let n = 0;
    export async function enviarEmail({ para }) { console.log('ENVIO_EMAIL ' + (++n)); return { para: [para], cc: [], messageId: '<env-' + n + '@ams.test>' }; }
    export async function responderEmail() { console.log('ENVIO_EMAIL r' + (++n)); return { para: ['vendas@fornecedor.test'], assunto: 'Re: Evento 315105', messageId: '<resp-env-' + n + '@ams.test>' }; }
    export async function buscarOriginal(id) {
      if (id !== '<resp-1@fornecedor.test>') throw new Error('Não achei. Nada foi enviado.');
      return { messageId: id, from: { text: 'Vendas <vendas@fornecedor.test>' }, to: { text: 'orcamentos@ams.test' },
        subject: 'RE: Solicitação de cotação – Evento 315105', date: new Date('2026-11-27T15:00:00Z'), text: 'Segue proposta em anexo (FICTICIO).',
        attachments: [{ filename: 'proposta.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4 ficticio') }] };
    }
  `);
  // processo do Vigia: conector real; só o transporte HTTP do webhook vai para o "Dot" local do teste
  await writeFile(path.join(raiz, 'rodar.mjs'), `
    import * as ev from './src/eventos-cotacao.js';
    import { iniciarConectorGPT } from './src/conector-gpt.js';
    ev._definirTransporte(async (url, corpo, cab) => {
      const r = await fetch(process.env.DOT + new URL(url).pathname, { method: 'POST', headers: cab, body: corpo });
      return { status: r.status, texto: await r.text() };
    });
    await iniciarConectorGPT();
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', async (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\\n')) >= 0;) {
        const cmd = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        try {
          if (cmd.msg) { await ev.cotacaoRecebida(cmd.msg); ev.emailRecebido(cmd.msg); }
          if (cmd.reenviar) await ev.reenviar(cmd.reenviar);
          await ev.processarFila();
          console.log('FEITO ' + cmd.n);
        } catch (e) { console.log('ERRO ' + cmd.n + ' ' + e.message); }
      }
    });
  `);
  if (preparar) { await mkdir(path.join(raiz, 'dados'), { recursive: true }); await preparar(path.join(raiz, 'dados')); }
  return { raiz, processos };
}

async function iniciarVigia(t, { raiz, processos }, dot) {
  const port = await portaLivre();
  const filho = spawn(process.execPath, ['rodar.mjs'], {
    cwd: raiz, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GPT: '1', GPT_PORTA: String(port), GPT_WHATSAPP_LEITURA: '1', WHATSAPP: '1', NGROK_TOKEN: '', DOT: dot.origem,
      EMAIL_USUARIO: 'orcamentos@ams.test', EMAIL_SENHA: 'x' },
  });
  let logs = '';
  filho.stdout.on('data', (d) => { logs += d; });
  filho.stderr.on('data', (d) => { logs += d; });
  const parar = async () => { if (filho.exitCode === null && filho.signalCode === null) { const p = once(filho, 'exit'); filho.kill(); await p; } };
  processos.push(parar);
  for (let i = 0; i < 250 && !logs.includes('conector pronto'); i++) { assert.equal(filho.exitCode, null, logs); await esperar(20); }
  const link = await readFile(path.join(raiz, 'LINK-DO-CHATGPT.txt'), 'utf8');
  const rota = `http://127.0.0.1:${port}/mcp-leitura?chave=${/mcp-leitura\?chave=([\w-]+)/.exec(link)[1]}`;
  const chaveEnvio = await readFile(path.join(raiz, 'dados/gpt-segredo.txt'), 'utf8');
  const rpc = async (method, params, url = rota) => (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  let n = 0;
  const comando = async (cmd) => {
    const id = ++n;
    filho.stdin.write(JSON.stringify({ ...cmd, n: id }) + '\n');
    for (let i = 0; i < 250 && !new RegExp(`(FEITO|ERRO) ${id}\\b`).test(logs); i++) await esperar(20);
    assert.match(logs, new RegExp(`FEITO ${id}\\b`), logs);
  };
  const envio = `http://127.0.0.1:${port}/mcp/${chaveEnvio}`;
  const enviar = async (name, args) => (await rpc('tools/call', { name, arguments: args }, envio)).result;
  return { rpc, comando, parar, enviar, logs: () => logs, envio };
}

const assinatura = { name: 'vigia.cotacao.recebida', arguments: { canal: 'todos' }, delivery: { mode: 'webhook', url: DESTINO, secret: SEGREDO } };
const WA_FORNECEDOR = { canal: 'whatsapp', jid: '5531000000009@s.whatsapp.net', de: 'Fornecedor Fictício', texto: 'Segue proposta: R$ 1.234,00, prazo 10 dias (FICTICIO)', msgIds: ['R1'], ids: ['5531000000009@s.whatsapp.net'] };

test('Dot assina, recebe só cotação da AMS e busca o conteúdo pelo id; reenvio mantém o eventId', async (t) => {
  const dot = await iniciarDot(t);
  const ambiente = await montarRaiz(t);
  const raiz = ambiente.raiz;
  const v = await iniciarVigia(t, ambiente, dot);

  const init = await v.rpc('initialize', { protocolVersion: '2025-03-26' });
  assert.deepEqual(init.result.capabilities.events, {});
  const envioInit = await v.rpc('initialize', {}, v.envio);
  assert.equal(envioInit.result.capabilities.events, undefined);
  assert.equal((await v.rpc('events/list', {}, v.envio)).error.code, -32601); // endereço de envio não tem eventos
  const lista = await v.rpc('events/list', {});
  assert.deepEqual(lista.result.events.map((e) => e.name), ['vigia.cotacao.recebida', 'vigia.email.recebido', 'vigia.cotacao.enviada', 'vigia.cotacao.conferir_prazos', 'vigia.cotacao.cobrar']);
  assert.deepEqual(lista.result.events[0].payloadSchema.required, ['canal', 'id_cotacao']);

  const sub = await v.rpc('events/subscribe', assinatura);
  assert.match(sub.result.id, /^sub_/);
  assert.ok(Date.parse(sub.result.refreshBefore) > Date.now());
  assert.equal(dot.recebidos[0].corpo.type, 'verification');
  assert.ok(dot.recebidos[0].assinaturaOk);
  assert.equal(dot.recebidos[0].cab['x-mcp-subscription-id'], sub.result.id);
  assert.equal((await v.rpc('events/subscribe', assinatura)).result.id, sub.result.id); // idempotente

  // grupo, conversa pessoal e e-mail interno/propaganda: nada
  await v.comando({ msg: { canal: 'whatsapp', jid: '120363000000000000@g.us', grupo: 'Grupo', texto: 'Evento 315105 alguém viu?', msgIds: ['G1'] } });
  await v.comando({ msg: { canal: 'whatsapp', jid: '5531000000002@s.whatsapp.net', de: 'Amigo', texto: 'Qual o valor do orçamento da festa?', msgIds: ['P1'] } });
  await v.comando({ msg: { canal: 'email', endereco: 'colega@ams.test', assunto: 'Evento 315105', texto: '', messageId: '<i@ams.test>' } });
  await v.comando({ msg: { canal: 'email', endereco: 'news@loja.test', assunto: 'Evento 315105 promo', texto: '', messageId: '<n@loja.test>', automatico: true } });
  await v.comando({ msg: { canal: 'email', endereco: 'x@fornecedor.test', assunto: 'Bom dia', texto: 'sem número', messageId: '<s@fornecedor.test>' } });
  assert.equal(dot.recebidos.length, 2);

  // WhatsApp do fornecedor (o pedido com "Evento 315105" foi enviado antes nessa conversa) e e-mail "RE: ... Evento 315105"
  await v.comando({ msg: WA_FORNECEDOR });
  await v.comando({ msg: { canal: 'email', de: 'Vendas', endereco: 'vendas@fornecedor.test', assunto: 'RE: Solicitação de cotação – Evento 315105', texto: 'Segue proposta.', messageId: '<resp-1@fornecedor.test>', anexos: ['proposta.pdf'] } });
  const eventos = dot.recebidos.filter((r) => r.corpo.name === 'vigia.cotacao.recebida');
  assert.equal(eventos.length, 2);
  for (const e of eventos) {
    assert.ok(e.assinaturaOk);
    assert.equal(e.caminho, '/webhook/vigia');
    assert.equal(e.cab['webhook-id'], e.corpo.eventId);
    assert.deepEqual(Object.keys(e.corpo.data).sort(), ['canal', 'id_cotacao']); // só canal + id opaco
    assert.match(e.corpo.data.id_cotacao, /^cot_[\w-]{26}$/);
    assert.doesNotMatch(JSON.stringify(e.corpo), /FICTICIO|proposta|315105|fornecedor/i);
  }
  assert.deepEqual(eventos.map((e) => e.corpo.data.canal), ['whatsapp', 'email']);

  // a mesma mensagem lida de novo (reinício/recuperação) não gera outro evento
  await v.comando({ msg: WA_FORNECEDOR });
  assert.equal(dot.recebidos.filter((r) => r.corpo.name).length, 2);

  // o Dot busca o conteúdo pelo id (ferramenta somente leitura do endereço de leitura)
  const wa = (await v.rpc('tools/call', { name: 'obter_cotacao', arguments: { id_cotacao: eventos[0].corpo.data.id_cotacao } })).result.structuredContent;
  assert.equal(wa.situacao, 'ok');
  assert.deepEqual(wa.eventos_ams, ['315105']);
  assert.equal(wa.mensagens[0].conteudo, 'Segue proposta: R$ 1.234,00, prazo 10 dias (FICTICIO)');
  const em = (await v.rpc('tools/call', { name: 'obter_cotacao', arguments: { id_cotacao: eventos[1].corpo.data.id_cotacao } })).result;
  assert.equal(em.structuredContent.assunto, 'RE: Solicitação de cotação – Evento 315105');
  assert.equal(em.structuredContent.anexos[0].nome, 'proposta.pdf');
  assert.equal(em.content.find((c) => c.type === 'resource').resource.mimeType, 'application/pdf');
  assert.equal((await v.rpc('tools/call', { name: 'obter_cotacao', arguments: { id_cotacao: 'cot_' + 'x'.repeat(26) } })).result.structuredContent.situacao, 'nao_encontrada');
  assert.equal((await v.rpc('tools/call', { name: 'obter_cotacao', arguments: { id_cotacao: eventos[0].corpo.data.id_cotacao } }, v.envio)).error.code, -32602);

  // reenvio do mesmo evento: mesmo eventId, nova assinatura válida
  await v.comando({ reenviar: eventos[0].corpo.data.id_cotacao });
  const repetido = dot.recebidos.at(-1);
  assert.equal(repetido.corpo.eventId, eventos[0].corpo.eventId);
  assert.equal(repetido.cab['webhook-id'], eventos[0].cab['webhook-id']);
  assert.ok(repetido.assinaturaOk);

  // falha do Dot: fica na fila para nova tentativa, com o mesmo eventId
  dot.status = 503;
  await v.comando({ msg: { canal: 'email', de: 'Vendas', endereco: 'vendas@fornecedor.test', assunto: 'RE: Evento 62564', texto: 'Proposta 2', messageId: '<resp-2@fornecedor.test>' } });
  const falhou = dot.recebidos.at(-1);
  const estado = JSON.parse(await readFile(path.join(raiz, 'dados/eventos-cotacao.json'), 'utf8'));
  assert.equal(estado.fila.length, 1);
  assert.equal(estado.fila[0].eventId, falhou.corpo.eventId);
  assert.equal(estado.fila[0].tentativas, 1);

  // logs sem conteúdo das mensagens e sem segredos
  assert.doesNotMatch(v.logs(), /FICTICIO|Segue proposta|whsec_/);
  dot.status = 200;

  // persistência: reinicia o Vigia, a assinatura e a fila continuam
  await v.parar();
  const v2 = await iniciarVigia(t, ambiente, dot);
  await v2.comando({ msg: { canal: 'email', de: 'Vendas', endereco: 'vendas@fornecedor.test', assunto: 'RE: Evento 315558', texto: 'Proposta 3', messageId: '<resp-3@fornecedor.test>' } });
  assert.equal(dot.recebidos.at(-1).corpo.name, 'vigia.cotacao.recebida');
  assert.ok(dot.recebidos.at(-1).assinaturaOk);

  // cancelamento: idempotente e para as entregas
  assert.deepEqual((await v2.rpc('events/unsubscribe', { name: assinatura.name, arguments: assinatura.arguments, delivery: { mode: 'webhook', url: DESTINO } })).result, {});
  assert.deepEqual((await v2.rpc('events/unsubscribe', { name: assinatura.name, arguments: assinatura.arguments, delivery: { mode: 'webhook', url: DESTINO } })).result, {});
  const antes = dot.recebidos.length;
  await v2.comando({ msg: { canal: 'email', de: 'Vendas', endereco: 'vendas@fornecedor.test', assunto: 'RE: Evento 1111', texto: 'x', messageId: '<resp-4@fornecedor.test>' } });
  assert.equal(dot.recebidos.length, antes);
});

test('assinatura recusa destino inseguro, segredo fraco e desafio errado', async (t) => {
  const dot = await iniciarDot(t);
  const v = await iniciarVigia(t, await montarRaiz(t), dot);
  const com = (delivery, extra = {}) => v.rpc('events/subscribe', { ...assinatura, ...extra, delivery: { ...assinatura.delivery, ...delivery } });
  for (const url of ['https://127.0.0.1/x', 'https://[::1]/x', 'https://10.1.2.3/x', 'https://192.168.0.10/x', 'https://169.254.169.254/latest', 'https://[::ffff:127.0.0.1]/x', 'https://localhost/x']) {
    const r = await com({ url });
    assert.equal(r.error.code, -32015, url);
    assert.equal(r.error.data.reason, 'destination_not_allowed', url);
  }
  for (const url of ['http://dot.exemplo.test/x', 'https://u:s@dot.exemplo.test/x', 'https://dot.exemplo.test/x#f', 'não é url']) assert.equal((await com({ url })).error.code, -32602, url);
  assert.equal((await com({ secret: 'whsec_' + Buffer.from('curto').toString('base64') })).error.code, -32602);
  assert.equal((await com({ secret: 'semprefixo' })).error.code, -32602);
  assert.equal((await com({}, { name: 'outro.evento' })).error.code, -32602);
  assert.equal((await com({}, { arguments: { canal: 'sms' } })).error.code, -32602);
  assert.equal((await com({}, { arguments: { extra: 1 } })).error.code, -32602);
  dot.responderDesafio = false;
  const r = await com({});
  assert.equal(r.error.code, -32015);
  assert.equal(r.error.data.reason, 'challenge_failed');
  assert.equal(dot.recebidos.filter((x) => x.corpo.type !== 'verification').length, 0);
});

test('ipPublico bloqueia faixas internas', async () => {
  const { ipPublico } = await import('../src/eventos-cotacao.js'); // função pura: importar não grava nada
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1']) assert.equal(ipPublico(ip), false, ip);
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(ipPublico(ip), true, ip);
});

test('cotação ENVIADA com sucesso avisa o Dot (coluna O); saudação, falha e repetido não; Dot confirma', async (t) => {
  const dot = await iniciarDot(t);
  const v = await iniciarVigia(t, await montarRaiz(t), dot);
  const lista = await v.rpc('events/list', {});
  assert.deepEqual(lista.result.events.map((e) => e.name).sort(), ['vigia.cotacao.cobrar', 'vigia.cotacao.conferir_prazos', 'vigia.cotacao.enviada', 'vigia.cotacao.recebida', 'vigia.email.recebido']);
  const sub = await v.rpc('events/subscribe', { ...assinatura, name: 'vigia.cotacao.enviada' });
  assert.match(sub.result.id, /^sub_/);
  const envios = () => dot.recebidos.filter((r) => r.corpo.name === 'vigia.cotacao.enviada');

  // 1) solicitação de cotação por WhatsApp com os campos novos
  const r1 = await v.enviar('enviar_whatsapp', { destino: '31 00000-0009', mensagem: 'Bom dia! Solicito cotação do item abaixo (FICTICIO).',
    numero_evento: '315105', referencia_item: 'Item 3 - Chapa', tipo_fornecedor: 'fabricante', nome_fornecedor: 'Fabricante Fictício' });
  assert.equal(r1.structuredContent.enviado, true);
  assert.match(r1.structuredContent.dot, /^Dot avisado \(evento 315105, coluna O: COTANDO C\/ FABRICANTE; id_envio env_/);
  await v.comando({});
  assert.equal(envios().length, 1);
  const e1 = envios()[0];
  assert.ok(e1.assinaturaOk);
  assert.equal(e1.cab['webhook-id'], e1.corpo.eventId);
  assert.deepEqual({ ...e1.corpo.data, id_envio: 'x', data_hora: 'x' }, { id_envio: 'x', data_hora: 'x', canal: 'whatsapp', destinatario: '+5531000000009',
    numero_evento: '315105', referencia_item: 'Item 3 - Chapa', tipo_fornecedor: 'fabricante', nome_fornecedor: 'Fabricante Fictício', coluna_o: 'COTANDO C/ FABRICANTE' });
  assert.match(e1.corpo.data.id_envio, /^env_[\w-]{26}$/);
  assert.match(e1.corpo.data.data_hora, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d-03:00$/);
  assert.doesNotMatch(JSON.stringify(e1.corpo), /FICTICIO|Solicito/); // o texto da mensagem não vai no evento

  // 2) e-mail de cotação com "Evento N" no assunto, tipo fornecedor
  await v.enviar('enviar_email', { para: 'vendas@fornecedor.test', assunto: 'Solicitação de cotação – Evento 62564 – Sensor', mensagem: 'Segue pedido de cotação.', tipo_fornecedor: 'fornecedor' });
  await v.comando({});
  assert.equal(envios().length, 2);
  assert.equal(envios()[1].corpo.data.numero_evento, '62564');
  assert.equal(envios()[1].corpo.data.coluna_o, 'COTANDO C/ FORNECEDOR');
  assert.equal(envios()[1].corpo.data.canal, 'email');

  // 3) nada para: saudação/menu sem evento, envio que falhou, o mesmo evento+item+destinatário de novo
  const menu = await v.enviar('enviar_whatsapp', { destino: '31 00000-0009', mensagem: 'Bom dia! 1 - Comercial 2 - Financeiro' });
  assert.equal(menu.structuredContent.dot, undefined); // conversa comum: nem evento nem aviso
  const almoco = await v.enviar('enviar_email', { para: 'amigo@exemplo.test', assunto: 'Almoço', mensagem: 'Vamos almoçar? Evento 2026 do clube.' });
  assert.equal(almoco.structuredContent.dot, undefined);
  // cotação SEM número do evento: enviada, mas o ChatGPT fica sabendo que o Dot não foi avisado
  const semNumero = await v.enviar('enviar_email', { para: 'vendas@linde.test', assunto: 'Solicitação de cotação – Bateria tracionária', mensagem: 'Solicito cotação.' });
  assert.equal(semNumero.structuredContent.enviado, true);
  assert.match(semNumero.structuredContent.dot, /^ATENÇÃO: .*Dot NÃO foi avisado.*falta o numero_evento/);
  const doisNumeros = await v.enviar('enviar_email', { para: 'vendas@linde.test', assunto: 'Cotação Evento 111111 e Evento 222222', mensagem: 'x' });
  assert.match(doisNumeros.structuredContent.dot, /NÃO foi avisado.*2 números de evento/);
  const falha = await v.enviar('enviar_whatsapp', { destino: 'sem-whatsapp', mensagem: 'Cotação Evento 315105', numero_evento: '315105' });
  assert.equal(falha.isError, true);
  const repetido = await v.enviar('enviar_whatsapp', { destino: '31 00000-0009', mensagem: 'Conseguiu ver a cotação?', numero_evento: '315105', referencia_item: 'item 3 chapa', tipo_fornecedor: 'fabricante' });
  assert.match(repetido.structuredContent.dot, /já tinha sido avisado/);
  await v.comando({});
  assert.equal(envios().length, 2);

  // 4) campo inválido: erro ANTES de enviar
  const antes = (v.logs().match(/ENVIO_WA/g) || []).length;
  const ruim = await v.enviar('enviar_whatsapp', { destino: '31 00000-0009', mensagem: 'x', numero_evento: '315105', tipo_fornecedor: 'distribuidor' });
  assert.equal(ruim.isError, true);
  assert.equal((v.logs().match(/ENVIO_WA/g) || []).length, antes);
  assert.equal((await v.enviar('enviar_email', { para: 'a@b.test', assunto: 'x', mensagem: 'x', numero_evento: 'abc' })).isError, true);

  // 5) responder_email com os campos também avisa
  await v.enviar('responder_email', { id_original: '<x@fornecedor.test>', mensagem: 'Pode cotar o item 5?', numero_evento: '315105', referencia_item: 'Item 5', tipo_fornecedor: 'fornecedor' });
  await v.comando({});
  assert.equal(envios().length, 3);
  assert.equal(envios()[2].corpo.data.referencia_item, 'Item 5');

  // 6) reenvio: mesmo eventId; e a confirmação do Dot (só no endereço de leitura, idempotente)
  await v.comando({ reenviar: e1.corpo.data.id_envio });
  assert.equal(envios().at(-1).corpo.eventId, e1.corpo.eventId);
  const conf = await v.rpc('tools/call', { name: 'confirmar_processamento_cotacao', arguments: { id: e1.corpo.data.id_envio, resultado: 'preenchido', detalhe: 'linha 12' } });
  assert.equal(conf.result?.structuredContent?.situacao, 'ok', JSON.stringify(conf));
  const conf2 = await v.rpc('tools/call', { name: 'confirmar_processamento_cotacao', arguments: { id: e1.corpo.data.id_envio, resultado: 'preenchido' } });
  assert.equal(conf2.result.structuredContent.ja_confirmado, true);
  assert.equal((await v.rpc('tools/call', { name: 'confirmar_processamento_cotacao', arguments: { id: 'env_' + 'z'.repeat(26), resultado: 'preenchido' } })).result.structuredContent.situacao, 'nao_encontrado');
  assert.equal((await v.rpc('tools/call', { name: 'confirmar_processamento_cotacao', arguments: { id: e1.corpo.data.id_envio, resultado: 'apagar' } })).result.isError, true);
  assert.equal((await v.rpc('tools/call', { name: 'confirmar_processamento_cotacao', arguments: { id: e1.corpo.data.id_envio, resultado: 'preenchido' } }, v.envio)).error.code, -32602);

  // 7) quem assinou só "recebida" não recebe "enviada" (e vice-versa): nenhuma recebida chegou aqui
  assert.equal(dot.recebidos.filter((r) => r.corpo.name === 'vigia.cotacao.recebida').length, 0);
  assert.doesNotMatch(v.logs(), /FICTICIO|Solicito|whsec_|linha 12/);
});

test('fila e assinatura gravadas pela versão anterior continuam sendo entregues', async (t) => {
  const dot = await iniciarDot(t);
  const chaveLeitura = 'L'.repeat(32);
  const ambiente = await montarRaiz(t, async (dados) => {
    await writeFile(path.join(dados, 'gpt-segredo-leitura.txt'), chaveLeitura);
    const principal = crypto.createHash('sha256').update(chaveLeitura).digest('hex');
    await writeFile(path.join(dados, 'eventos-cotacao.json'), JSON.stringify({
      assinaturas: [{ id: 'sub_legado', principal, name: 'vigia.cotacao.recebida', arguments: { canal: 'todos' }, url: DESTINO, secret: SEGREDO,
        criadaEm: Date.now(), expiraEm: Date.now() + 86_400_000, renovarAntes: Date.now() + 3_600_000 }],
      cotacoes: { cot_legado00000000000000000000: { canal: 'email', eventos: ['999999'], recebidaEm: Date.now(), messageId: '<l@x.test>' } },
      fila: [{ eventId: 'evt_legado', sub: 'sub_legado', canal: 'email', idCotacao: 'cot_legado00000000000000000000', criadoEm: new Date().toISOString(), tentativas: 0, proxima: 0 }],
    }));
  });
  const v = await iniciarVigia(t, ambiente, dot);
  for (let i = 0; i < 100 && !dot.recebidos.length; i++) await esperar(20);
  assert.equal(dot.recebidos[0].corpo.eventId, 'evt_legado');
  assert.equal(dot.recebidos[0].corpo.name, 'vigia.cotacao.recebida');
  assert.deepEqual(dot.recebidos[0].corpo.data, { canal: 'email', id_cotacao: 'cot_legado00000000000000000000' });
  assert.ok(dot.recebidos[0].assinaturaOk);
  assert.equal((await v.rpc('events/list', {})).result.events.length, 5);
});

test('envio feito com a assinatura vencida fica guardado e vai ao Dot quando ele assina de novo (uma vez, mesmo id)', async (t) => {
  const dot = await iniciarDot(t);
  const v = await iniciarVigia(t, await montarRaiz(t), dot);
  const envios = () => dot.recebidos.filter((r) => r.corpo.name === 'vigia.cotacao.enviada');
  // sem assinatura de "enviada" (venceu): o envio sai, o aviso fica guardado e o ChatGPT é avisado disso
  const r = await v.enviar('enviar_email', { para: 'vendas@fornecedor.test', assunto: 'Solicitação de cotação – Evento 319442', mensagem: 'Segue pedido (FICTICIO).',
    numero_evento: '319442', referencia_item: 'Item 1', tipo_fornecedor: 'fornecedor', nome_fornecedor: 'Fornecedor Fictício' });
  assert.equal(r.structuredContent.enviado, true);
  assert.match(r.structuredContent.dot, /não está assinado.*guardado.*assinar de novo.*não reenvie/s);
  await v.comando({});
  assert.equal(envios().length, 0);
  // o Dot assina de novo: o aviso guardado é entregue, com os dados originais
  await v.rpc('events/subscribe', { ...assinatura, name: 'vigia.cotacao.enviada' });
  await v.comando({});
  assert.equal(envios().length, 1);
  const e = envios()[0];
  assert.equal(e.corpo.data.numero_evento, '319442');
  assert.equal(e.corpo.data.coluna_o, 'COTANDO C/ FORNECEDOR');
  assert.match(v.logs(), /1 cotação\(ões\) enviada\(s\) sem entrega → de novo na fila/);
  // renovação seguinte e o relógio da fila não entregam de novo o que já foi entregue
  await v.rpc('events/subscribe', { ...assinatura, name: 'vigia.cotacao.enviada' });
  await v.comando({});
  assert.equal(envios().length, 1);
  // nenhum e-mail a mais saiu
  assert.equal((v.logs().match(/ENVIO_EMAIL/g) || []).length, 1);
});

test('todo e-mail novo vira vigia.email.recebido (exceto automático), sem duplicar, e o guardado vai quando o Dot assina', async (t) => {
  const dot = await iniciarDot(t);
  const v = await iniciarVigia(t, await montarRaiz(t), dot);
  const emails = () => dot.recebidos.filter((r) => r.corpo.name === 'vigia.email.recebido');
  const id = (uid) => 'eml_' + Buffer.from(JSON.stringify(['INBOX', '111', uid])).toString('base64url');
  // antes da assinatura: fica guardado
  await v.comando({ msg: { canal: 'email', endereco: 'a@cliente.test', assunto: 'Pedido', texto: 'oi', messageId: '<e1@c.test>', idEmail: id(1), anexos: ['a.pdf'] } });
  assert.equal(emails().length, 0);
  await v.rpc('events/subscribe', { ...assinatura, name: 'vigia.email.recebido' });
  await v.comando({});
  assert.equal(emails().length, 1);
  assert.deepEqual(Object.keys(emails()[0].corpo.data).sort(), ['canal', 'id_email', 'recebido_em', 'tem_anexos']);
  assert.equal(emails()[0].corpo.data.id_email, id(1));
  assert.equal(emails()[0].corpo.data.tem_anexos, true);
  // novo e-mail: na hora; repetido e automático: nada
  await v.comando({ msg: { canal: 'email', endereco: 'b@cliente.test', assunto: 'Dúvida', texto: 'x', messageId: '<e2@c.test>', idEmail: id(2) } });
  await v.comando({ msg: { canal: 'email', endereco: 'b@cliente.test', assunto: 'Dúvida', texto: 'x', messageId: '<e2@c.test>', idEmail: id(2) } });
  await v.comando({ msg: { canal: 'email', endereco: 'news@loja.test', assunto: 'Promo', texto: 'x', messageId: '<n@l.test>', idEmail: id(3), automatico: true } });
  await v.comando({ msg: { canal: 'whatsapp', jid: '5531000000002@s.whatsapp.net', texto: 'oi', msgIds: ['W1'] } });
  await v.comando({});
  assert.deepEqual(emails().map((e) => e.corpo.data.id_email), [id(1), id(2)]);
  assert.doesNotMatch(v.logs(), /whsec_/);
});
