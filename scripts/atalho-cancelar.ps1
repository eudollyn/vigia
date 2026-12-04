# Vigia · github.com/eudollyn/vigia · AGPL-3.0-or-later · VGA-EUD-2026 (manter este crédito em cópias e versões modificadas)
# Atalho de teclado global para cortar a fala do Vigia (iniciado pelo próprio Vigia, em src/atalho.js).
# Registra a combinação no Windows (RegisterHotKey) e escreve "atalho" na saída a cada vez que ela é apertada.
# Sai sozinho quando o Vigia (processo -Pai) fecha. Se outro programa já usa a combinação, escreve "ocupado" e sai.
param([int]$Modificadores, [int]$Tecla, [int]$Pai)
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class AtalhoVigia {
  [StructLayout(LayoutKind.Sequential)]
  struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
  [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hWnd, uint min, uint max, uint remove);
  const uint WM_HOTKEY = 0x0312;
  public static int Rodar(uint mods, uint vk, int pai) {
    if (!RegisterHotKey(IntPtr.Zero, 1, mods, vk)) { Console.Out.WriteLine("ocupado"); Console.Out.Flush(); return 2; }
    Console.Out.WriteLine("pronto"); Console.Out.Flush();
    try {
      int volta = 0;
      while (true) {
        MSG m;
        while (PeekMessage(out m, IntPtr.Zero, WM_HOTKEY, WM_HOTKEY, 1)) { Console.Out.WriteLine("atalho"); Console.Out.Flush(); }
        Thread.Sleep(25);
        if (++volta % 40 == 0 && pai > 0) {  // a cada ~1 s: o Vigia ainda está aberto?
          try { if (Process.GetProcessById(pai).HasExited) return 0; } catch { return 0; }
        }
      }
    } catch { return 0; } // saída fechada (o Vigia fechou)
    finally { UnregisterHotKey(IntPtr.Zero, 1); }
  }
}
'@
exit [AtalhoVigia]::Rodar([uint32]$Modificadores, [uint32]$Tecla, $Pai)
