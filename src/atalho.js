// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
// Atalho de teclado global (padrão Page Down) para cortar a fala do Vigia na hora, em qualquer janela.
// Faz o mesmo que dizer "cancela": para a fala no PC e na página aberta no notebook e descarta o que estava na fila.
// Sem dependências: um PowerShell pequeno (scripts/atalho-cancelar.ps1) registra a tecla no Windows e avisa por stdout.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { RAIZ } from './config.js';

const MOD = { ctrl: 0x2, control: 0x2, alt: 0x1, shift: 0x4, win: 0x8 };
const MOD_NOREPEAT = 0x4000; // segurar a tecla não dispara várias vezes
const NOMES = {
  espaco: 0x20, space: 0x20, pause: 0x13, pausa: 0x13, esc: 0x1b, escape: 0x1b, enter: 0x0d, tab: 0x09,
  insert: 0x2d, ins: 0x2d, delete: 0x2e, del: 0x2e, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, pgup: 0x21, pgdn: 0x22,
  scrolllock: 0x91, '.': 0xbe, ',': 0xbc, '-': 0xbd, '=': 0xbb,
};
// teclas que podem ser o atalho SOZINHAS (pouco usadas): Page Up/Down, Pause, Scroll Lock, Insert e F1–F24.
// Letra, número, espaço, Enter, Esc etc. precisam de Ctrl/Alt/Shift/Win, senão atrapalhariam o uso normal do PC.
const SOZINHA = new Set([0x21, 0x22, 0x13, 0x91, 0x2d]);
const podeSozinha = (vk) => SOZINHA.has(vk) || (vk >= 0x70 && vk <= 0x87);

/** "PageDown", "Ctrl+Alt+End" → { mods, vk, texto } (códigos do RegisterHotKey), ou null se vazio/0/inválido. */
export function lerAtalho(txt) {
  const s = String(txt ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, '');
  if (!s || s === '0' || s === 'nao' || s === 'off') return null;
  const partes = s.split('+').filter(Boolean);
  let mods = 0, vk = 0;
  for (const p of partes) {
    if (MOD[p]) { mods |= MOD[p]; continue; }
    if (vk) return null; // duas teclas comuns
    if (NOMES[p]) vk = NOMES[p];
    else if (/^[a-z0-9]$/.test(p)) vk = p.toUpperCase().charCodeAt(0);
    else if (/^f([1-9]|1\d|2[0-4])$/.test(p)) vk = 0x6f + Number(p.slice(1));
    else return null;
  }
  if (!vk || (!mods && !podeSozinha(vk))) return null;
  return { mods: mods | MOD_NOREPEAT, vk, texto: String(txt).trim() };
}

/**
 * Liga o atalho. aoApertar() roda a cada vez que a combinação é apertada. Se o PowerShell cair, tenta de novo em 30 s.
 * → função que desliga o atalho.
 */
export function iniciarAtalho(combinacao, aoApertar, log = console.log, acao = 'cortar a fala do Vigia') {
  const a = lerAtalho(combinacao);
  if (!a) { if (String(combinacao ?? '').trim() && !/^(0|n[aã]o|off)$/i.test(String(combinacao).trim())) log(`atalho: "${combinacao}" não é uma combinação válida (ex.: PageDown ou Ctrl+Alt+End). Atalho desligado.`); return () => {}; }
  let filho = null, parado = false, tRetry;
  const ligar = () => {
    filho = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(RAIZ, 'scripts', 'atalho-cancelar.ps1'),
        '-Modificadores', String(a.mods), '-Tecla', String(a.vk), '-Pai', String(process.pid)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let resto = '', ocupado = false, err = '';
    filho.stdout.setEncoding('utf8');
    filho.stdout.on('data', (d) => {
      const linhas = (resto + d).split(/\r?\n/); resto = linhas.pop();
      for (const l of linhas.map((x) => x.trim())) {
        if (l === 'atalho') { log(`atalho: ${a.texto} → ${acao}`); Promise.resolve().then(aoApertar).catch((e) => log(`atalho: ${e.message}`)); }
        else if (l === 'pronto') log(`atalho: ${a.texto} → ${acao} (em qualquer janela)`);
        else if (l === 'ocupado') { ocupado = true; log(`atalho: ${a.texto} já é usado por outro programa. Escolha outra tecla nas Configurações.`); }
      }
    });
    filho.stderr.on('data', (d) => (err += d));
    filho.on('error', (e) => log(`atalho: não consegui iniciar (${e.message})`));
    filho.on('close', (c) => {
      filho = null;
      if (parado || ocupado) return;
      log(`atalho: parou (código ${c}${err.trim() ? `: ${err.trim().slice(0, 160)}` : ''}); tentando de novo em 30 s`);
      tRetry = setTimeout(ligar, 30_000); tRetry.unref?.();
    });
  };
  ligar();
  const desligar = () => { parado = true; clearTimeout(tRetry); try { filho?.kill(); } catch {} };
  process.once('exit', desligar);
  return desligar;
}
