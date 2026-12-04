// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026
// Resposta de cotação SEM o número do evento (dados FICTÍCIOS): correlação pelo remetente (inclusive quando o WhatsApp
// entrega pelo LID), desempate por referência, ambiguidade sinalizada ao Dot, anexos em mensagens separadas, e-mail,
// persistência sem assinatura, reenvio e nada de aviso duplicado. Nada sai do PC: o webhook vai para um transporte falso.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEGREDO = 'whsec_' + Buffer.from('segredo-ficticio-de-teste-32-bytes!!').toString('base64');
const FONE = '5531900001111', LID = '99887766554433@lid';

async function montar(t) {
  const raiz = await mkdtemp(path.join(tmpdir(), 'vigia-correlacao-'));
  t.after(() => rm(raiz, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  await mkdir(path.join(raiz, 'src')); await mkdir(path.join(raiz, 'dados'));
  await writeFile(path.join(raiz, 'package.json'), '{"type":"module"}');
  await symlink(path.join(RAIZ_REPO, 'node_modules'), path.join(raiz, 'node_modules'), 'junction');
  for (const n of ['config.js', 'eventos-cotacao.js']) await cp(path.join(RAIZ_REPO, 'src', n), path.join(raiz, 'src', n));
  await writeFile(path.join(raiz, 'src', 'avisos.js'), 'export const logs = []; export const log = (m) => logs.push(m);');
  const ev = await import(pathToFileURL(path.join(raiz, 'src', 'eventos-cotacao.js')).href);
  const { logs } = await import(pathToFileURL(path.join(raiz, 'src', 'avisos.js')).href);
  const entregas = [];
  const dot = { status: 200 };
  ev._definirTransporte(async (url, corpo) => {
    const j = JSON.parse(corpo);
    if (j.type === 'verification') return { status: 200, texto: JSON.stringify({ challenge: j.challenge }) };
    entregas.push(j);
    return { status: dot.status, texto: '' };
  });
  ev.definirPrincipal('chave-de-leitura-ficticia');
  return { ev, logs, entregas, dot };
}
const assinar = (ev, name) => ev.assinar({ name, arguments: { canal: 'todos' }, delivery: { mode: 'webhook', url: 'https://dot.exemplo.test/hook', secret: SEGREDO } });
const enviar = (ev, numero, ref, id, destinatario = '+' + FONE, canal = 'whatsapp') => ev.cotacaoEnviada({ canal, destinatario, idsProvedor: [id],
  texto: `Solicito cotação referente ao evento ${numero}.`, campos: ev.lerCamposCotacao({ numero_evento: numero, referencia_item: ref, tipo_fornecedor: 'fabricante', nome_fornecedor: 'Bombas Fictícias' }) });

// banco de WhatsApp falso: o fornecedor responde pelo LID, que o banco sabe ser o mesmo número
function bancoFalso(linhas = {}) {
  return {
    canonico: (j) => (j === LID ? FONE + '@s.whatsapp.net' : j),
    idsDe: (c) => (c === FONE + '@s.whatsapp.net' ? [c, LID] : [c]),
    consultar: () => ({ linhas: [] }),
    db: { prepare: () => ({ all: (...ids) => ids.filter((i) => linhas[i]).map((i) => ({ conversa: FONE + '@s.whatsapp.net', jid_original: LID, jid_alternativo: FONE + '@s.whatsapp.net', ...linhas[i] })) }) },
  };
}
const respostaWa = (ids, texto) => ({ canal: 'whatsapp', jid: LID, de: 'Comercial Fictício', texto, msgIds: ids });
const recebidas = (entregas) => entregas.filter((e) => e.name === 'vigia.cotacao.recebida');

test('resposta sem número do evento, chegando pelo LID, é correlacionada ao envio e avisa o Dot uma vez só', async (t) => {
  const { ev, logs, entregas } = await montar(t);
  await assinar(ev, 'vigia.cotacao.recebida'); await assinar(ev, 'vigia.cotacao.enviada');
  enviar(ev, '300123', 'E044D21', 'WA-1');
  const id = await ev.cotacaoRecebida(respostaWa(['R1', 'R2'], 'Boa tarde!\nE044 - R$ 698,90 Imediato, IPI 0%, FOB, à vista (FICTICIO)'), { banco: bancoFalso() });
  assert.match(id, /^cot_/);
  await ev.processarFila();
  const r = recebidas(entregas);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].data, { canal: 'whatsapp', id_cotacao: id });
  assert(logs.some((l) => /correlação WhatsApp → evento 300123 \(remetente/.test(l)), logs.join('\n'));
  assert(logs.some((l) => new RegExp(`vigia.cotacao.recebida ${id} entregue`).test(l)));
  // a mesma mensagem de novo (reinício/recuperação, outro lote): nada
  assert.equal(await ev.cotacaoRecebida(respostaWa(['R2', 'R1'], 'E044'), { banco: bancoFalso() }), null);
  assert.equal(await ev.cotacaoRecebida(respostaWa(['R1'], 'E044'), { banco: bancoFalso() }), null);
  await ev.processarFila();
  assert.equal(recebidas(entregas).length, 1);
  // Dot confirma; contato sem envio registrado (conversa pessoal) não vira cotação
  assert.equal(ev.confirmarProcessamento(id, 'preenchido').situacao, 'ok');
  assert.equal(ev.classificar({ canal: 'whatsapp', jid: '5531900002222@s.whatsapp.net', texto: 'oi', msgIds: ['X'] }, bancoFalso()), null);
});

test('vários eventos pendentes com o mesmo fornecedor: referência desempata; sem pista, vai ao Dot pedindo validação', async (t) => {
  const { ev, entregas } = await montar(t);
  await assinar(ev, 'vigia.cotacao.recebida');
  enviar(ev, '300123', 'E044D21', 'WA-1');
  enviar(ev, '316700', 'F210A99', 'WA-2');
  const b = bancoFalso();
  const certo = await ev.cotacaoRecebida(respostaWa(['A1'], 'F210 sai por R$ 50,00 (FICTICIO)'), { banco: b });
  const ambigua = await ev.cotacaoRecebida({ ...respostaWa(['B1'], 'Segue o valor: R$ 10,00 (FICTICIO)'), jid: FONE + '@s.whatsapp.net' }, { banco: b });
  // os dois chegaram na mesma conversa; a ambígua não pode ser juntada à já resolvida para outro evento? Pode (validação pendente) -> conferimos o registro
  await ev.processarFila();
  const est = recebidas(entregas);
  assert.equal(est[0].data.id_cotacao, certo);
  const ferramenta = ev.ferramentaCotacao({ banco: () => null }, () => ({}));
  const leitura = await ferramenta.run({ id_cotacao: certo, incluir_anexos: false });
  assert.deepEqual(leitura.eventos_ams, ['316700']);
  assert.equal(leitura.correlacao.metodo, 'referencia_item');
  assert.equal(ambigua, certo, 'mensagem seguinte da mesma conversa, sem pista, entra como complemento da cotação aberta');
  // conversa nova (outro dia, cotação anterior confirmada): sem pista nenhuma -> todos os eventos e validacao_necessaria
  ev.confirmarProcessamento(certo, 'preenchido');
  const nova = await ev.cotacaoRecebida(respostaWa(['C1'], 'Valor atualizado: R$ 12,00 (FICTICIO)'), { banco: b });
  await ev.processarFila();
  const aviso = recebidas(entregas).find((e) => e.data.id_cotacao === nova);
  assert.equal(aviso.data.validacao_necessaria, true);
  assert.deepEqual(aviso.data.eventos_possiveis.sort(), ['300123', '316700']);
  const l2 = await ferramenta.run({ id_cotacao: nova, incluir_anexos: false });
  assert.equal(l2.validacao_necessaria, true);
  assert.equal(l2.correlacao.candidatos.length, 2);
});

test('anexos em mensagens separadas (texto, depois PDF e foto) viram uma cotação só, com todas as mensagens', async (t) => {
  const { ev, entregas } = await montar(t);
  await assinar(ev, 'vigia.cotacao.recebida');
  enviar(ev, '300123', 'E044D21', 'WA-1');
  const b = bancoFalso();
  const id = await ev.cotacaoRecebida(respostaWa(['T1'], 'Boa tarde, segue proposta'), { banco: b });
  assert.equal(await ev.cotacaoRecebida(respostaWa(['D1'], '[documento] proposta-E044.pdf'), { banco: b }), id);
  assert.equal(await ev.cotacaoRecebida(respostaWa(['I1'], '[foto]'), { banco: b }), id);
  await ev.processarFila();
  assert.equal(recebidas(entregas).length, 1);
  // o obter_cotacao lê as três mensagens (o banco falso devolve as linhas pedidas)
  let pedidas = [];
  const fonte = { banco: () => ({ db: { prepare: () => ({ all: (...ids) => { pedidas = ids; return []; } }) } }) };
  await ev.ferramentaCotacao(fonte, () => ({})).run({ id_cotacao: id });
  assert.deepEqual(pedidas.sort(), ['D1', 'I1', 'T1']);
  // número do evento só na mensagem citada (resposta "em cima" do pedido) também conta
  const c = ev.classificar(respostaWa(['Q1'], 'ok, segue'), bancoFalso({ Q1: { citada_texto: 'Solicito cotação referente ao evento 300123.' } }));
  assert.equal(c.correlacao.metodo, 'numero_no_texto');
});

test('e-mail sem número do evento: correlaciona pelo endereço; sem Dot assinado guarda e entrega depois; falha reenvia sem duplicar', async (t) => {
  const { ev, entregas, dot } = await montar(t);
  enviar(ev, '300123', 'E044D21', '<env-1@ams.test>', 'Vendas <vendas@fornecedor.test>', 'email');
  const msg = { canal: 'email', endereco: 'Vendas@Fornecedor.test', de: 'Vendas', assunto: 'RE: Solicitação de cotação', texto: 'Segue proposta (FICTICIO)', anexos: ['proposta.pdf'], messageId: '<r1@fornecedor.test>' };
  const id = await ev.cotacaoRecebida(msg);
  assert.match(id, /^cot_/);
  assert.equal(recebidas(entregas).length, 0, 'sem assinatura: só guarda');
  dot.status = 503;
  await assinar(ev, 'vigia.cotacao.recebida'); // assinar já põe as pendentes na fila
  await ev.processarFila();
  assert.equal(recebidas(entregas).length, 1, 'tentou entregar');
  const s1 = recebidas(entregas)[0];
  dot.status = 200;
  // próxima tentativa (sem esperar o relógio): mesmo eventId
  const { readFile } = await import('node:fs/promises');
  assert.equal(await ev.cotacaoRecebida(msg), null, 'mesmo Message-ID não gera outra cotação');
  ev.entregarPendentes();
  await ev.reenviar(id);
  const todas = recebidas(entregas);
  assert(todas.every((e) => e.eventId === s1.eventId), 'reenvio usa o mesmo eventId (o Dot descarta repetido)');
  assert.equal(new Set(todas.map((e) => e.data.id_cotacao)).size, 1);
  void readFile;
});
