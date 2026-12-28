# Conexión del buzón de Importaciones (Microsoft Graph)

Planificación lee **un solo buzón**, en **solo lectura**. No depende de la computadora de nadie. Hay dos lecturas:

| Lectura | Cada | Qué toma | Qué hace |
|---|---|---|---|
| `/api/buzon` | 5 minutos | Repedidos, booking, armados, facturas de GB y sus anulaciones, VOBO enviados, estatus del predio | Los carga solos. El motor rehace su borrador; confirmar el plan sigue siendo de una persona |
| `/api/lectura` | 30 minutos | Unidades que confirman los transportistas (y repedido y estatus, si la otra está apagada) | Deja propuestas; una persona las confirma |

## Qué lee y qué no

- De todos los correos del rango (4 o 5 días; tres semanas la primera vez; máximo 14 a mano) lee **asunto, remitente y fecha**.
- Abre **solo** los que sirven: repedido, estatus y unidades si coinciden remitente **y** asunto (`motor/correo.py`, `clasificar`); y los hilos de cada armado o VOBO, por su asunto («5 LOPEZ HUB LUNES 21-12», «RE: …»), de los que baja el Excel del armado y los PDF de las facturas (`tools/local/outlook.py`). Del consolidado de booking se lee la tabla del correo original (`motor/booking.py`), si el remitente está en `booking`. Lo demás no se abre.
- Nunca envía, mueve, marca ni borra: el permiso no lo permite y el código solo hace GET.
- El correo y sus archivos no se guardan; solo los datos interpretados. Para no repetir, `pamex.desp_buzon` recuerda qué correos ya se cargaron. Los teléfonos se descartan. De los pilotos quedan nombre y licencia (los pide la carta porte); las propuestas solo las ven aprobadores y administradores.
- Las propuestas también se piden al momento, si un aprobador o administrador presiona **Buscar ahora**.

## 1. Registrar la aplicación (Entra)

1. *App registrations → New registration*: `PAMEX Planificacion - lectura Importaciones`, un solo inquilino, sin URL de redirección.
2. *Certificates & secrets*: crear un secreto y anotar su vencimiento.
3. **No** agregar ni consentir `Mail.Read` en Entra. Ese permiso se suma al de Exchange y abriría **todos** los buzones.
4. En *Enterprise applications*, abrir la aplicación y copiar **Application ID** y **Object ID** (el Object ID de *App registrations* es otro y no sirve aquí).

## 2. Dar acceso a ese buzón (Exchange Online)

Requiere Organization Management, o Exchange Administrator en Entra.

```powershell
Connect-ExchangeOnline
New-ServicePrincipal -AppId <Application ID> -ObjectId <Object ID> -DisplayName "PAMEX Planificacion"
New-ManagementScope -Name "PAMEX buzon Importaciones" -RecipientRestrictionFilter "EmailAddresses -eq 'buzon@empresa.com'"
New-ManagementRoleAssignment -App <Object ID> -Role "Application Mail.Read" -CustomResourceScope "PAMEX buzon Importaciones"
```

Comprobar (el primero debe dar `InScope = True`; el segundo, `False`):

```powershell
Test-ServicePrincipalAuthorization -Identity <Object ID> -Resource buzon@empresa.com
Test-ServicePrincipalAuthorization -Identity <Object ID> -Resource otra.persona@empresa.com
```

Esa prueba no ve permisos dados en Entra: revise además que la aplicación no tenga ninguno de correo. Los cambios tardan entre 30 minutos y 2 horas. Para cortar el acceso: `Remove-ManagementRoleAssignment` o borrar el secreto.

Referencia: <https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac>

## 3. Variables en Vercel

Las carga quien administra el proyecto, como *Sensitive*, solo en Production. Nunca por correo, chat ni en el repositorio.

| Variable | Valor |
|---|---|
| `GRAPH_TENANT_ID` | Directory (tenant) ID |
| `GRAPH_CLIENT_ID` | Application ID |
| `GRAPH_CLIENT_SECRET` | Secreto del paso 1 |
| `GRAPH_BUZON` | Dirección del buzón |
| `CORREO_REMITENTES` | Quién manda cada cosa (abajo) |
| `LECTOR_CLAVE` | Clave de las propuestas (paso 4) |
| `MOTOR_CLAVE` | Clave de la carga automática y del motor ([publicar.md](publicar.md)) |

```json
{"repedido": ["persona@empresa.com"], "booking": ["persona@empresa.com"], "estatus": ["predio@externo.com"], "unidades": {"TRANSPORTISTA": ["operaciones@transportista.com"]}}
```

El nombre del transportista debe ser el mismo del catálogo (⚙ Ajustes). Para sumar un transportista se edita esta variable y se vuelve a desplegar.

## 4. Lectura automática (Supabase)

El reloj vive en Supabase, no en Vercel: el plan gratis de Vercel solo permite una corrida al día y rechaza el despliegue si se pide más.

1. Después de `07_planificacion_despachos.sql`, ejecutar `Supabase/09_lectura_automatica.sql`. Usa las extensiones `pg_cron`, `pg_net` y Vault, y genera una clave al azar.
2. Copiar esa clave a Vercel como `LECTOR_CLAVE` y volver a desplegar:

   ```sql
   select decrypted_secret from vault.decrypted_secrets where name = 'pamex_lector_clave';
   ```
3. Ya publicado, programarla con la dirección definitiva del sitio:

   ```sql
   select cron.schedule('pamex-lectura-correo', '*/30 * * * *', $$select pamex.desp_pedir_lectura('https://SITIO.vercel.app')$$);
   ```

4. Programar también la carga automática: la línea está al final de `Supabase/19_buzon_nube.sql`.

La clave no abre la base: solo permite leer los pesos por SKU y reemplazar la fila de propuestas. No se usa la `service_role`. Para apagar la lectura: `select cron.unschedule('pamex-lectura-correo');`

## 5. Primera prueba en vivo

1. Pestaña **Entradas → Buzón de Importaciones**: debe aparecer el botón «Buscar ahora» y no el aviso de que falta la autorización.
2. Buscar 4 días y comparar con lo que Importaciones ve en su bandeja: repedidos, unidades por transportista y último estatus.
3. Si dice que la aplicación no tiene permiso sobre el buzón, falta el paso 2 o aún no se propaga.
4. A los 5 minutos, sin tocar nada, debe decir «Última lectura del buzón: …». Si falla o se atrasa, ahí mismo sale el motivo. Detalle: `select leido_en, intento_en, error, archivos from pamex.desp_buzon;` y `select status_code, error_msg, created from net._http_response order by created desc limit 5;`

## Cuando el correo no alcanza

Hay transportistas que confirman por WhatsApp o con una imagen. En **Hojas de ruta → un camión → Unidades** (se capturan las de ese transportista y día) se pega el texto, se sube su Excel o se captura a mano. Todo llega a la misma tabla.
