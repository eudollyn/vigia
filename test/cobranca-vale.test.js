// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Cobrança das cotações perto de vencer na Vale, com dados FICTÍCIOS: pedido de prazos ao Dot, prazos devolvidos,
// escolha do que vence em até 2 dias, frase falada, autorização ("cobra") → evento vigia.cotacao.cobrar, e o resultado
// da cobrança sem apagar a confirmação da coluna O. Nada sai do PC: o "Dot" é um transporte falso deste teste.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('cobrança Vale: prazos do Dot, aviso, "cobra" e resultado', async (t) => {
  const raiz = await mkdtemp(path.join(tmpdir(), 'vigia-cobranca-'));
  t.after(() => rm(raiz, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const src = path.join(raiz, 'src'), dados = path.join(raiz, 'dados');
  await mkdir(src); await mkdir(dados);
  await writeFile(path.join(raiz, 'package.json'), '{"type":"module"}');
  await symlink(path.join(RAIZ_REPO, 'node_modules'), path.join(raiz, 'node_modules'), 'junction');
  for (const nome of ['config.js', 'eventos-cotacao.js', 'cotacoes-voz.js', 'cobranca-vale.js', 'regras-ams.js', 'rotas-voz.js']) await cp(path.join(RAIZ_REPO, 'src', nome), path.join(src, nome));
  await writeFile(path.join(src, 'avisos.js'), 'export const log = () => {}, dizer = async () => {}, naFila = async (f) => f(), notificar = () => {};');

  const DIA = 86_400_000, antes = Date.now() - 2 * DIA;
  const iso = (ms) => new Date(ms - 3 * 3_600_000).toISOString().slice(0, 19) + '-03:00';
  const envio = (id, canal, dest, ev, nome, extra = {}) => ({ item: 'itm_' + id, enviadoEm: antes, entregueEm: antes, confirmacao: { resultado: 'preenchido', em: iso(antes) },
    data: { id_envio: id, canal, destinatario: dest, data_hora: iso(antes), numero_evento: ev, referencia_item: 'ITEM FICTICIO', tipo_fornecedor: 'fornecedor', nome_fornecedor: nome, coluna_o: 'COTANDO C/ FORNECEDOR' }, ...extra });
  const A = 'env_AAAAAAAAAAAAAAAAAAAAAAAAAA', B = 'env_BBBBBBBBBBBBBBBBBBBBBBBBBB', C = 'env_CCCCCCCCCCCCCCCCCCCCCCCCCC', D = 'env_DDDDDDDDDDDDDDDDDDDDDDDDDD';
  await writeFile(path.join(dados, 'eventos-cotacao.json'), JSON.stringify({
    envios: {
      [A]: envio(A, 'email', 'vendas@ficticio-a.test', '900101', 'Fornecedor A', { assunto: 'Solicitação de cotação – Evento 900101' }),
      [B]: envio(B, 'whatsapp', '+5531000000001', '900101', 'Fornecedor B'),
      [C]: envio(C, 'email', 'vendas@ficticio-c.test', '900202', 'Fornecedor C'),   // evento encerrado: não cobra
      [D]: envio(D, 'email', 'vendas@ficticio-d.test', '900303', 'Fornecedor D'),   // vence daqui a 9 dias: não cobra
    },
    cotacoes: {}, emails: {}, fila: [], assinaturas: [],
  }));

  await writeFile(path.join(raiz, 'cenario.js'), `
    import * as E from './src/eventos-cotacao.js';
    import * as V from './src/cobranca-vale.js';
    import { classificarFala } from './src/rotas-voz.js';
    const recebidos = [];
    E.definirPrincipal('chave-de-leitura-ficticia');
    E._definirTransporte(async (url, corpo) => { const j = JSON.parse(corpo);
      if (j.type === 'verification') return { status: 200, texto: JSON.stringify({ challenge: j.challenge }) };
      recebidos.push(j); return { status: 200, texto: '' }; });
    const SEG = 'whsec_' + Buffer.from('segredo-ficticio-de-teste-32-bytes!!').toString('base64');
    for (const name of [E.EVENTO_PRAZOS, E.EVENTO_COBRAR]) await E.assinar({ name, arguments: {}, delivery: { mode: 'webhook', url: 'https://dot.exemplo.test/w', secret: SEG } });
    const out = { eventos: E.listarEventos().events.map((e) => e.name) };
    // 1) de manhã: pede os prazos
    const manha = new Date(); manha.setUTCHours(11, 0, 0, 0); // 08:00 em São Paulo
    await V.ciclo(manha); await E.processarFila();
    out.pedido = recebidos.find((r) => r.name === E.EVENTO_PRAZOS)?.data;
    // 2) o Dot devolve os prazos
    const hoje = V.hojeSP(), mais = (n) => new Date(Date.parse(hoje + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
    out.prazos = E.definirPrazos([{ numero_evento: '900101', prazo: mais(1) }, { numero_evento: '900202', encerrado: true }, { numero_evento: '900303', prazo: mais(9) }, { numero_evento: 'abc' }]);
    // 3) o que vence: só o 900101 (A e B)
    const itens = await V.vencendo();
    out.vencendo = itens.map((x) => x.fornecedor + ':' + x.evento + ':' + x.dias);
    out.frase = V.fraseAviso(itens);
    // 4) "cobra" → evento para o Dot
    out.rotas = ['pode cobrar', 'cobra', 'cobra todos', 'cobra o evento 300123', 'cobra ai sim'].map((s) => classificarFala(s, { chamou: true }));
    out.fraseAutorizar = V.autorizar(itens); await E.processarFila();
    out.cobrar = recebidos.find((r) => r.name === E.EVENTO_COBRAR)?.data;
    out.depois = (await V.vencendo()).length; // já cobrado: não oferece de novo hoje
    // 5) resultado da cobrança não apaga a confirmação da coluna O
    out.conf = E.confirmarProcessamento('${A}', 'cobranca_enviada', 'ok');
    const fs = await import('node:fs');
    const salvo = JSON.parse(fs.readFileSync('./dados/eventos-cotacao.json', 'utf8')).envios['${A}'];
    out.colunaO = salvo.confirmacao.resultado; out.cobranca = salvo.cobranca.resultado;
    console.log(JSON.stringify(out));
  `);
  const r = spawnSync(process.execPath, ['cenario.js'], { cwd: raiz, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').at(-1));

  assert.ok(o.eventos.includes('vigia.cotacao.conferir_prazos') && o.eventos.includes('vigia.cotacao.cobrar'));
  assert.deepEqual(o.pedido.eventos.map((e) => e.numero_evento).sort(), ['900101', '900202', '900303']);
  assert.deepEqual(o.pedido.eventos.find((e) => e.numero_evento === '900101').fornecedores_sem_resposta.sort(), ['Fornecedor A', 'Fornecedor B']);
  assert.deepEqual(o.prazos.aceitos, ['900101', '900202', '900303']);
  assert.deepEqual(o.prazos.recusados, ['abc']);
  assert.deepEqual(o.vencendo.sort(), ['Fornecedor A:900101:1', 'Fornecedor B:900101:1']);
  assert.match(o.frase, /vence amanhã, faltam Fornecedor A e Fornecedor B/);
  assert.match(o.frase, /Diga: cobra\.$/);
  assert.deepEqual(o.rotas, ['cobrar', 'cobrar', 'cobrar', 'cobrar', 'cobrar']);
  assert.match(o.fraseAutorizar, /cobrar 2 fornecedores/);
  assert.equal(o.cobrar.itens.length, 2);
  const a = o.cobrar.itens.find((x) => x.canal === 'email');
  assert.equal(a.assunto_original, 'Solicitação de cotação – Evento 900101');
  assert.equal(a.numero_evento, '900101');
  assert.match(a.prazo, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(o.cobrar.itens.find((x) => x.canal === 'whatsapp').assunto_original, null);
  assert.equal(o.depois, 0);
  assert.equal(o.conf.situacao, 'ok');
  assert.equal(o.colunaO, 'preenchido');
  assert.equal(o.cobranca, 'cobranca_enviada');
});
