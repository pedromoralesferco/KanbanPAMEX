# Kanban PAMEX

Tablero web del proceso **PAMEX** (Intercompany FERCO): factura de cliente en Grupo Barro (GB) → orden de compra en el país destino, por **ID de Lote** y país.

Lee la tabla de control en **Supabase** (esquema `pamex`) y permite **aprobar** y **eliminar** lotes. El robot de UiPath (`PAMEX_Procesar` en modo `Crear`) procesa después los lotes aprobados.

## Pantallas

| Página | Qué muestra | Quién |
|---|---|---|
| `index.html` | Inicio de sesión (correo y contraseña de Supabase; solo usuarios invitados) | Todos |
| `menu.html` | **Menú principal** después de iniciar sesión: **Planificación** u **Operación** | Todos |
| `planificacion.html` | **Planificación** Ciudad Hidalgo → Guatemala. La pestaña **Semana** tiene el plan por día, destino y camión, una tarjeta por camión que se arrastra para cambiar su prioridad o su día, y un triángulo donde falta un dato (ahí mismo se completa). El cupo se cambia en el encabezado del día; abajo están correr el motor, capacidad, imprevisto y confirmar. **Hojas de ruta** junta lotes, VOBO y facturas: una hoja de ruta es un camión, con su etapa (propuesta → VOBO pedido → facturada → en predio → despachada → entregada) y, al abrirla, su carga, lote, unidad, facturas e historial. El correo del VOBO junta los camiones de un transportista en un día; cada factura vuelve a su hoja por lo que lleva, no por su número. **Entradas** dice qué alimentó al motor y si llegó bien: buzón y carpeta, tarimas por corte (la lista completa al buscar), OV y OFC faltantes, la lista de mudanza si está encendida y las cargas a mano. **Ajustes** tiene transportistas, fletes, otros costos por camión y las reglas del motor (ahí se enciende la mudanza). **Bitácora** es otra pestaña: todo lo que hizo una persona, con buscador. Al entrar, la app abre el último módulo usado en esa computadora (ver *Planificación* abajo) | lector (ver), aprobador y admin (correr, confirmar), admin (configuración) |
| `kanban.html` · Tablero (Operación) | Columnas **Pendiente → Factura GB → OC destino → Completado**; una tarjeta por lote con semáforo, aprobación, documentos y último error. Detalle con las líneas del CSV, la validación y los errores | lector, aprobador, admin |
| `kanban.html` · Cargas | **Subir plantilla** (CSV con `;` o `,`): vista previa por lote y envío con `pamex.registrar_carga`. Lista de cargas con su estado (Recibida → Procesando → Cargada / Parcial / Rechazada) y el mensaje del robot por fila. Descarga de la plantilla vacía | lector (ver), aprobador y admin (subir y borrar) |
| `kanban.html` · Saldos | Vista `v_saldos`: pedido, saldo en SAP, tomado por PAMEX, en cola y alerta, por OV y OFC | lector, aprobador, admin |
| `usuarios.html` | Asignar o quitar roles del módulo | admin |

| Acción | lector | aprobador | admin |
|---|---|---|---|
| Ver tablero, detalle y saldos | Sí | Sí | Sí |
| Aprobar un lote (`pamex.aprobar_lote`) | No | Sí | Sí |
| Eliminar un lote no aprobado (`pamex.eliminar_lote`) | No | Sí | Sí |
| Subir plantilla (`pamex.registrar_carga`) y borrar una carga Recibida o Rechazada (`pamex.eliminar_carga`) | No | Sí | Sí |
| Reabrir una carga trabada en Procesando más de 15 min (`pamex.reabrir_carga`) | No | No | Sí |
| Gestionar usuarios (`pamex.asignar_rol`, `pamex.desactivar_usuario`) | No | No | Sí |

**Carga del CSV** (acordado con Pedro Pablo el 2026-12-08): el navegador solo separa el CSV en filas y las guarda tal como vienen en `pamex.carga_filas` (staging). El robot `PAMEX_Cargar` (disparador cada 5 minutos en Orchestrator) las valida contra SAP con las mismas reglas de siempre y pasa los lotes correctos al tablero en Pendiente. Requiere `Supabase/06_carga_csv.sql`.

## Planificación (motor de despachos)

| Acción | lector | operador | admin |
|---|---|---|---|
| Ver el plan, las hojas de ruta y la Bitácora | Sí | Sí | Sí |
| Cupos, motor, imprevistos, mover camiones, confirmar, hojas de ruta | No | Sí | Sí |
| Cambiar Ajustes (reglas, tarifas, transportistas) y dar acceso a usuarios | No | No | Sí |

Estos permisos son propios de Planificación (`pamex.desp_usuario`) y no tienen que ver con los de Operación (`pamex.usuarios_modulo`): cada módulo da y quita los suyos. Los de Planificación se dan en Ajustes → Usuarios y cada cambio queda en la Bitácora.

Arma el plan de despachos por día y camión (HUB Escuintla, Toto y entregas directas), de lunes a sábado, con reglas visibles: clases BOOKING > URGENTE > REPEDIDO > MUDANZA (un urgente se respeta aunque sea descontinuado; en lo no urgente, LINEA y ALINEA van antes que DESCONTINUADO; una tarima con 7 días de despacho esperando sube después de los urgentes), 23,500 kg estrictos por camión (las 21 tarimas son tope blando: para no dejar hueco manda el peso), un camión nunca mezcla destinos e imprevistos que bajan lo mínimo de menor clase. Una persona siempre confirma el plan.

- **Cupo**: un número de plataformas por día para toda la operación (meta 15, incluye entregas directas; cada ajuste lleva causa) y un tope semanal de seis días. Con la mudanza encendida la meta es 20 y el tope 120: de 12 a 15 son de prioridades (todo lo que no es mudanza) y el resto de mudanza: las prioridades nunca pasan de 15, la mudanza toma además lo que las prioridades no llenan y va en cuadros aparte (M1, M2…). El motor reparte las plataformas del día entre destinos por prioridad.
- **Flota**: el motor reparte los camiones entre transportistas (más barato primero, hasta las unidades que cada uno tiene ese día: Semana → Capacidad). El pedido real es el correo del VOBO de cada hoja de ruta, así que no hay estados de pedido que mantener a mano. Las unidades que confirma el transportista se capturan en la hoja de ruta (Unidades), ligadas a cada camión del plan; la fila de `desp_pedido` se crea sola.
- **Tarifas**: catálogo con vigencia e interruptor activo (flete por destino y transportista, custodio, despacho por marca, declaración por CP, tipo de cambio). Una tarifa nueva es una fila nueva; cada plan guarda las tarifas con las que se costeó.

- **Motor** (`motor/`): Python + pandas, determinístico y puro (entra tarimas + parámetros, sale plan + KPIs + log).
- **`/api/planificar`** (`api/planificar.py`): función Python en Vercel. No lee ni escribe la base y no usa secretos; solo atiende a usuarios con sesión y rol en el módulo (lo valida con `pamex.desp_rol_actual()` y el token del usuario). La página guarda el resultado con las funciones `pamex.desp_*`.
- **Base**: `Supabase/07_planificacion_despachos.sql` crea `desp_tarima`, `desp_cupo`, `desp_config`, `desp_tarifa`, `desp_transportista`, `desp_plan` (versionado: borrador → confirmado / descartado), `desp_plan_tarima`, `desp_pedido`, `desp_unidad`, `desp_disponibilidad`, `desp_peso` y `desp_evento`, con RLS y funciones que validan el rol. Los montos de tarifas y los transportistas se cargan en Ajustes (no van en el repositorio).
- **Tarimas**: salen del **repedido** de Resurtido (una por pallet), desde el correo o subiendo el Excel. Es la fuente con la que se lanza. Las **órdenes abiertas del BI** (`motor/backlog.py`) ya se pueden cargar para el HUB y Totonicapán, y solo cubren lo que el Excel no trajo; más adelante lo van a reemplazar. El **consolidado de booking** entra solo del correo cuando trae la tabla con SKU (`motor/booking.py`); el resto del booking y las directas se cargan con CSV (todo en Entradas; la mudanza también, si está encendida). El peso del repedido falla en algunos SKU, así que manda el kg por caja aprendido de los armados (`desp_peso`) y la pantalla dice cuáles siguen sin confirmar.
- **Flota disponible**: la registra una persona por transportista y día (`desp_disponibilidad`); manda sobre el tope normal y 0 significa que ese día no carga. Las unidades confirmadas (piloto, cabezal, TC) se leen del correo, de texto pegado o de un Excel, también cuando cancelan una.
- **Correo** (`/api/correo`): lee en solo lectura el buzón de Importaciones con Microsoft Graph y devuelve propuestas. El servidor lo revisa solo: `/api/buzon` carga cada 5 minutos repedidos, booking, armados, facturas, anulaciones, VOBO enviados y estatus, y `/api/lectura` deja cada 30 minutos las unidades como propuesta. En la versión local eso lo hace Outlook. Permisos y variables en [docs/conexion_graph.md](docs/conexion_graph.md). Sin esas variables, todo lo demás funciona subiendo archivos.
- **Lotes** (dentro de Hojas de ruta): cada cuadro (camión) del plan es un lote de Operación, una línea por OV, OFC y artículo con las columnas de `PlantillaPAMEX.csv` (vista `pamex.v_desp_lote`, requiere `Supabase/11_lotes.sql`). La OV de GB y la OFC se aprenden de los armados (columnas OV y OFERTA) o se escriben una vez por repedido y marca. La mudanza también lleva factura de GB: si sus tarimas no traen OV y OFC, se escriben por semana, destino y marca (`MUDANZA 2026-S51 HUB`). El CSV se descarga con el plan confirmado y solo lleva cuadros completos; no se manda nada solo a Operación.
- **Mudanza**: vaciado de la bodega de Ciudad Hidalgo al HUB. Es temporal, así que es un anexo con su interruptor en Ajustes (`mudanza_activa`) y su lista en Entradas, **apagado por defecto**: apagada, el motor ignora su lista y el plan es el mismo que si no existiera. Encendida, usa los cuadros que sobran, aparte (M1, M2…) y por antigüedad. `cupo_mudanza_operador2` suma cuadros de un segundo operador (0 hasta confirmarlo). Pendiente para cuando se encienda: rellenar con mudanza los huecos de los cuadros de prioridades.
- **Un solo plan**: no hay escenarios para comparar. Cuando cambian los datos, el motor arma solo el mejor plan que encuentra con los cupos, reglas, tarifas y flota vigentes (`desp_plan.escenario = 'base'`, `Supabase/10_escenarios.sql`) y reemplaza su borrador. Si hace falta, una persona lo ajusta en la grilla (prioridad, día, cupo, imprevistos) y cada ajuste queda en la bitácora. Un borrador con ajustes a mano ya no se reemplaza: la pantalla avisa que llegaron datos nuevos y una persona decide correr el motor. La bitácora nunca se borra con un plan. En la computadora lo corre `tools/local/corredor.py`; en la nube, `/api/motor` (`Supabase/18_motor_automatico.sql`), preparado pero sin publicar: [docs/publicar.md](docs/publicar.md).
- **Semana empezada**: el motor planifica desde el primer día que todavía se puede mover. Un día se cierra a las 4 pm del anterior (se costea), y hoy solo cuenta si un plan hecho antes de su cierre ya le había puesto camiones. Una semana terminada se arma completa.
- **Se ve antes de guardar**: al cerrar un día o cambiar su cupo, el motor reacomoda la semana y enseña cómo queda (`servicio.reacomodar`); los camiones con factura, los que ya salieron y los días ya costeados no se tocan. Los que cambian salen en celeste con lo que les cambió («mar 5 → mié 6», «entran 2»); lo mismo al meter un imprevisto, mover un camión o correr el motor. Si el plan estaba confirmado, sigue vigente hasta confirmar el borrador nuevo.
- **Procesos puntuales**: lo que no pasa siempre (una factura anulada, un imprevisto, un armado corregido), con lo que hace la app, lo que le toca a una persona y dónde queda el rastro: [docs/procesos_puntuales.md](docs/procesos_puntuales.md).
- **Versión 2.0 (propuesta, sin construir)**: lo que la hoja de ruta todavía resuelve solo por correo (carta porte y manifiesto, aduana, custodia, descarga y llegada) y en qué orden conviene hacerlo: [docs/version_2.md](docs/version_2.md).
- **En esta computadora**: `PlanificacionLocal.cmd` abre todo con base propia, carpeta de entradas y el motor automático. Ver [docs/local.md](docs/local.md).

Pruebas y prueba local:

```
python -m venv .venv && .venv\Scripts\pip install -r requirements.txt -r requirements-dev.txt
.venv\Scripts\python -m pytest
.venv\Scripts\python tools\dev_server.py --simulado      # http://localhost:3001/planificacion.html?simulado=1
```

La regresión S49 (`tests/test_regresion_s49.py`) usa los armados y repedidos reales en `datos_privados/`, que **no se suben** (el repositorio es público); sin ellos se omite.

## Seguridad

- La página usa **solo la clave publishable** de Supabase (`public/config.js`), que es pública por diseño. **Nunca** se pone la `service_role` ni una `sb_secret_`.
- Sin sesión de un usuario con rol en `pamex.usuarios_modulo` (Operación) o `pamex.desp_usuario` (Planificación), la RLS no devuelve los datos de ese módulo.
- Aprobar y eliminar los valida la **base de datos** (rol, estado 1, sin errores, sin documentos). Los botones solo son una ayuda.
- Seis endpoints de servidor. Tres piden sesión y rol y no escriben en la base: `/api/planificar` (motor, sin secretos), `/api/correo` y `/api/vobo` (operador y admin de Planificación; sus credenciales de Graph viven en variables de Vercel). Otro, `/api/lectura`, lo llama Supabase cada 30 minutos con una clave propia y solo puede dejar propuestas en `pamex.desp_lectura`; una persona las confirma. `/api/motor` también tiene clave propia: solo lee lo que el motor necesita y guarda su borrador; no confirma planes ni toca uno ajustado a mano. `/api/buzon` usa esa misma clave y solo puede llamar una lista cerrada de funciones de carga (`Supabase/19_buzon_nube.sql`). El kanban no dispara al robot; el robot se programa en el Orchestrator.
- Encabezados de seguridad y CSP en `vercel.json`.
- Todo texto que viene de la base se escapa antes de mostrarse.

## Requisitos en Supabase (una sola vez)

1. **Exponer el esquema `pamex`**: *Project Settings → Data API → Exposed schemas* → agregar `pamex`. Sin esto aparece «El esquema pamex no está expuesto».
2. **Desactivar el registro abierto**: *Authentication → Sign In / Providers* → desactivar *Allow new users to sign up*.
3. **Crear las cuentas**: *Authentication → Users → Add user*, con contraseña temporal y el correo ya confirmado. La página pide cambiarla al entrar. Luego un admin asigna el rol en `usuarios.html`.
4. **URL del sitio**: *Authentication → URL Configuration* → *Site URL* = la URL de Vercel (para los correos de cambio de contraseña).

## Desplegar en Vercel

1. En Vercel: *Add New → Project → Import Git Repository* → `KanbanPAMEX`.
2. *Framework Preset*: **Other**. No hay build: `vercel.json` publica la carpeta `public`.
3. *Deploy*. Solo el correo necesita variables de entorno (ver `docs/conexion_graph.md`).

## Probar en local

Cualquier servidor estático sobre la carpeta `public`, por ejemplo `npx serve public`. Abrir `index.html`.

## Archivos

```
public/index.html      inicio de sesión
public/menu.html       menú principal: Planificación / Operación
public/planificacion.html plan de despachos (planificacion.js y un archivo por parte: _semana, _cambios, _prioridad, _imprevisto, _novedades, _vobo, _hojas, _lotes, _salidas, _entradas, _mudanza, _ajustes, _bitacora, _invitado; estilos en planificacion.css)
api/planificar.py      función Python en Vercel: corre el motor
api/correo.py          función Python en Vercel: lee el buzón e interpreta repedidos y unidades
api/vobo.py            función Python en Vercel: prepara el correo y el Excel del VOBO; no envía nada
api/lectura.py         función Python en Vercel: lectura automática del buzón, sin nadie conectado
api/buzon.py           función Python en Vercel: carga sola lo que llega al buzón, con el mismo lector que la computadora
api/motor.py           función Python en Vercel: el motor automático, sin nadie conectado
docs/publicar.md       pasos para publicar y qué falta
docs/version_2.md      cambios propuestos para la versión 2.0
docs/conexion_graph.md permisos y variables para conectar el buzón
motor/                 motor de despachos (motor.py, servicio.py, kpis.py, flota.py, graph.py, correo.py, unidades.py, lectores de armados, repedido y órdenes abiertas del BI)
Supabase/07_planificacion_despachos.sql tablas y funciones de Planificación
Supabase/09_lectura_automatica.sql lectura del correo cada 30 minutos (tabla, clave y reloj)
Supabase/10_escenarios.sql corrida automática del motor (un solo plan por semana)
Supabase/11_lotes.sql   el cuadro como lote de Operación (OV, OFC), lista de mudanza aparte y meta de cuadros por día
Supabase/12_salidas.sql armados y estatus del predio: qué tarimas ya salieron
Supabase/13_vobo.sql    VOBO pedido, por transportista y día
Supabase/14_facturas.sql facturas de GB, su etapa y las anuladas
Supabase/15_prioridad.sql prioridad y día de cada camión, y quién hizo cada cambio
Supabase/16_semana.sql  asignar transportista a mano y conservar los imprevistos
Supabase/17_liga_facturas.sql liga cada factura al camión del plan por lo que lleva
Supabase/18_motor_automatico.sql el motor corre solo en la nube (clave y reloj)
Supabase/19_buzon_nube.sql el buzón se carga solo en la nube (memoria, lista cerrada y reloj)
Supabase/20_bitacora.sql cada cambio queda registrado con lo que había antes
Supabase/21_permisos.sql usuarios y roles propios de Planificación, aparte de los de Operación
PlanificacionLocal.cmd abre Planificación en esta computadora (docs/local.md)
tests/                 pruebas del motor, de la API, de las reglas del 14/12 y regresión S49
tools/                 servidor local y base simulada para probar
tools/local/           base local (Postgres embebido), carpeta de entradas, motor automático y enlace de solo lectura
public/kanban.html     tablero, detalle, cargas y saldos (kanban.js, cargas.js)
public/cargas.js      subir plantilla, vista previa y lista de cargas
public/PlantillaPAMEX.csv plantilla vacía para descargar
public/usuarios.html   roles del módulo (usuarios.js)
public/comun.js        sesión, rol, avisos y utilidades
public/config.js       URL de Supabase y clave publishable
public/estilo.css      estilos
public/supabase.min.js @supabase/supabase-js 2.110.7 (UMD), incluido para no depender de un CDN
vercel.json            salida estática y encabezados de seguridad
```
