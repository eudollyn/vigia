// Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito: veja o arquivo NOTICE)
// Vigia de travamentos: descobre quando o Vigia inteiro fica parado (sem responder ao ChatGPT, WhatsApp e notebook).
// A linha principal "bate o ponto" a cada 0,5 s numa memória compartilhada; um worker (outra linha, que continua viva
// mesmo com a principal presa) confere a cada 1 s. Parado mais de 5 s: ao voltar, anota quanto tempo ficou parado.
// Parado mais de 10 s: tira uma "foto" do PC na hora (estado das threads, disco, espaço livre e quem mais usa o disco).
// Anota em dados/vigia.log e dados/travamentos.log. Só lê informações; não muda nada no PC.
import { Worker } from 'node:worker_threads';

const CODIGO = `
const { workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { sab, pasta, pid, limiteMs, fotoMs } = workerData;
const batida = new BigInt64Array(sab);
const hora = (t) => new Date(t).toLocaleTimeString('pt-BR');
function escrever(msg) {
  const linha = '[' + new Date().toLocaleString('pt-BR') + '] ' + msg + '\\n';
  for (const arq of ['vigia.log', 'travamentos.log']) { try { fs.appendFileSync(path.join(pasta, arq), linha); } catch {} }
}
const FOTO = [
  "$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8",
  '$p = Get-Process -Id ' + pid,
  "$t = ($p.Threads | Group-Object ThreadState,WaitReason | ForEach-Object { $_.Name.Replace(', ','/') + '=' + $_.Count }) -join ' '",
  "$d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter \\"Name='_Total'\\"",
  '$v = Get-Volume -DriveLetter C',
  "$io = (Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -notmatch '^(_Total|Idle)$' } | Sort-Object IODataBytesPersec -Descending | Select-Object -First 4 | ForEach-Object { $_.Name + ' ' + [int]($_.IODataBytesPersec/1KB) + 'KB/s' }) -join ', '",
  "'threads: ' + $t + ' | disco: ocioso ' + $d.PercentIdleTime + '%, fila ' + $d.CurrentDiskQueueLength + ', ' + $d.AvgDisksecPerTransfer + ' s/operação | C: livre ' + [math]::Round($v.SizeRemaining/1GB,1) + ' GB | Vigia: ' + [int]($p.WorkingSet64/1MB) + ' MB, CPU ' + [math]::Round($p.CPU,1) + ' s | mais usam o disco: ' + $io",
].join('; ');
function foto(parado, inicio) {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', FOTO], { timeout: 45000, windowsHide: true }, (e, saida) => {
    const txt = String(saida || (e && e.message) || '').replace(/\\s+/g, ' ').trim().slice(0, 700);
    escrever('travamento: foto do PC tirada com o Vigia parado há ' + Math.round(parado / 1000) + ' s (desde ' + hora(inicio) + '): ' + txt);
  });
}
let desde = 0, fotografado = false;
setInterval(() => {
  const ultima = Number(Atomics.load(batida, 0));
  const parado = Date.now() - ultima;
  if (parado > limiteMs) {
    if (!desde) desde = ultima;
    if (!fotografado && parado > fotoMs) { fotografado = true; foto(parado, desde); }
  } else if (desde) {
    escrever('travamento: o Vigia ficou parado ' + Math.round((ultima - desde) / 1000) + ' s (de ' + hora(desde) + ' a ' + hora(ultima) + ')');
    desde = 0; fotografado = false;
  }
}, 1000);
`;

/** Liga o vigia de travamentos. pasta = dados/. Não impede o Vigia de fechar. */
export function iniciarVigiaDeTravamentos({ pasta, limiteMs = 5000, fotoMs = 10000, log = () => {} }) {
  const sab = new SharedArrayBuffer(8);
  const batida = new BigInt64Array(sab);
  const bater = () => Atomics.store(batida, 0, BigInt(Date.now()));
  bater();
  setInterval(bater, 500).unref();
  const w = new Worker(CODIGO, { eval: true, workerData: { sab, pasta, pid: process.pid, limiteMs, fotoMs } });
  w.unref();
  w.on('error', (e) => log(`travamentos: o vigia de travamentos parou (${e.message})`));
  return w;
}
