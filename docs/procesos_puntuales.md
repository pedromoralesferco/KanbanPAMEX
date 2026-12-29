# Procesos puntuales

Cosas que no pasan en todos los despachos, pero pasan. Para cada una: cómo se reconoce, qué hace la app, qué le toca a una persona y dónde queda el rastro.

| Proceso | Quién lo inicia | Dónde se ve |
|---|---|---|
| [Anulación de una factura de GB](#anulación-de-una-factura-de-gb) | Importaciones, por correo | Semana → triángulo del camión, Hojas de ruta → Facturas anuladas, Bitácora |
| Cambio de prioridad o de día de un camión | Una persona, en la grilla de Semana | Bitácora e historial de la hoja de ruta. Ver [local.md](local.md) |
| Imprevisto (carga que entra con el plan ya hecho) | Una persona, con el botón «Imprevisto» de Semana | Versión nueva del plan y Bitácora |
| Armado corregido después de enviarlo | Importaciones, con otra versión del Excel | La versión nueva reemplaza a la anterior; si ya había factura, sale como «parecido» |
| Dos facturas en un mismo camión | El agente, cuando la carga es de dos proveedores | Hoja de ruta → Facturas. **No es una anulación**: las dos cuentan |

## Anulación de una factura de GB

Una factura sale con un error (cajas, metros, un código, un cambio de carga) y se emite otra para el mismo camión. La carta porte y el manifiesto conservan su número y se vuelven a emitir con la factura nueva.

### Cómo pasa

1. Alguien ve el error: el agente, la bodega o Importaciones.
2. GB emite la factura nueva.
3. **Importaciones responde el hilo del VOBO** con el PDF de la factura nueva y escribe:

   > Anular factura 10001
   > Correcta 10002

4. El agente reenvía la carta porte y el manifiesto corregidos.
5. La agencia aduanal hace la declaración con la factura correcta.
6. El predio reporta el camión con la factura correcta en sus «Estatus de unidades».

### Qué hace la app sola

En la siguiente lectura del buzón (cada 5 minutos en la versión local):

- Anota la factura anulada, cuál es la correcta, la hora, el asunto y quién mandó el correo.
- La anulada **no se borra**, pero deja de contar: el camión toma la etapa de la correcta.
- Si el armado tenía el número anulado, lo cambia por el correcto. Así el motor sabe qué tarimas ya salieron.
- Deja un evento «factura anulada» en la bitácora. Si el correo se reenvía, no lo repite.

### Dónde se ve

| Lugar | Qué muestra |
|---|---|
| **Semana → triángulo del camión** | Mientras falte resolver algo de esa factura |
| **Hojas de ruta**, en el camión | La etiqueta «factura anulada». Al buscar el número anulado se encuentra su camión |
| **Hojas de ruta → Facturas anuladas** | Todas las de la semana: anulada, correcta, correo que la anuló y en qué quedó |
| **Historial** de la hoja de ruta | Cuándo llegó cada factura y cuándo se anuló |
| **Bitácora** | Hora del correo, quién lo mandó y el asunto |

El enlace compartido también muestra las anuladas, sin el asunto ni quién mandó el correo.

### Qué le toca a una persona

| Aviso | Qué hacer |
|---|---|
| **El predio todavía reporta la anulada** | Pedir al agente que corrija la factura en su reporte |
| **Falta recibir la factura correcta** | Pedir el PDF en el mismo hilo |

### Reglas

- **Solo cuenta lo escrito.** Hacen falta las dos partes, «Anular X» y «Correcta Y», en el correo que trae facturas en PDF. La app no deduce una anulación porque un camión tenga dos facturas o porque el predio deje de mencionar una.
- Una anulación solo toca facturas del mismo día, transportista y destino del hilo.
- Una anulación avisada por teléfono o en otro hilo no se registra: hay que escribirla en el hilo del VOBO.

### Piezas

`motor/facturas.py` (`anuladas`) lee la instrucción, `tools/local/outlook.py` trae el correo, `desp_anular_facturas` (`Supabase/14_facturas.sql`) la guarda en `desp_factura_gb` (`anulada_por`, `anulada_en`, `anulada_asunto`, `anulada_de`) y `v_desp_factura` la devuelve con estado `ANULADA`. La lectura automática solo existe en la versión local; al publicar, la hará el lector que reemplace a Outlook.
