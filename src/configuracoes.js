// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Aba "Configurações" da página: lê e grava o .env (só as chaves desta lista), mostra o limite de envios e a memória.
// Chaves secretas nunca voltam para a página: aparece só se estão preenchidas. O que vale na hora é aplicado na hora;
// o resto vale no próximo início do Vigia (a página avisa).
import fs from 'node:fs';
import path from 'node:path';
import { RAIZ, config } from './config.js';
import { log } from './avisos.js';

const ENV = path.join(RAIZ, '.env');
export const CAMPOS = [
  { grupo: 'Inteligência', chave: 'GEMINI_API_KEY', rotulo: 'Chave do Gemini (Google AI Studio)', segredo: true },
  { grupo: 'Inteligência', chave: 'GROQ_API_KEY', rotulo: 'Chave do Groq (grátis, reserva) · console.groq.com', segredo: true },
  { grupo: 'Inteligência', chave: 'OPENROUTER_API_KEY', rotulo: 'Chave do OpenRouter (grátis, reserva) · openrouter.ai', segredo: true },
  { grupo: 'Inteligência', chave: 'NVIDIA_API_KEY', rotulo: 'Chave da NVIDIA (Nemotron, grátis para testar) · build.nvidia.com', segredo: true },
  { grupo: 'Inteligência', chave: 'NVIDIA_MODELO', rotulo: 'Modelo da NVIDIA', padrao: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  { grupo: 'Inteligência', chave: 'IA_ORDEM', rotulo: 'Ordem das IAs na conversa', padrao: 'gemini,groq,openrouter' },
  { grupo: 'Inteligência', chave: 'MEMORIA_PASTA', rotulo: 'Pasta da memória (vazio = dados/memoria; pode ser um drive na nuvem)', padrao: '' },
  { grupo: 'Voz', chave: 'VOZ_MOTOR', rotulo: 'Motor da voz', opcoes: ['microsoft', 'google', 'windows'] },
  { grupo: 'Voz', chave: 'VOZ_MICROSOFT', rotulo: 'Voz Microsoft', opcoes: ['pt-BR-FranciscaNeural', 'pt-BR-ThalitaMultilingualNeural', 'pt-BR-AntonioNeural'] },
  { grupo: 'Voz', chave: 'VOZ_GOOGLE', rotulo: 'Voz Google', opcoes: ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Charon', 'Puck', 'Orus', 'Fenrir'] },
  { grupo: 'Voz', chave: 'VOZ_MICROSOFT_VELOCIDADE', rotulo: 'Velocidade da voz Microsoft (ex.: +5%)', padrao: '+5%' },
  { grupo: 'Voz', chave: 'SILENCIO', rotulo: 'Horário sem voz (ex.: 22-7)' },
  { grupo: 'Voz', chave: 'SAUDACAO_NOME', rotulo: 'Como o Vigia te chama', padrao: '' },
  { grupo: 'Atalhos', chave: 'ATALHO_CONVERSAR', rotulo: 'Tecla para conversar com o Vigia', padrao: 'PageUp' },
  { grupo: 'Atalhos', chave: 'ATALHO_CANCELAR', rotulo: 'Tecla para cortar a fala', padrao: 'PageDown' },
  { grupo: 'Avisos', chave: 'BAIXA_PRIORIDADE', rotulo: 'Só no resumo (nomes separados por vírgula)' },
  { grupo: 'Avisos', chave: 'SEMPRE_AVISAR', rotulo: 'Sempre avisar, mesmo silenciado no WhatsApp (nomes separados por vírgula)' },
  { grupo: 'Avisos', chave: 'PRIORIDADE', rotulo: 'Prioridade: nunca vão para o resumo e vêm primeiro no bom dia (nomes separados por vírgula)' },
  { grupo: 'Avisos', chave: 'PRIVADOS', rotulo: 'Contatos privados (não lê o conteúdo)' },
  { grupo: 'Avisos', chave: 'AGRUPAR_SEGUNDOS', rotulo: 'Segundos esperando a pessoa parar de digitar antes de avisar', padrao: '3' },
  { grupo: 'Avisos', chave: 'LEMBRAR_PENDENCIAS', rotulo: 'Horas para avisar quem espera resposta, em dias úteis (ex.: 11,16; 0 desliga)', padrao: '11,16' },
  { grupo: 'Inteligência', chave: 'ASSISTENTE_FERRAMENTAS', rotulo: 'Assistente usa as funções do Vigia: busca, lembretes, música, preparar mensagem (1 liga, 0 desliga)', padrao: '1', opcoes: ['1', '0'] },
  { grupo: 'Avisos', chave: 'RESUMO_BAIXA_MIN', rotulo: 'Resumo de grupos a cada (minutos)' },
  { grupo: 'Página', chave: 'PAGINA_REDE', rotulo: 'Acesso pela rede (notebook, tablet). (padrão) = só este PC, o mais seguro. "https" = outros aparelhos da rede, com criptografia e certificado próprio (o navegador avisa na 1ª vez). "http" = SEM criptografia: qualquer pessoa no mesmo Wi-Fi pode ver e ouvir o que passa pela página; evite. Vale depois de reiniciar o Vigia.', opcoes: ['https', 'http'] },
  { grupo: 'Página', chave: 'PAGINA_HTTPS_PORTA', rotulo: 'Porta do HTTPS na rede', padrao: '8766' },
  { grupo: 'Página', chave: 'PAGINA_SESSAO_DIAS', rotulo: 'Dias que um aparelho fica conectado depois de abrir o link', padrao: '30' },
  { grupo: 'Página', chave: 'PAGINA_LINK_MINUTOS', rotulo: 'Minutos que o link de uso único vale', padrao: '60' },
  { grupo: 'Envios', chave: 'LIMITE_ENVIOS_HORA', rotulo: 'Limite de envios por hora (ChatGPT)', padrao: '30', naHora: true },
];
const PERMITIDAS = new Set(CAMPOS.map((c) => c.chave));

function lerEnv() {
  const valores = {};
  try {
    for (const l of fs.readFileSync(ENV, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(l);
      if (!m) continue;
      const q = /^(["'])(.*)\1\s*(?:#.*)?$/.exec(m[2]);
      valores[m[1]] = q ? q[2] : m[2].replace(/\s+#.*$/, '').trim();
    }
  } catch {}
  return valores;
}

export function lerConfiguracoes() {
  const v = lerEnv();
  return CAMPOS.map((c) => ({ ...c, valor: c.segredo ? '' : (v[c.chave] ?? process.env[c.chave] ?? ''), preenchido: Boolean(v[c.chave] || process.env[c.chave]) }));
}

/** { CHAVE: valor } → grava no .env; segredo vazio = mantém o atual. Devolve as chaves alteradas. */
export function gravarConfiguracoes(novos) {
  let texto = ''; try { texto = fs.readFileSync(ENV, 'utf8'); } catch {}
  const linhas = texto.split(/\r?\n/);
  const alteradas = [];
  for (const [chave, bruto] of Object.entries(novos || {})) {
    if (!PERMITIDAS.has(chave)) continue;
    const campo = CAMPOS.find((c) => c.chave === chave);
    const valor = String(bruto ?? '').replace(/[\r\n"]/g, '').trim().slice(0, 500);
    if (campo.segredo && !valor) continue;
    const i = linhas.findIndex((l) => new RegExp(`^\\s*${chave}\\s*=`).test(l));
    // campo vazio = usar o padrão: tira a linha do .env (gravar "" desligava os atalhos)
    if (!valor) {
      if (i < 0) continue;
      linhas.splice(i, 1); delete process.env[chave]; alteradas.push(chave); continue;
    }
    const linha = `${chave}="${valor}"`;
    if (i >= 0) { if (linhas[i] === linha) continue; linhas[i] = linha; } else linhas.push(linha);
    process.env[chave] = valor;
    alteradas.push(chave);
  }
  if (alteradas.length) {
    fs.copyFileSync(ENV, ENV + '.antes-config.bak');
    fs.writeFileSync(ENV, linhas.join('\r\n'));
    log(`configurações: alteradas ${alteradas.join(', ')} (valores não registrados)`);
    if (alteradas.includes('LIMITE_ENVIOS_HORA')) {
      import('./conector-gpt.js').then((g) => g.definirLimiteEnvios(novos.LIMITE_ENVIOS_HORA)).catch(() => {});
    }
    if (alteradas.includes('GEMINI_API_KEY')) config.geminiChave = process.env.GEMINI_API_KEY;
  }
  return alteradas;
}
