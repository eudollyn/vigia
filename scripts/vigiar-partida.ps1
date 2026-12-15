# Vigia da partida: roda junto com o iniciar-oculto.vbs (quando o PC liga e a cada reinício).
# Logo depois de ligar o PC o disco fica no limite (WhatsApp Desktop, Outlook, antivírus) e o Vigia já travou
# abrindo o banco do WhatsApp: processo aberto, parado, sem página. Aqui: se a página não subir em 4 min e o
# processo estiver PARADO (sem ler disco nem usar CPU), fecha e abre de novo. Se estiver só lento, espera até 12 min.
# Só age na partida: depois que a página sobe, este script termina.
param([int]$EsperaSeg = 240, [int]$MaximoSeg = 720, [int]$Tentativas = 2)
$ErrorActionPreference = 'SilentlyContinue'
$raiz = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$logArq = Join-Path $raiz 'dados\vigia.log'

# um vigia da partida por vez
$mutex = New-Object System.Threading.Mutex($false, 'Global\VigiaPartida')
if (-not $mutex.WaitOne(0)) { exit 0 }

function Registrar($texto) {
  $linha = "[{0}] partida: {1}" -f (Get-Date -Format 'dd/MM/yyyy, HH:mm:ss'), $texto
  [IO.File]::AppendAllText($logArq, $linha + "`r`n", (New-Object Text.UTF8Encoding($false)))
}

# porta e modo de voz do .env (só essas duas chaves; nada é mostrado)
$porta = 8765; $soPc = $false
foreach ($l in (Get-Content (Join-Path $raiz '.env') -Encoding UTF8)) {
  if ($l -match '^\s*ALTO_FALANTE_PORTA\s*=\s*"?(\d+)') { $porta = [int]$Matches[1] }
  if ($l -match '^\s*SAIDA_VOZ\s*=\s*"?pc"?\s*$') { $soPc = $true }
}

function ProcessosVigia { Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'src\\index\.js' -and $_.CommandLine -notmatch 'opensource' } }
function Ligou($desde) {
  if (-not $soPc) { return [bool](Get-NetTCPConnection -LocalPort $porta -State Listen) }
  # sem página (voz só no PC): vale o WhatsApp ter conectado depois do início
  $fim = Get-Content $logArq -Tail 200 -Encoding UTF8 | Where-Object { $_ -match 'WhatsApp: conectado' } | Select-Object -Last 1
  if ($fim -match '^\[(\d\d/\d\d/\d{4}, \d\d:\d\d:\d\d)\]') { return [datetime]::ParseExact($Matches[1], 'dd/MM/yyyy, HH:mm:ss', $null) -ge $desde }
  return $false
}
function Marca { $t = 0; $c = 0; foreach ($p in ProcessosVigia) { $t += $p.ReadOperationCount + $p.WriteOperationCount; $c += $p.KernelModeTime + $p.UserModeTime }; "$t/$c" }
function Abrir {
  Remove-Item (Join-Path $raiz 'dados\vigia.pid') -Force
  Start-Process cmd.exe -ArgumentList '/c node src\index.js >> dados\saida.log 2>&1' -WorkingDirectory $raiz -WindowStyle Hidden
}

for ($tentativa = 0; $tentativa -le $Tentativas; $tentativa++) {
  $inicio = Get-Date
  $antes = Marca
  while ($true) {
    Start-Sleep -Seconds 15
    if (Ligou $inicio) { if ($tentativa -gt 0) { Registrar "o Vigia ligou depois de reabrir (tentativa $tentativa)" }; exit 0 }
    $passou = ((Get-Date) - $inicio).TotalSeconds
    $agora = Marca
    $parado = ($agora -eq $antes)
    $antes = $agora
    if (-not (ProcessosVigia)) { if ($passou -ge 60) { break } else { continue } }   # abriu e fechou sozinho
    if ($passou -ge $MaximoSeg) { break }
    if ($passou -ge $EsperaSeg -and $parado) { break }
  }
  if ($tentativa -eq $Tentativas) { Registrar "o Vigia não ligou depois de $Tentativas tentativas; desisti (abra pelo atalho ou reinicie o PC)"; exit 1 }
  $motivo = if (ProcessosVigia) { 'travado sem página' } else { 'fechou sem ligar' }
  Registrar "o Vigia está $motivo há $([int]((Get-Date) - $inicio).TotalSeconds) s; reabrindo (tentativa $($tentativa + 1) de $Tentativas)"
  foreach ($p in ProcessosVigia) { Stop-Process -Id $p.ProcessId -Force }
  # processo preso no disco pode demorar a sumir: espera até 3 min (com ele vivo o novo acharia que já tem um rodando)
  for ($i = 0; $i -lt 36 -and (ProcessosVigia); $i++) { Start-Sleep -Seconds 5 }
  Abrir
}
