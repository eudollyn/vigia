# Instala o "Leitor de música" do Vigia neste notebook (só para o seu usuário, não precisa ser administrador).
# Cria a tarefa "Vigia - Leitor de música", que roda escondida ao entrar no Windows.
$ErrorActionPreference = 'Stop'
$origem  = Split-Path -Parent $MyInvocation.MyCommand.Path
$destino = Join-Path $env:LOCALAPPDATA 'VigiaMusica'
New-Item -ItemType Directory -Force $destino | Out-Null
# fecha o leitor que já está rodando (senão a versão nova vê a antiga aberta e sai sem fazer nada)
try { Stop-ScheduledTask -TaskName 'Vigia - Leitor de música' -ErrorAction SilentlyContinue } catch {}
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*VigiaMusica\musica.ps1*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 800
Copy-Item (Join-Path $origem 'musica.ps1') $destino -Force
$script = Join-Path $destino 'musica.ps1'
Unblock-File $script -ErrorAction SilentlyContinue

$acao = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$config = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
Register-ScheduledTask -TaskName 'Vigia - Leitor de música' -Action $acao -Trigger $logon -Settings $config -Force | Out-Null

Write-Host ''
Write-Host 'Testando a conexão com o Vigia...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Teste
Start-ScheduledTask -TaskName 'Vigia - Leitor de música'
Write-Host ''
Write-Host 'Pronto! O Leitor de música foi instalado e já está rodando.' -ForegroundColor Green
Write-Host 'Na página do Vigia, ligue o Modo música: a música aparece no canto, com os botões.'
