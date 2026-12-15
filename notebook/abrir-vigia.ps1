# Vigia - abrir a página neste notebook (atalho "Vigia" e "Ligar o PC").
# Pede ao Vigia no PC um link de USO ÚNICO e abre no navegador: o navegador troca o link por uma sessão própria
# e a chave deste notebook nunca aparece em endereço, histórico ou log.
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
try {
  $r = Invoke-RestMethod "$BASE/sessao/link" -Method Post -ContentType 'application/json' -Body '{}' -Headers @{ 'X-Vigia-Chave' = $CHAVE } -TimeoutSec 6  # PowerShell 5.1 falha em POST sem corpo
  $link = @($r.rede | Where-Object { $_ -like "$BASE/*" })[0]
  if (-not $link) { $link = @($r.rede)[0] }
  if (-not $link) { throw 'o Vigia não devolveu o link da rede' }
  Start-Process $link
} catch {
  # Vigia fora do ar: abre a página mesmo assim (se a sessão do navegador ainda valer, entra direto)
  Start-Process "$BASE/"
}
