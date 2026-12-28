# Lee un buzón en el Outlook clásico de esta computadora. Nunca envía, mueve, marca ni borra: lo único que crea es un
# borrador (modo borrador), que una persona revisa y envía.
# Lo llama tools/local/outlook.py.
#   listar:   correos recibidos desde -Desde (UTC) que traen adjuntos o dicen ESTATUS o BOOKING en el asunto  → -Salida (JSON)
#   exportar: cuerpo y adjuntos pedidos en -Pedido (JSON)                                          → carpeta -Destino
#   borrador: abre en pantalla un correo NUEVO sin enviarlo (-Pedido: asunto, patron, html, adjunto). Copia destinatarios,
#             saludo y «Seguridad:» del último correo enviado cuyo asunto cumple el patrón (si no lo hay, de la última respuesta
#             a ese hilo en la bandeja de entrada). Resultado → -Salida (JSON)
param(
  [Parameter(Mandatory)][ValidateSet('listar', 'exportar', 'borrador')][string]$Modo,
  [Parameter(Mandatory)][string]$Buzon,
  [string]$Desde, [string]$Salida, [string]$Pedido, [string]$Destino
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Get-Raiz($ns, $buzon) {
  foreach ($s in $ns.Stores) {
    if ($s.DisplayName -eq $buzon -or $s.DisplayName -like "*$buzon*") { return $s.GetRootFolder() }
  }
  $r = $ns.CreateRecipient($buzon)
  if (-not $r.Resolve()) { throw "Outlook no reconoce el buzón $buzon." }
  return $ns.GetSharedDefaultFolder($r, 6).Parent       # 6 = bandeja de entrada; su padre es la raíz del buzón
}

$remitentes = @{}                                         # dirección interna de Exchange → correo (se busca una vez)
function Get-Remitente($m) {
  if ($m.SenderEmailType -eq 'EX') {
    $k = $m.SenderEmailAddress
    if (-not $remitentes.ContainsKey($k)) {
      $remitentes[$k] = $k
      try { $u = $m.Sender.GetExchangeUser(); if ($u) { $remitentes[$k] = $u.PrimarySmtpAddress } } catch {}
    }
    return $remitentes[$k]
  }
  return $m.SenderEmailAddress
}

$ol = New-Object -ComObject Outlook.Application
$ns = $ol.GetNamespace('MAPI')

if ($Modo -eq 'listar') {
  $raiz = Get-Raiz $ns $Buzon
  $d = [datetime]::Parse($Desde).ToUniversalTime().ToString('yyyy-MM-dd HH:mm')
  $filtro = "@SQL=""urn:schemas:httpmail:datereceived"" >= '$d' AND (""urn:schemas:httpmail:hasattachment"" = 1 OR ""urn:schemas:httpmail:subject"" LIKE '%ESTATUS%' OR ""urn:schemas:httpmail:subject"" LIKE '%BOOKING%')"
  $interesa = '(?i)ESTATUS|PEDIDO|CONSOLIDADO (DE )?BOOKING|^\W*((RE|RV|RES|FW|FWD|TR)\s*:\s*)*\d{1,2}\s+[A-Z]'
  $out = New-Object System.Collections.ArrayList
  $pila = New-Object System.Collections.Stack
  $pila.Push($raiz)
  while ($pila.Count) {
    $c = $pila.Pop()
    foreach ($h in $c.Folders) { $pila.Push($h) }
    if ($c.DefaultItemType -ne 0) { continue }            # solo carpetas de correo
    # primero solo el asunto (rápido); se abren los correos que pueden servir: estatus, repedidos y el hilo de cada
    # armado o VOBO («5 LOPEZ HUB LUNES 21-12», «RE: …»). El resto del buzón (facturas de proveedores, avisos) ni se abre.
    $t = $c.GetTable($filtro)
    $ids = New-Object System.Collections.ArrayList
    while (-not $t.EndOfTable) {
      $r = $t.GetNextRow()
      if ("$($r.Item('MessageClass'))" -notlike 'IPM.Note*') { continue }
      if ("$($r.Item('Subject'))" -match $interesa) { [void]$ids.Add($r.Item('EntryID')) }
    }
    foreach ($id in $ids) {
      $m = $ns.GetItemFromID($id, $c.StoreID)
      if ($m.Class -ne 43) { continue }                     # 43 = correo
      $adj = @()
      foreach ($a in $m.Attachments) { $adj += [ordered]@{ i = $a.Index; nombre = $a.FileName; tam = $a.Size } }
      [void]$out.Add([ordered]@{
        id = $m.EntryID; almacen = $c.StoreID; carpeta = $c.Name; asunto = $m.Subject; remitente = (Get-Remitente $m)
        recibido = $m.ReceivedTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); adjuntos = $adj })
    }
  }
  [IO.File]::WriteAllText($Salida, (ConvertTo-Json -InputObject @($out) -Depth 5 -Compress), $utf8)
}
elseif ($Modo -eq 'borrador') {
  $p = [IO.File]::ReadAllText($Pedido, $utf8) | ConvertFrom-Json
  $raiz = Get-Raiz $ns $Buzon
  $enviados = $raiz.Store.GetDefaultFolder(5)               # 5 = elementos enviados
  $items = $enviados.Items; $items.Sort('[SentOn]', $true)
  $ref = $null; $resp = $false; $i = 0
  foreach ($m in $items) {
    if ($i++ -ge 2000) { break }
    if ($m.Class -eq 43 -and $m.Subject -match $p.patron) { $ref = $m; break }
  }
  if (-not $ref) {                                          # enviados sin sincronizar: la última respuesta del hilo en la bandeja de entrada
    $patronResp = '^\s*((RE|RV|FW|FWD)\s*:\s*)+' + $p.patron.TrimStart('^')
    $items = $raiz.Store.GetDefaultFolder(6).Items; $items.Sort('[ReceivedTime]', $true); $i = 0
    foreach ($m in $items) {
      if ($i++ -ge 3000) { break }
      if ($m.Class -ne 43 -or $m.Subject -notmatch $patronResp) { continue }
      if ($m.ReceivedTime -lt (Get-Date).AddDays(-30)) { break }
      # en el mismo hilo también van el pago de impuestos y otros reenvíos: el del VOBO es el que va a todos
      if (-not $ref -or $m.Recipients.Count -gt $ref.Recipients.Count) { $ref = $m; $resp = $true }
    }
  }
  $n = $ol.CreateItem(0)
  foreach ($c in $ol.Session.Accounts) { if ($c.SmtpAddress -eq $Buzon) { $n.SendUsingAccount = $c } }
  $n.Subject = $p.asunto
  $saludo = if ((Get-Date).Hour -lt 12) { 'BUENOS DIAS,' } else { 'BUENAS TARDES,' }
  $seguridad = '(completar)'
  if ($ref) {
    $vistos = @{}
    $lista = @()
    if ($resp) { $lista += ,@((Get-Remitente $ref), 1) }    # quien respondió va en Para, como en el correo original
    foreach ($r in $ref.Recipients) {
      $dir = $r.Address
      try { if ($r.AddressEntry.Type -eq 'EX') { $u = $r.AddressEntry.GetExchangeUser(); if ($u) { $dir = $u.PrimarySmtpAddress } } } catch {}
      $lista += ,@($dir, $r.Type)
    }
    foreach ($x in $lista) {
      $k = "$($x[0])".ToLower()
      if (-not $k -or $k -eq $Buzon.ToLower() -or $vistos[$k] -or $x[1] -eq 3) { continue }
      $vistos[$k] = 1; $y = $n.Recipients.Add($x[0]); $y.Type = $x[1]
    }
    [void]$n.Recipients.ResolveAll()
    $t = $ref.Body
    # el saludo del VOBO original va justo antes de «Favor enviar VOBO» (en una respuesta, en el texto citado)
    if ($t -match '(?i)BUEN[OA]S?\s+\S+\s*,\s*([^\r\n,]{1,30}?)\s*\r?\n(?:[^\r\n]*\r?\n){0,6}?\s*Favor enviar VOBO') { $saludo = "$saludo $($Matches[1].Trim())" }
    if ($t -match '(?im)Seguridad:\s*([^\r\n]+)') { $seguridad = [Net.WebUtility]::HtmlEncode($Matches[1].Trim()) }
  }
  $n.HTMLBody = $p.html.Replace('{SALUDO}', "<b>$([Net.WebUtility]::HtmlEncode($saludo))</b>").Replace('{SEGURIDAD}', $seguridad)
  [void]$n.Attachments.Add($p.adjunto)
  $n.Save()
  $n.Display($false)
  $out = [ordered]@{ referencia = $(if ($ref) { $ref.Subject } else { $null }); destinatarios = $n.Recipients.Count; seguridad = $seguridad }
  [IO.File]::WriteAllText($Salida, (ConvertTo-Json -InputObject $out -Compress), $utf8)
}
else {
  $pedidos = [IO.File]::ReadAllText($Pedido, $utf8) | ConvertFrom-Json
  foreach ($p in @($pedidos)) {
    $m = $ns.GetItemFromID($p.id, $p.almacen)
    if ($p.cuerpo) {
      $j = [ordered]@{ receivedDateTime = $m.ReceivedTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'); subject = $m.Subject
                       body = [ordered]@{ contentType = 'html'; content = $m.HTMLBody } }
      [IO.File]::WriteAllText((Join-Path $Destino $p.cuerpo), (ConvertTo-Json -InputObject $j -Depth 4), $utf8)
    }
    foreach ($a in @($p.adjuntos)) {
      if ($a) { $m.Attachments.Item([int]$a.i).SaveAsFile((Join-Path $Destino $a.archivo)) }
    }
  }
}
