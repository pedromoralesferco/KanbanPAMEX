# Kanban PAMEX

Tablero web del proceso **PAMEX** (Intercompany FERCO): factura de cliente en Grupo Barro (GB) → orden de compra en el país destino, por **ID de Lote** y país.

Lee la tabla de control en **Supabase** (esquema `pamex`) y permite **aprobar** y **eliminar** lotes. El robot de UiPath (`PAMEX_Procesar` en modo `Crear`) procesa después los lotes aprobados.

## Pantallas

| Página | Qué muestra | Quién |
|---|---|---|
| `index.html` | Inicio de sesión (correo y contraseña de Supabase; solo usuarios invitados) | Todos |
| `menu.html` | **Menú principal** después de iniciar sesión: **Planificación** u **Operación** | Todos |
| `planificacion.html` | Módulo de Planificación (en construcción) | lector, aprobador, admin |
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

## Seguridad

- La página usa **solo la clave publishable** de Supabase (`public/config.js`), que es pública por diseño. **Nunca** se pone la `service_role` ni una `sb_secret_`.
- Sin sesión de un usuario con rol en `pamex.usuarios_modulo`, la RLS no devuelve datos.
- Aprobar y eliminar los valida la **base de datos** (rol, estado 1, sin errores, sin documentos). Los botones solo son una ayuda.
- No hay endpoints de servidor (`/api`): el kanban no dispara al robot. El robot se programa en el Orchestrator.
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
3. *Deploy*. No se necesitan variables de entorno.

## Probar en local

Cualquier servidor estático sobre la carpeta `public`, por ejemplo `npx serve public`. Abrir `index.html`.

## Archivos

```
public/index.html      inicio de sesión
public/menu.html       menú principal: Planificación / Operación
public/planificacion.html módulo de Planificación (en construcción)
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
