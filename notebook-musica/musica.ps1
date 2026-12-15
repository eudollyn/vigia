# Leitor de música do Vigia (roda no NOTEBOOK, escondido). Lê a música que o Windows está tocando (Spotify, navegador...)
# e manda para o Vigia no PC a cada ~1 s; na volta recebe os botões da página (tocar/pausar, próxima, anterior, volume).
# Não grava nada além de um registro curto de erros em musica.log.
param([switch]$Teste)
$ErrorActionPreference = 'Stop'
# acesso ao Vigia: a chave vai no cabeçalho X-Vigia-Chave (nunca na URL). Com HTTPS, só aceita o certificado
# cuja chave pública é a do PC do Vigia (fixada abaixo), mesmo sendo um certificado próprio.
$BASE  = '{{PROTOCOLO}}://{{IP}}:{{PORTA}}'
$CHAVE = '{{CHAVE}}'
$FIXA  = '{{IMPRESSAO}}'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
# validador em C# (um scriptblock como callback falha às vezes no PowerShell 5.1: roda em outra thread sem runspace)
if ($FIXA -and -not ('VigiaFixa' -as [type])) {
  Add-Type -TypeDefinition @'
using System; using System.Net; using System.Net.Security; using System.Security.Cryptography.X509Certificates;
public static class VigiaFixa {
  static string chave;
  static bool Conferir(object o, X509Certificate c, X509Chain cadeia, SslPolicyErrors erros) {
    return c != null && string.Equals(c.GetPublicKeyString(), chave, StringComparison.OrdinalIgnoreCase);
  }
  public static void Ligar(string k) { chave = k; ServicePointManager.ServerCertificateValidationCallback = Conferir; }
}
'@
}
if ($FIXA) { [VigiaFixa]::Ligar($FIXA) }
$vigia = "$BASE/musica/notebook"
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

# Volume do Windows (o mesmo do ícone de alto-falante): botões 🔉/🔊 da página e "Vigia, aumenta a música"
$volumeOk = $false
try {
  Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolumeV {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p); int GetChannelCount(out uint c);
  int SetMasterVolumeLevel(float l, Guid g); int SetMasterVolumeLevelScalar(float l, Guid g);
  int GetMasterVolumeLevel(out float l); int GetMasterVolumeLevelScalar(out float l);
  int SetChannelVolumeLevel(uint n, float l, Guid g); int SetChannelVolumeLevelScalar(uint n, float l, Guid g);
  int GetChannelVolumeLevel(uint n, out float l); int GetChannelVolumeLevelScalar(uint n, out float l);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, Guid g); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceV { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumeratorV { int EnumAudioEndpoints(int f, int s, out IntPtr d); int GetDefaultAudioEndpoint(int flow, int role, out IMMDeviceV d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorV {}
public static class VolumeVigia {
  static IAudioEndpointVolumeV Vol() {
    var e = (IMMDeviceEnumeratorV)(new MMDeviceEnumeratorV());
    IMMDeviceV d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
    Guid g = typeof(IAudioEndpointVolumeV).GUID; object o;
    Marshal.ThrowExceptionForHR(d.Activate(ref g, 23, IntPtr.Zero, out o));
    return (IAudioEndpointVolumeV)o;
  }
  public static int Ler() { float l; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out l)); return (int)Math.Round(l * 100); }
  public static int Mudar(int delta) {
    var v = Vol(); float l; Marshal.ThrowExceptionForHR(v.GetMasterVolumeLevelScalar(out l));
    float n = Math.Max(0f, Math.Min(1f, (float)Math.Round(l * 100 + delta) / 100f));
    Marshal.ThrowExceptionForHR(v.SetMasterVolumeLevelScalar(n, Guid.Empty));
    if (delta > 0) v.SetMute(false, Guid.Empty);
    return (int)Math.Round(n * 100);
  }
}
"@
  [void][VolumeVigia]::Ler()
  $volumeOk = $true
} catch { Registrar "volume: $($_.Exception.Message) (usando as teclas de volume)" }
function MudarVolume([int]$delta) {
  if ($volumeOk) { [void][VolumeVigia]::Mudar($delta); return }
  # plano B: as teclas de volume do teclado (cada toque = 2%)
  $sh = New-Object -ComObject WScript.Shell
  $tecla = if ($delta -gt 0) { [char]175 } else { [char]174 }
  for ($i = 0; $i -lt [Math]::Ceiling([Math]::Abs($delta) / 2); $i++) { $sh.SendKeys($tecla) }
}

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
  $corpo = @{ ativo = $false; versao = 2 }
  $sessao = $null
  try {
    $sessao = SessaoAtual
    if ($sessao) {
      $p = Esperar ($sessao.TryGetMediaPropertiesAsync()) $tProps
      $info = $sessao.GetPlaybackInfo()
      $estado = $info.PlaybackStatus.ToString()
      if ($p.Title) {
        $capaId = ('{0}|{1}|{2}' -f $p.Title, $p.Artist, $p.AlbumTitle)
        $corpo = @{ ativo = $true; versao = 2; titulo = $p.Title; artista = $p.Artist; album = $p.AlbumTitle; app = $sessao.SourceAppUserModelId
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
        if ($volumeOk) { try { $corpo.volume = [VolumeVigia]::Ler() } catch { } }
      }
    }
  } catch { Registrar "leitura: $($_.Exception.Message)" }

  try {
    $json = $corpo | ConvertTo-Json -Compress
    $r = Invoke-RestMethod -Uri $vigia -Method Post -Headers @{ 'X-Vigia-Chave' = $CHAVE } -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 4
    $capaNoVigia = $r.capaId
    $falhas = 0
    foreach ($c in @($r.comandos)) {
      if (-not $c) { continue }
      try {
        if ($c -eq 'volume-mais') { MudarVolume 5; continue }
        if ($c -eq 'volume-menos') { MudarVolume -5; continue }
        if (-not $sessao) { continue }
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
