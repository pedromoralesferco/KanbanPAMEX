# Publicar Planificación

Todo está preparado en el repositorio, pero **nada de esto se ha ejecutado**: la app sigue solo en la computadora local. Los pasos van en orden.

## 1. Base (Supabase, editor SQL)

1. Respaldo de la base antes de empezar.
2. Correr en este orden: `07`, `09`, `10`, `11`, `12`, `13`, `14`, `15`, `16`, `17`, `18`, `19`, `20` y `21` de la carpeta `Supabase/`. Todos se pueden repetir; el `21` siempre al final.
3. Correr los dos archivos iniciales de `datos_privados/` (transportistas con sus tarifas, y pesos por caja). No van en el repositorio.
4. Dar rol en Planificación → Ajustes → Usuarios (es aparte del de Operación) a quien vaya a entrar: lector (ve), operador (corre y confirma) o admin (cambia reglas y tarifas).

## 2. Sitio (Vercel)

1. Variables de entorno, todas *Sensitive* y solo en *Production*:

   | Variable | Para qué | De dónde sale |
   |---|---|---|
   | `MOTOR_CLAVE` | El motor automático y la carga del buzón | La crea `18_motor_automatico.sql`; el propio archivo dice cómo copiarla |
   | `LECTOR_CLAVE` | Las unidades que confirman los transportistas | La crea `09_lectura_automatica.sql` |
   | Las de Microsoft Graph | Leer el buzón | [conexion_graph.md](conexion_graph.md), las entrega TI |

2. Integrar la rama a `main`. Vercel publica solo.
3. Programar los tres relojes en Supabase, con la dirección definitiva del sitio: están al final de `09`, `18` y `19`.

## 3. Comprobar

- Entrar con un usuario de cada rol. El lector no debe poder guardar nada.
- `select * from pamex.desp_motor;` debe tener hora reciente y `error` vacío.
- `select leido_en, error, archivos from pamex.desp_buzon;` debe tener hora reciente y `error` vacío. La primera vez se pone al día con tres semanas de correo y puede tardar varias vueltas.
- Comparar una semana ya cerrada con lo que muestra la computadora: mismos armados, facturas y anuladas.
- Cambiar un cupo de una semana futura: a los 5 minutos aparece el borrador nuevo.
- Confirmar un plan de prueba y descartarlo.

Si algo sale mal: apagar los tres relojes (`cron.unschedule`) y volver al despliegue anterior en Vercel. Las tablas de Operación no se tocan.

## Qué falta para que en la nube haga lo mismo que en la computadora

| Dato | En la computadora | En la nube |
|---|---|---|
| Repedidos, booking con tabla, armados, facturas de GB, anulaciones, VOBO enviados y estatus del predio | Solos, del Outlook | Solos, por Graph: `api/buzon.py`, listo y probado con correos inventados. Falta el permiso de TI para probarlo con el buzón real |
| Unidades de los transportistas | A mano en la hoja de ruta | Llegan por Graph como propuesta y una persona las confirma (`api/lectura.py`). Mismo permiso |
| Órdenes abiertas del BI | Archivo en la carpeta de entradas | No hace falta para lanzar: se arranca con el Excel de repedido. La consulta ya separa HUB y Totonicapán. Para que entre sola, la base de la app necesita leer las tablas del BI |
| Booking que llega como imagen o sin SKU, y entregas directas | A mano, en Entradas | Igual. El de Proyectos entra solo cuando manden la tabla en el correo: basta agregar su remitente en `booking` |
| Cupo del HUB | A mano (sin dato, la meta del día) | Igual. Falta que el HUB mande una tabla fija |
| Descarga en destino | Se marca a mano en la hoja de ruta | Igual. Falta que Importaciones mande su control por correo |
| Correo del VOBO | «Pedir VOBO» en la hoja de ruta: vista previa y borrador en Outlook con el Excel adjunto | Igual, con `api/vobo.py`: vista previa, descarga del Excel y correo ya escrito (la persona adjunta el Excel y envía). Los destinatarios y la seguridad salen del último VOBO, cuando esté el permiso del buzón |
| Cuentas de las personas | No hacen falta | Correo y contraseña. Quien administra Supabase crea cada cuenta con contraseña temporal (*Authentication → Users → Add user*, con el correo ya confirmado) y la página pide cambiarla al entrar. No usar *Invite user*: el correo propio de Supabase solo llega a su equipo, hasta 2 por hora, y Microsoft puede gastar el enlace al revisarlo |
| Motor automático | `tools/local/corredor.py` | `api/motor.py`, listo y probado con la base local |

Sin armados ni facturas, las hojas de ruta no avanzan solas. Por eso conviene publicar cuando esté el permiso del buzón, no antes.
