# Planificación en esta computadora

Corre completo sin tocar Supabase ni Vercel: base propia, carpeta de entradas y el motor automático. Sirve para afinar el flujo antes de publicarlo.

## Abrirla

Doble clic en **`PlanificacionLocal.cmd`**. La primera vez instala lo necesario (requiere Python y Node.js). Abre `http://localhost:3001/planificacion.html` con la sesión ya iniciada. Mientras la ventana negra esté abierta, todo corre solo; para cerrarla, `Ctrl+C`.

## Qué pasa solo

1. **Carpeta de entradas** (`datos_privados/entradas/`): órdenes abiertas del BI (ver abajo), repedidos, armados (de ahí salen el peso real, las OV y OFC de cada lote y la factura de cada camión), correos «Estatus de unidades» del predio (los estatus, armados, repedidos y consolidados de booking llegan solos del buzón: ver abajo), flota, cupos, documentos o tarimas. Con la factura y los estatus, la pestaña **Hojas de ruta** dice qué camiones ya salieron, y el motor deja de planificar sus tarimas (script `Supabase/12_salidas.sql`). En unos segundos se cargan a su tabla y el archivo pasa a `procesados/`. Si algo no se puede leer, pasa a `con_error/` con un `.txt` que dice por qué. Los formatos están en `_plantillas/`.
2. **Motor**: si cambian tarimas, cupos, flota, tarifas, transportistas, reglas o el propio código del motor, vuelve a armar el plan de la semana (uno solo, el mejor que encuentra) y reemplaza su borrador. Si una persona ya lo ajustó (prioridad o día de un camión), no lo reemplaza: Semana avisa que llegaron datos nuevos y una persona decide si corre el motor. Se revisan la semana actual y las 3 siguientes, más las que ya tengan plan o reciban datos.
3. **Pantalla**: se actualiza sola. El plan lo confirma una persona; los ajustes a mano quedan en la bitácora, que nunca se borra con un plan.

Los planes confirmados y los que corre una persona no se tocan.

## Compartir el plan con otra persona

Botón **Compartir…**, arriba a la derecha. Está apagado hasta que alguien lo enciende; da un enlace que se copia y se manda.

- **Ve**: plan con su prioridad, tarimas, cupos y en qué va cada camión (VOBO, factura, predio, despacho y entrega), actualizados. **No ve** costos, tarifas, placas, pilotos, carta porte, correo ni configuración, y no puede cambiar nada.
- **En la misma red** (Wi-Fi u oficina): el primer enlace. Si cambia la red, cambia el enlace.
- **Desde cualquier lugar**: el segundo enlace, por un túnel de Microsoft (Dev Tunnels, `winget install Microsoft.devtunnel`). La primera vez pide iniciar sesión con la cuenta de la empresa; solo entra quien tenga una cuenta de esa misma empresa. Nunca se abre con acceso anónimo. El tráfico pasa por Microsoft y va cifrado (https). Es una versión preliminar de Microsoft, no para producción, e IT puede tenerlo bloqueado.
- En los dos casos esta computadora debe estar encendida y la ventana negra abierta.
- **Cambiar enlaces** o apagarlo deja sin acceso a quien tenía el anterior.
- Si no abre en otro equipo, lo más probable es que el Firewall de Windows o la red bloqueen el puerto 3003.

Es un servidor aparte (`tools/local/compartir.py`) con una lista cerrada de lecturas; la pantalla del administrador sigue respondiendo solo en esta computadora. En la misma red el tráfico va sin cifrar (http): úselo en una red de confianza.

## Piezas

| Pieza | En esta computadora | Publicada |
|---|---|---|
| Páginas | `tools/dev_server.py --local` sirve `public/` | Vercel |
| Motor | las mismas funciones de `api/` | Vercel |
| Base | `tools/local/base.mjs`: Postgres embebido (PGlite) | Supabase |
| Tablas y permisos | los mismos `Supabase/07` y `09` a `18` | los mismos |
| Buzón y motor automático | `tools/local/outlook.py` y `corredor.py` | `api/buzon.py` (los mismos dos archivos, con Graph) y `api/motor.py` |

La página y el corredor usan la misma forma de consulta que Supabase; solo cambia la dirección. `tools/local/supabase_minimo.sql` sustituye lo que Supabase trae de fábrica (roles, sesión) y **no** se corre allá.

## Dónde quedan los datos

- Base: `C:\Users\<usuario>\pamex_local\base`. Está fuera de OneDrive a propósito: sincronizar una base abierta la daña.
- Respaldo diario (al abrir y al cerrar): `datos_privados/respaldos/`, los últimos 7.
- Restaurar: cierre la ventana, renombre la carpeta `base` y corra `PlanificacionLocal.cmd --restaurar datos_privados\respaldos\base_AAAA-MM-DD.tar.gz`.
- Al crearse, la base toma las tarifas, los transportistas y los pesos de `datos_privados/desp_*_inicial.sql`.

Para ver la pantalla como otro rol: `planificacion.html?rol=lector` (o `aprobador`, `admin`).

## Publicarlo

Los pasos y lo que todavía falta están en [publicar.md](publicar.md).

## Órdenes abiertas del BI

Por ahora complementan al Excel de repedido, que sigue mandando; más adelante lo van a reemplazar. La consulta está en `datos_privados/consulta_backlog.sql`; su resultado, en CSV o Excel con los encabezados tal cual, va a la carpeta de entradas (`motor/backlog.py`).

- **Qué entra**: las líneas de repedido del HUB y de Totonicapán todavía abiertas, partidas en tarimas completas. Un saldo de menos de media tarima no se carga y se avisa. Las órdenes de cliente no entran solas.
- **Qué se resta**: lo facturado ya no viene en el BI. Lo que va en un armado sin factura (o con una factura que llegó después del corte) lo resta la app, para no proponerlo dos veces.
- **Urgencia**: la regla de Resurtido, por meses de cobertura y cajas disponibles, más toda la familia DISTRIBUCION.
- **Cada archivo reemplaza al anterior.** Si llega el Excel de un repedido, manda el Excel.
- **HUB y Totonicapán por separado.** El BI publica el consumo y el disponible sumados; la consulta los separa (`adu_bodega`, `disponible_bodega`): el consumo por tienda, con una lista de las que surte Totonicapán, y el disponible por bodega (138 y 67). Si abre una tienda que surte Totonicapán, hay que agregarla a esa lista. Un archivo sin esas dos columnas solo trae de Totonicapán la OV y la OFC.

## Buzón de Importaciones (Outlook clásico)

Mientras la app local está abierta, `tools/local/outlook.py` lee el buzón cada 5 minutos con el Outlook **clásico** de esta computadora (el nuevo Outlook no se deja leer) y deja en la carpeta de entradas los «Estatus de unidades», los armados (cada versión, en el orden en que llegó) y los repedidos. Solo lee: no mueve, marca ni envía nada. Cada vez mira las últimas tres semanas (lo que Outlook sincroniza tarde no se pierde). El mismo archivo no se trae dos veces (lo recuerda en `pamex_local/outlook_estado.json`).

Primero mira solo los asuntos y abre únicamente los correos que pueden servir: estatus, repedidos y los hilos de cada armado o VOBO («5 LOPEZ HUB LUNES 21-12», «RE: …»). Así una lectura tarda unos 20 segundos.

**Facturas de GB.** Cuando el agente responde el hilo del VOBO con un PDF por camión («10002 HUB.pdf», «CP 1001-26.pdf», «MN 1001-26.pdf»), el lector lee las facturas (`motor/pdftexto.py`, sin instalar nada) y deja un `facturas_….json` por correo. El Corredor liga cada factura a su camión del armado de ese día por códigos y cajas (`motor/facturas.py`): *exacto*, *parecido* (el armado cambió después) o *sin armado* (se liga sola cuando llegue el armado). Un camión puede llevar varias facturas (una por proveedor). Si el armado no tenía el número de factura, se lo pone, y así el estatus del predio la encuentra. La carta porte y el manifiesto vienen escaneados: solo se toma su número del nombre, por orden. Todo queda en `desp_factura_gb` (script `14_facturas.sql`) y en la pestaña **Hojas de ruta** (una por camión) cada una dice por dónde va con una sola barra: **Propuesta → VOBO pedido → Facturada → En predio → Despachada → Entregada** (la etapa es la de su factura más atrasada) y el siguiente paso. «En predio» y «Despachada» salen de los correos «Estatus de unidades» del predio (`v_desp_factura`, que también cuenta las facturas leídas del PDF); «Entregada» por ahora se marca a mano, factura por factura o el camión completo. Cada camión del armado se liga al camión del plan que lleva lo mismo (`17_liga_facturas.sql`), no por su número. Al abrir la hoja se ve cada factura con su etapa. También aparecen los camiones reales que no están en el plan («fuera del plan») y las facturas que no cuadraron con ningún camión del armado.

**Facturas anuladas.** Si el correo que trae la factura nueva dice «Anular X / Correcta Y», la X queda anotada como anulada: no se borra, deja de contar en su camión y se ve en su historial. Sin esa instrucción escrita no se anula nada, aunque un camión tenga dos facturas (a veces lleva una por proveedor). Dónde se ve y qué hacer: [procesos_puntuales.md](procesos_puntuales.md).

**Prioridad de los camiones y bitácora.** En la grilla del plan cada camión trae su prioridad en el día (por destino). Arrastrando su tarjeta (o con Subir, Bajar y «Pasar a otro día» en su panel) cambia de lugar o de día dentro del mismo destino. Si el día que recibe el camión se pasa de su cupo de plataformas, el motor acomoda la semana: el último camión del mismo destino (que no tenga factura) se va al día siguiente en primer lugar, y así hasta el sábado; lo que no cabe el sábado pasa a la semana siguiente (sus tarimas quedan «SIGUE EN FILA») y se avisa. Cada cambio se ve primero en la cuadrícula, sin guardar nada, y se guarda o se deshace en la barra de abajo; el panel «Qué cambia» enseña el acomodo y avisa si el transportista no tiene unidades, si la unidad o el VOBO ya estaban ligados a ese día, o si el día ya pasó. No se cambia de día un camión que ya tiene factura. El número de cuadro (#n) no cambia al reordenar, así que el ID del lote, la unidad, el VOBO y las facturas siguen ligados; al cambiar de día toma el siguiente cuadro libre de ese día. Todo queda en `desp_prioridad` (script `15_prioridad.sql`). Cada evento lleva su `origen`: lo que hace el Corredor (entra con la sesión `local-sistema`) es «sistema»; la pestaña Bitácora muestra solo lo que hizo una persona, con su usuario.

**Transportista a mano e imprevistos.** Un camión sin transportista sale con triángulo rojo: al tocarlo se elige entre los que tienen unidades libres ese día (`desp_asignar_transportista`, script `16_semana.sql`; queda como `ajuste_manual` en la bitácora). El imprevisto se pide con un formulario (qué entra, destino, clase, día, quién lo pide): el motor enseña en la cuadrícula dónde cabe y qué baja, sin tocar los camiones con factura ni cambiar a los transportistas ya asignados. Al guardarlo queda como versión nueva en borrador, hereda el orden de los camiones y sus tarimas se suman a la semana para la siguiente corrida del motor (`desp_ligar_imprevisto`); si ese borrador se descarta, sus tarimas se van con él.

Se configura en `datos_privados/correos/outlook.json` (`{"buzon": "<dirección>"}`) y usa los remitentes de `remitentes.json` (`repedido`, `booking`, `estatus`, `unidades`). Outlook clásico tiene que estar abierto con ese buzón agregado. Para no leerlo: `--sin-outlook`. Cuando TI dé el permiso de Graph, esto pasa a la nube.
