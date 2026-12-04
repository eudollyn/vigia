@echo off
chcp 65001 >nul
echo Removendo o "Leitor de música" do Vigia deste notebook...
powershell.exe -NoProfile -Command "Stop-ScheduledTask -TaskName 'Vigia - Leitor de música' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName 'Vigia - Leitor de música' -Confirm:$false -ErrorAction SilentlyContinue; Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*VigiaMusica*musica.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Remove-Item -Recurse -Force (Join-Path $env:LOCALAPPDATA 'VigiaMusica') -ErrorAction SilentlyContinue"
echo Pronto.
pause
