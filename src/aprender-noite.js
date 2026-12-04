// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Aprendizado da noite: uma vez por dia (23h), a IA lê as conversas do dia com o Vigia e guarda na memória
// até 5 fatos duradouros ("o Gisele é o técnico da AMS", "a Ana faz aniversário em 12/05").
// Os fatos aprendidos ficam marcados (auto) e aparecem nas Configurações para conferir ou apagar.
import fs from 'node:fs';
import path from 'node:path';
import { DADOS } from './config.js';
import * as mem from './memoria.js';

const ARQ = path.join(DADOS, 'ultimo-aprendizado.txt');
const HORA = Number(process.env.APRENDER_HORA || 23);
const MAX = 5;

const SISTEMA = `Você organiza a memória de um assistente pessoal. Leia as conversas do dia entre o dono ("eu") e o assistente ("vigia").
Liste SOMENTE fatos duradouros e úteis no futuro sobre o dono, pessoas, empresas, clientes, fornecedores ou preferências
(quem é quem, apelidos, relações, datas importantes, como ele gosta das coisas). Ignore: perguntas de momento, clima, placar,
horas, pedidos de mensagem já feitos, qualquer senha, chave, token, número de cartão ou documento.
Responda uma linha por fato, frase curta e completa em português, sem marcadores. Máximo ${MAX}. Se não houver nada, responda: NADA`;

/** aprende com as conversas desde "desdeMs"; → fatos novos guardados */
export async function aprenderAgora({ desdeMs = Date.now() - 86_400_000, perguntar, log = () => {} } = {}) {
  const turnos = mem.conversasDesde(desdeMs);
  if (turnos.filter((t) => t.quem === 'eu').length < 2) return [];
  const texto = turnos.map((t) => `${t.quem}: ${t.texto}`).join('\n').slice(-12_000);
  const ask = perguntar || (await import('./assistente.js')).perguntarIA;
  const r = await ask(SISTEMA, texto, { log });
  if (!r || /^\W*nada\W*$/i.test(r.trim())) return [];
  const ja = new Set(mem.fatos().map((f) => f.texto.toLowerCase()));
  const novos = [];
  for (const linha of r.split('\n').map((l) => l.replace(/^\s*[-•*\d.)]+\s*/, '').trim()).filter(Boolean).slice(0, MAX)) {
    if (ja.has(linha.toLowerCase()) || /^nada\b/i.test(linha)) continue;
    const f = mem.lembrarFato(linha, { auto: true });
    if (f) novos.push(f);
  }
  return novos;
}

/** agenda: confere a cada 10 min; roda uma vez por dia depois das 23h */
export function iniciarAprendizado(log = () => {}) {
  const tick = async () => {
    const hoje = new Date().toLocaleDateString('pt-BR');
    if (new Date().getHours() < HORA) return;
    let ultimo = ''; try { ultimo = fs.readFileSync(ARQ, 'utf8').trim(); } catch {}
    if (ultimo === hoje) return;
    fs.writeFileSync(ARQ, hoje);
    try {
      const novos = await aprenderAgora({ log });
      log(novos.length ? `memória: aprendi ${novos.length} fato(s) hoje: ${novos.join(' | ')}` : 'memória: nada novo para aprender hoje');
    } catch (err) { log(`memória: aprendizado da noite falhou: ${err.message}`); }
  };
  setInterval(tick, 10 * 60_000).unref?.();
  setTimeout(tick, 60_000).unref?.();
}
