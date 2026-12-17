// Vigia · Fase 1 · Normalização PURA de número de telefone para o WhatsApp (sem rede, sem estado).
//
// Regras:
//  - Com "+" no começo: número INTERNACIONAL explícito (E.164). Nunca recebe o "55" por conta própria.
//    Formato malformado é RECUSADO, não reinterpretado: "+" só no início; só dígitos e separadores (espaço ( ) . -);
//    primeiro dígito 1–9; 8 a 15 dígitos; "+1" (NANP) exige 11 dígitos; "+55" exige 12 ou 13 dígitos, DDD sem zero
//    e, com 13 dígitos, o 9 do celular na posição certa.
//  - Sem "+": comportamento brasileiro de sempre (leniente com texto/separadores): ignora o que não é dígito, exige >= 10 dígitos,
//    remove zeros à esquerda (0 de tronco), 10/11 dígitos ganham "55". Novidade só de segurança: mais de 15 dígitos é recusado.
//  - Nono dígito brasileiro (apenas números 55…): 13 dígitos também tenta sem o 9; 12 dígitos também tenta com o 9.
//    Para número estrangeiro só há um candidato.
// Não valida plano de numeração de outros países (não há tabela de códigos); quem confirma a existência é o WhatsApp.
const MAX_DIGITOS = 15; // E.164
const SEPARADORES_OK = /^[\s().-]*\d[\d\s().-]*$/;

const recusa = (motivo) => Object.freeze({ ok: false, motivo });

function montar(numero, explicito) {
  const candidatos = [numero];
  if (numero.startsWith('55') && numero.length === 13) candidatos.push(numero.slice(0, 4) + numero.slice(5)); // sem o 9 extra
  if (numero.startsWith('55') && numero.length === 12) candidatos.push(numero.slice(0, 4) + '9' + numero.slice(4)); // com o 9 extra
  return Object.freeze({ ok: true, numero, candidatos: Object.freeze(candidatos), explicito });
}

function internacional(resto) {
  if (!SEPARADORES_OK.test(resto)) return recusa('formato internacional inválido: só dígitos e separadores após o "+"');
  const d = resto.replace(/\D/g, '');
  if (d[0] === '0') return recusa('código de país não pode começar com 0');
  if (d.length < 8 || d.length > MAX_DIGITOS) return recusa('número internacional deve ter de 8 a 15 dígitos');
  if (d.startsWith('1') && d.length !== 11) return recusa('número +1 (EUA/Canadá) deve ter 11 dígitos');
  if (d.startsWith('55')) {
    if (d.length !== 12 && d.length !== 13) return recusa('número +55 deve ter 12 ou 13 dígitos');
    if (d[2] === '0') return recusa('DDD brasileiro não começa com 0');
    if (d.length === 13 && d[4] !== '9') return recusa('celular brasileiro de 9 dígitos começa com 9');
  }
  return montar(d, true);
}

function legado(bruto) {
  let d = bruto.replace(/\D/g, '');
  if (d.length < 10) return recusa('número curto demais');
  if (d.startsWith('0')) d = d.replace(/^0+/, '');
  if (d.length < 10) return recusa('número curto demais');
  if (d.length === 10 || d.length === 11) d = `55${d}`; // número brasileiro sem o código do país
  if (d.length > MAX_DIGITOS) return recusa('número longo demais (máximo 15 dígitos)');
  return montar(d, false);
}

/**
 * Texto livre → { ok:true, numero, candidatos[], explicito } ou { ok:false, motivo }.
 * `numero` é só dígitos (sem "+"), pronto para `onWhatsApp`; `candidatos` na ordem de tentativa.
 */
export function normalizarNumeroWhatsApp(entrada) {
  const bruto = String(entrada ?? '').trim();
  if (bruto.startsWith('+')) return internacional(bruto.slice(1));
  if (bruto.includes('+')) return recusa('o "+" só é aceito no começo do número');
  return legado(bruto);
}
