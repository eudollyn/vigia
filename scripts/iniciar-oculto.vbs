' Inicia o Vigia sem abrir janela (usado pela tarefa que roda quando você entra no Windows).
Set fso = CreateObject("Scripting.FileSystemObject")
raiz = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = raiz
sh.Run "cmd /c node src\index.js >> dados\saida.log 2>&1", 0, False
' vigia da partida: se a pagina nao subir (Vigia travado com o disco cheio logo depois de ligar o PC), reabre
sh.Run "powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & raiz & "\scripts\vigiar-partida.ps1""", 0, False
