# Instala o "Leitor de música" do Vigia neste notebook (só para o seu usuário, não precisa ser administrador).
# Cria a tarefa "Vigia - Leitor de música", que roda escondida ao entrar no Windows.
$ErrorActionPreference = 'Stop'
$origem  = Split-Path -Parent $MyInvocation.MyCommand.Path
$destino = Join-Path $env:LOCALAPPDATA 'VigiaMusica'
New-Item -ItemType Directory -Force $destino | Out-Null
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
