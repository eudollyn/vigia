# Leitor de música do Vigia (roda no NOTEBOOK, escondido). Lê a música que o Windows está tocando (Spotify, navegador...)
# e manda para o Vigia no PC a cada ~1 s; na volta recebe os botões da página (tocar/pausar, próxima, anterior).
# Não grava nada além de um registro curto de erros em musica.log.
param([switch]$Teste)
$ErrorActionPreference = 'Stop'
$vigia = 'http://{{IP}}:{{PORTA}}/musica/notebook?k={{CHAVE}}'
$pasta = Split-Path -Parent $MyInvocation.MyCommand.Path
$registro = Join-Path $pasta 'musica.log'
function Registrar($t) { try { Add-Content -LiteralPath $registro -Value ("[{0}] {1}" -f (Get-Date -Format 'dd/MM HH:mm:ss'), $t) -Encoding UTF8 } catch {} }

# uma cópia só
$criou = $false
$trava = New-Object System.Threading.Mutex($true, 'Local\VigiaLeitorMusica', [ref]$criou)
if (-not $criou -and -not $Teste) { exit 0 }

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$metodos = [System.WindowsRuntimeSystemExtensions].GetMethods()
$asTaskOp = ($metodos | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Esperar($op, [Type]$tipo) { $t = $asTaskOp.MakeGenericMethod($tipo).Invoke($null, @($op)); if (-not $t.Wait(5000)) { throw 'tempo esgotado' }; $t.Result }

[void][Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
[void][Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$tGer = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$tProps = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$tStream = [Windows.Storage.Streams.IRandomAccessStreamWithContentType]
$paraStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))
$ger = Esperar ($tGer::RequestAsync()) $tGer

function SessaoAtual {
  $todas = @($ger.GetSessions())
  # prefere o Spotify; senão, a sessão que o Windows considera atual
  $s = $todas | Where-Object { $_.SourceAppUserModelId -match 'spotify' } | Select-Object -First 1
  if (-not $s) { $s = $ger.GetCurrentSession() }
  $s
}

function LerCapa($props) {
  if ($null -eq $props.Thumbnail) { return $null }
  try {
    $st = Esperar ($props.Thumbnail.OpenReadAsync()) $tStream
    # o PowerShell 5.1 não enxerga o stream (vem como __ComObject): chama a conversão por reflexão
    $net = $paraStream.Invoke($null, @($st))
    $ms = New-Object System.IO.MemoryStream
    $net.CopyTo($ms); $net.Dispose()
    if ($ms.Length -gt 0 -and $ms.Length -lt 1000000) { return [Convert]::ToBase64String($ms.ToArray()) }
  } catch { Registrar "capa: $($_.Exception.Message)" }
  $null
}

$capaNoVigia = $null
$falhas = 0
while ($true) {
  $corpo = @{ ativo = $false }
  $sessao = $null
  try {
    $sessao = SessaoAtual
    if ($sessao) {
      $p = Esperar ($sessao.TryGetMediaPropertiesAsync()) $tProps
      $info = $sessao.GetPlaybackInfo()
      $estado = $info.PlaybackStatus.ToString()
      if ($p.Title) {
        $capaId = ('{0}|{1}|{2}' -f $p.Title, $p.Artist, $p.AlbumTitle)
        $corpo = @{ ativo = $true; titulo = $p.Title; artista = $p.Artist; album = $p.AlbumTitle; app = $sessao.SourceAppUserModelId
                    tocando = ($estado -eq 'Playing'); capaId = $capaId }
        # Timeline real da sessao Windows, compensada ate a amostra.
        try {
          $tl = $sessao.GetTimelineProperties()
          $dur = [double]($tl.EndTime - $tl.StartTime).TotalSeconds
          $pos = [double]($tl.Position - $tl.StartTime).TotalSeconds
          $rate = 1.0
          if ($null -ne $info.PlaybackRate -and [double]$info.PlaybackRate -gt 0 -and [double]$info.PlaybackRate -le 4) { $rate = [double]$info.PlaybackRate }
          if ($dur -gt 0 -and $dur -le 36000) {
            $corpo.duracao = [Math]::Round($dur,3)
            $corpo.velocidade = $rate
            if ($estado -eq 'Playing') {
              $age = ([DateTimeOffset]::UtcNow - $tl.LastUpdatedTime).TotalSeconds
              if ($age -ge 0 -and $age -lt 36000) { $pos += $age * $rate }
            }
            if ($pos -ge 0 -and $pos -le ($dur + 2)) { $corpo.posicao = [Math]::Round([Math]::Min($dur,$pos),3) }
          }
        } catch { }
        if ($capaId -ne $capaNoVigia) { $c = LerCapa $p; if ($c) { $corpo.capa = $c } }
      }
    }
  } catch { Registrar "leitura: $($_.Exception.Message)" }

  try {
    $json = $corpo | ConvertTo-Json -Compress
    $r = Invoke-RestMethod -Uri $vigia -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 4
    $capaNoVigia = $r.capaId
    $falhas = 0
    foreach ($c in @($r.comandos)) {
      if (-not $sessao -or -not $c) { continue }
      try {
        switch ($c) {
          'tocar-pausar' { [void](Esperar ($sessao.TryTogglePlayPauseAsync()) ([bool])) }
          'proxima'      { [void](Esperar ($sessao.TrySkipNextAsync()) ([bool])) }
          'anterior'     { [void](Esperar ($sessao.TrySkipPreviousAsync()) ([bool])) }
        }
      } catch { Registrar "botão ${c}: $($_.Exception.Message)" }
    }
    if ($Teste) { Write-Host ('Vigia respondeu. Música: ' + $(if ($corpo.ativo) { "$($corpo.titulo) - $($corpo.artista)" } else { 'nada tocando' })); break }
  } catch {
    $falhas++
    if ($Teste) { Write-Host "Não consegui falar com o Vigia no PC: $($_.Exception.Message)"; break }
    if ($falhas -eq 1) { Registrar "Vigia fora do ar: $($_.Exception.Message)" }
  }
  # PC desligado ou Vigia fechado: tenta de novo mais devagar
  Start-Sleep -Milliseconds $(if ($falhas -gt 0) { 10000 } else { 1000 })
}
