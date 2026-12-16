# Kanban PAMEX

Tablero web del proceso **PAMEX** (Intercompany FERCO): factura de cliente en Grupo Barro (GB) → orden de compra en el país destino, por **ID de Lote** y país.

Lee la tabla de control en **Supabase** (esquema `pamex`) y permite **aprobar** y **eliminar** lotes. El robot de UiPath (`PAMEX_Procesar` en modo `Crear`) procesa después los lotes aprobados.

## Pantallas

| Página | Qué muestra | Quién |
|---|---|---|
| `index.html` | Inicio de sesión (correo y contraseña de Supabase; solo usuarios invitados) | Todos |
| `menu.html` | **Menú principal** después de iniciar sesión: **Planificación** u **Operación** | Todos |
| `planificacion.html` | **Plan de despachos** Ciudad Hidalgo → Guatemala: correr el motor, ver el plan por día, destino y camión, KPIs, imprevistos, confirmar. Pestañas Correo, Pedido de flota, Tarimas, Cupos, Configuración y Bitácora (ver *Planificación* abajo) | lector (ver), aprobador y admin (correr, confirmar), admin (configuración) |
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

Arma el plan de despachos por día y camión (HUB Escuintla, Toto y entregas directas), de lunes a sábado, con reglas visibles: clases BOOKING > URGENTE > REPEDIDO > MUDANZA (un urgente se respeta aunque sea descontinuado; en lo no urgente, LINEA y ALINEA van antes que DESCONTINUADO; una tarima con 7 días de despacho esperando sube después de los urgentes), 23,500 kg estrictos por camión (las 21 tarimas son tope blando: para no dejar hueco manda el peso), un camión nunca mezcla destinos e imprevistos que bajan lo mínimo de menor clase. Una persona siempre confirma el plan.

- **Cupo**: un número de plataformas por día para toda la operación (meta 15, incluye entregas directas y mudanza; cada ajuste lleva causa) y un tope semanal (90). El motor reparte las plataformas del día entre destinos por prioridad.
- **Pedido de flota**: el motor sugiere cuántos camiones pedir a cada transportista por día y destino (más barato primero, hasta el tope de unidades por día de cada uno). En la pestaña se ajusta, se lleva el estado (tentativo → firme → enviado → confirmado) y se capturan las unidades que confirma el transportista, ligadas a cada camión del plan.
- **Tarifas**: catálogo con vigencia e interruptor activo (flete por destino y transportista, custodio, despacho por marca, declaración por CP, tipo de cambio). Una tarifa nueva es una fila nueva; cada plan guarda las tarifas con las que se costeó.

- **Motor** (`motor/`): Python + pandas, determinístico y puro (entra tarimas + parámetros, sale plan + KPIs + log).
- **`/api/planificar`** (`api/planificar.py`): función Python en Vercel. No lee ni escribe la base y no usa secretos; solo atiende a usuarios con sesión y rol en el módulo (lo valida con `pamex.rol_actual()` y el token del usuario). La página guarda el resultado con las funciones `pamex.desp_*`.
- **Base**: `Supabase/07_planificacion_despachos.sql` crea `desp_tarima`, `desp_cupo`, `desp_config`, `desp_tarifa`, `desp_transportista`, `desp_plan` (versionado: borrador → confirmado / descartado), `desp_plan_tarima`, `desp_pedido`, `desp_unidad`, `desp_disponibilidad`, `desp_peso` y `desp_evento`, con RLS y funciones que validan el rol. Los montos de tarifas y los transportistas se cargan en Configuración (no van en el repositorio).
- **Tarimas**: salen del **repedido** de Resurtido (una por pallet), desde el correo o subiendo el Excel; booking, directas y mudanza se cargan con CSV. El peso del repedido falla en algunos SKU, así que manda el kg por caja aprendido de los armados (`desp_peso`) y la pantalla dice cuáles siguen sin confirmar.
- **Flota disponible**: la registra una persona por transportista y día (`desp_disponibilidad`); manda sobre el tope normal y 0 significa que ese día no carga. Las unidades confirmadas (piloto, cabezal, TC) se leen del correo, de texto pegado o de un Excel, también cuando cancelan una.
- **Correo** (`/api/correo`): lee en solo lectura el buzón de Importaciones con Microsoft Graph y devuelve propuestas. El servidor lo revisa solo cada 30 minutos (`/api/lectura`) y la pestaña muestra cuántas faltan por confirmar. Permisos y variables en [docs/conexion_graph.md](docs/conexion_graph.md). Sin esas variables, todo lo demás funciona subiendo archivos.

Pruebas y prueba local:

```
python -m venv .venv && .venv\Scripts\pip install -r requirements.txt -r requirements-dev.txt
.venv\Scripts\python -m pytest
.venv\Scripts\python tools\dev_server.py --simulado      # http://localhost:3001/planificacion.html?simulado=1
```

La regresión S49 (`tests/test_regresion_s49.py`) usa los armados y repedidos reales en `datos_privados/`, que **no se suben** (el repositorio es público); sin ellos se omite.

## Seguridad

- La página usa **solo la clave publishable** de Supabase (`public/config.js`), que es pública por diseño. **Nunca** se pone la `service_role` ni una `sb_secret_`.
- Sin sesión de un usuario con rol en `pamex.usuarios_modulo`, la RLS no devuelve datos.
- Aprobar y eliminar los valida la **base de datos** (rol, estado 1, sin errores, sin documentos). Los botones solo son una ayuda.
- Tres endpoints de servidor. Dos piden sesión y rol y no escriben en la base: `/api/planificar` (motor, sin secretos) y `/api/correo` (solo aprobador y admin; sus credenciales de Graph viven en variables de Vercel). El tercero, `/api/lectura`, lo llama Supabase cada 30 minutos con una clave propia y solo puede dejar propuestas en `pamex.desp_lectura`; una persona las confirma. El kanban no dispara al robot; el robot se programa en el Orchestrator.
- Encabezados de seguridad y CSP en `vercel.json`.
- Todo texto que viene de la base se escapa antes de mostrarse.

## Requisitos en Supabase (una sola vez)

1. **Exponer el esquema `pamex`**: *Project Settings → Data API → Exposed schemas* → agregar `pamex`. Sin esto aparece «El esquema pamex no está expuesto».
2. **Desactivar el registro abierto**: *Authentication → Sign In / Providers* → desactivar *Allow new users to sign up*.
3. **Invitar usuarios**: *Authentication → Users → Invite user*. Luego un admin les asigna rol en `usuarios.html`.
4. **URL del sitio**: *Authentication → URL Configuration* → *Site URL* = la URL de Vercel (para los correos de invitación y de cambio de contraseña).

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
public/planificacion.html plan de despachos (planificacion.js, planificacion_entradas.js)
api/planificar.py      función Python en Vercel: corre el motor
api/correo.py          función Python en Vercel: lee el buzón e interpreta repedidos y unidades
api/lectura.py         función Python en Vercel: lectura automática del buzón, sin nadie conectado
docs/conexion_graph.md permisos y variables para conectar el buzón
motor/                 motor de despachos (motor.py, servicio.py, kpis.py, flota.py, graph.py, correo.py, unidades.py, lectores de armados y repedido)
Supabase/07_planificacion_despachos.sql tablas y funciones de Planificación
Supabase/09_lectura_automatica.sql lectura del correo cada 30 minutos (tabla, clave y reloj)
tests/                 pruebas del motor, de la API, de las reglas del 14/12 y regresión S49
tools/                 servidor local y base simulada para probar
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
