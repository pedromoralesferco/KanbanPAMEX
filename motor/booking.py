"""Consolidado de booking (correo de Resurtido o de Proyectos) → tarimas BOOKING, con su OV y su OFC.

Se lee la tabla del cuerpo del correo: destino, OV de GB, SKU, oferta de compra, marca, pallets y cajas. Sin SKU, o con la tabla como
imagen, no hay qué planificar: se avisa en Entradas para que lo reenvíen o se capture, en vez de perderse.
"""
from __future__ import annotations

import json
import re

import pandas as pd

from . import correo
from .escenarios import semana_de
from .repedido import PROVEEDOR, _repartir
from .unidades import plano

PREFIJO = "booking_"                                    # así deja el lector del buzón el cuerpo del correo
MAX_PALLETS = 500
# encabezado de la tabla (sin acentos ni puntos) → dato
COLUMNAS = (("ov", r"^O ?V\b|ORDEN DE VENTA"), ("ofc", r"OFERTA|^O ?F ?C\b"), ("codigo", r"^SKU\b|^CODIGO"), ("destino", r"^DESTINO"),
            ("marca", r"MARCA|PROVEEDOR"), ("pallets", r"PALLET|TARIMA"), ("cajas", r"^CAJAS"), ("descripcion", r"^DESCRIPCION"))
OBLIGATORIAS = {"ov": "la OV", "codigo": "el SKU", "destino": "el destino", "pallets": "los pallets", "cajas": "las cajas"}


def es_booking(asunto: str) -> bool:
    """Solo el original: las respuestas repiten la misma tabla."""
    return bool(re.match(r"^\s*CONSOLIDADO (DE )?BOOKING\b", plano(asunto or "")))


def _limpio(c) -> str:
    return " ".join(str(c or "").replace("\xa0", " ").split())


def _entero(v: str) -> int | None:
    s = re.sub(r"[,\s]", "", v)
    return int(float(s)) if re.fullmatch(r"\d+(\.0+)?", s) and float(s) > 0 else None


def _encabezado(fila: list[str]) -> dict:
    out = {}
    for i, c in enumerate(fila):
        t = " ".join(plano(_limpio(c)).replace(".", " ").split())
        campo = next((k for k, patron in COLUMNAS if k not in out and re.search(patron, t)), None)
        if campo:
            out[campo] = i
    return out


def leer(asunto: str, recibido: str, html: str, pesos: dict | None = None) -> dict:
    """{"tipo": "tarimas", "tarimas", "fuente", "semana", "avisos", "resumen"}. Lanza ValueError con un mensaje para la persona."""
    pesos = pesos or {}
    llego = pd.Timestamp(recibido)
    llego = (llego.tz_convert(None) if llego.tzinfo else llego) + correo.HORA_LOCAL
    mejor, filas = {}, []
    for t in correo._leer_html(html).tablas:
        for i, f in enumerate(t):
            e = _encabezado(f)
            if len(e) > len(mejor):
                mejor, filas = e, t[i + 1:]
    if len(mejor) < 2:
        raise ValueError("El booking no trae una tabla que se pueda leer (viene como imagen o como enlace). Pida la tabla en el correo o cárguelo a mano.")
    faltan = [v for k, v in OBLIGATORIAS.items() if k not in mejor]
    if faltan:
        raise ValueError(f"A la tabla del booking le falta {', '.join(faltan)}. Pídala con esas columnas o cárguelo a mano.")
    ref, disponible = f"BOOK {llego:%d-%m}", correo.disponible_desde(llego)
    out, avisos, n = [], [], {}
    for f in filas:
        r = {k: _limpio(f[i]) if i < len(f) else "" for k, i in mejor.items()}
        if not r["ov"] and not r["codigo"]:
            continue
        cual = f"{r['codigo'] or 'sin SKU'} de la OV {r['ov'] or '—'}"
        destino, pallets, cajas = correo.destino_de(r["destino"]), _entero(r["pallets"]), _entero(r["cajas"])
        if not re.fullmatch(r"\d{1,6}", r["codigo"]) or not re.fullmatch(r"\d{1,12}", r["ov"]):
            avisos.append(f"{cual}: el SKU y la OV tienen que ser números, no se carga")
            continue
        cod = r["codigo"].zfill(6)
        if not destino:
            avisos.append(f"{cual}: destino «{r['destino']}» fuera del plan, no se carga")
        elif not pallets or not cajas or pallets > MAX_PALLETS:
            avisos.append(f"{cual}: revise los pallets y las cajas, no se carga")
        elif not pesos.get(cod):
            avisos.append(f"{cual}: sin peso en los armados, no se carga; cárguelo a mano con su peso")
        else:
            marca = " ".join(r.get("marca", "").upper().split())
            ofc = r.get("ofc", "")
            for c in _repartir(cajas, pallets):
                k = (destino, r["ov"], cod)
                n[k] = n.get(k, 0) + 1
                out.append({"tarima_id": f"{destino} {ref} {r['ov']} {cod}-{n[k]}", "codigo": cod, "descripcion": r.get("descripcion") or cod,
                            "proveedor": PROVEEDOR.get(marca, marca) or "SIN MARCA", "ov": r["ov"], "ofc": ofc if re.fullmatch(r"\d{1,12}", ofc) else None,
                            "pais": "GT", "cajas": c, "peso_bruto": round(float(pesos[cod]) * c, 2), "destino": destino, "tipo": "BOOKING",
                            "referencia": ref, "disponible": disponible})
    if not out:
        raise ValueError("Del booking no se pudo cargar nada: " + ("; ".join(avisos) or "la tabla está vacía") + ".")
    return {"tipo": "tarimas", "tarimas": out, "fuente": f"booking {llego:%Y-%m-%d %H:%M}", "semana": semana_de(disponible), "avisos": avisos,
            "resumen": f"booking del {llego:%d/%m}: {len(out)} tarimas de {len({t['ov'] for t in out})} OV"}


def interpretar(datos: bytes, pesos: dict | None = None) -> dict:
    d = json.loads(datos.decode("utf-8-sig"))
    return leer(d.get("subject") or "", d["receivedDateTime"], (d.get("body") or {}).get("content") or "", pesos)
