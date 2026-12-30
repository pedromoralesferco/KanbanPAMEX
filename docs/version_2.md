# Versión 2.0: la hoja de ruta sin huecos

**Estado: propuesta. Nada de esta página está construido todavía.** La versión 1 es la que está publicada.

La versión 1 lleva el camión desde el plan hasta el predio. La 2.0 cubre lo que hoy sigue solo en el correo: carta porte y manifiesto, aduana, custodia, descarga y llegada.

## De dónde sale

El 30 de diciembre de 2026 se compararon 39 hilos de correo de Importaciones (HUB y Totonicapán, del 8 al 30 de diciembre) con lo que la app entrega en cada paso. Solo se leyó el buzón; no se revisaron las entregas directas ni otros meses.

| Paso en el correo | Versión 1 | Versión 2.0 |
|---|---|---|
| Pedir el VOBO con el armado | Sí. La seguridad se copia del VOBO anterior | [Cambio 3](#3-custodia-por-camión) |
| El agente responde el VOBO | No se registra | [Cambio 2](#2-etapas-de-vobo-recibido-y-aduana) |
| El transportista manda pilotos y placas | Sí, con confirmación de una persona | Igual |
| Pedir carta porte y manifiesto | No. Solo se leen las facturas | [Cambio 1](#1-correo-de-carta-porte-y-manifiesto) |
| Llegan la carta porte y el manifiesto, a veces corregidos | A medias: se guarda el número si viene con la factura | [Cambio 2](#2-etapas-de-vobo-recibido-y-aduana) |
| Declaración de aduana y pago de impuestos | No | [Cambio 2](#2-etapas-de-vobo-recibido-y-aduana) |
| Pedir los marchamos a la custodia | No | [Cambio 4](#4-tablas-de-marchamos-y-de-descarga) |
| Programar la descarga en la bodega | No | [Cambio 4](#4-tablas-de-marchamos-y-de-descarga) |
| Estatus del predio, despacho y anulaciones | Sí | Igual |
| Llegada a bodega | A mano | [Cambio 5](#5-llegada-automática) |

Lo que más pesó para ordenar los cambios:

- De la carta porte a la declaración de aduana pasan unas 17 horas (mediana), y en ese tiempo la app solo dice que espera el estatus del predio.
- En 8 de 38 hilos se reemitió alguna carta porte.
- En 6 de 27 VOBO la custodia no era la misma que en el anterior, que es de donde la copia la app.

## Cambios, en orden

### 1. Correo de carta porte y manifiesto

Es el hueco principal: el segundo correo de Importaciones, el que pide «proceder» con los dos documentos.

- **Qué hace**: prepara el correo de cada hoja de ruta con el armado ya facturado, las facturas en PDF, las unidades, el flete, la seguridad y las fechas. Igual que el VOBO, **una persona lo revisa y lo envía**.
- **Ya está en la app**: unidades (`desp_unidad`), flete (`desp_tarifa`) y armado.
- **Falta**: los PDF de las facturas. Hoy la app los lee cuando ya van en ese mismo correo y no los guarda, así que habría que subirlos antes.
- **Listo cuando**: el correo sale completo sin volver a escribir ningún dato, y no se puede preparar si falta una factura o una unidad.

### 2. Etapas de VOBO recibido y aduana

- **Qué hace**: agrega a la barra de etapas VOBO recibido, carta porte lista, declaración de aduana e impuestos pagados, leídas del buzón.
- **Correcciones**: una carta porte reemitida reemplaza a la anterior y las dos quedan en el historial, como ya pasa con las facturas anuladas.
- **Falta**: leer el Excel con que responde el agente (su nombre empieza con la fecha y hoy no se reconoce) y los correos de la agencia aduanal y de Pagos.
- **Listo cuando**: cada camión dice en qué documento está y desde cuándo.

### 3. Custodia por camión

- **Qué hace**: cada camión guarda su custodia. La app propone la del VOBO anterior y pide confirmarla antes de preparar el correo.
- **Falta**: el dato por camión y la lista de custodios en Ajustes.
- **Listo cuando**: ningún correo sale con una custodia sin confirmar, y cada cambio queda en la Bitácora.

### 4. Tablas de marchamos y de descarga

- **Qué hace**: arma, listas para enviar, la solicitud de marchamos (piloto, placa, factura y carta porte) y la programación de descarga de la bodega.
- **Falta**: para la descarga, la hora, el tipo de mercadería y la orden de compra (OC). El tablero de Operación ya guarda la OC destino de cada lote, pero la hoja de ruta no la muestra; hay que confirmar que es la misma que pide la bodega.
- **Listo cuando**: las dos tablas salen de los mismos datos de la hoja de ruta.

### 5. Llegada automática

- **Qué hace**: marca la entrega cuando la custodia avisa por correo que la unidad llegó a la bodega.
- **Límite conocido**: en la muestra solo hubo aviso para 24 de las 61 placas pedidas a ese custodio. La marca a mano se queda.
- **Listo cuando**: la entrega se marca sola si hay aviso, y se distingue de la que marcó una persona.

## Qué hace falta antes de empezar

| Qué | Quién | Para qué cambio |
|---|---|---|
| Confirmar de dónde se bajan las facturas de GB | Importaciones | 1 |
| Conectar el buzón en la nube ([conexion_graph.md](conexion_graph.md)) | TI y Estrategia | 2 y 5 |
| Lista de custodios y quién decide la de cada camión | Importaciones | 3 |
| Si la OC es la del tablero de Operación, y de dónde salen la hora y la mercadería | Importaciones y bodega | 4 |
| Aprobar las imágenes de cada pantalla antes de cambiarla | Estrategia | Todos |

## Reglas que no cambian

- La app prepara correos; no los envía.
- Una hoja de ruta es un camión.
- Todo cambio queda en la Bitácora con lo que había antes.
- Lo que se lee de un correo y no es seguro queda como propuesta hasta que una persona lo confirma.

## Fuera de la 2.0

Facturas de flete, seguridad y agencia aduanal, producto faltante o cruzado y ajustes posteriores a la entrega. También aparecen en el correo, pero son posteriores a la hoja de ruta.
