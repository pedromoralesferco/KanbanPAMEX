"""Órdenes de venta abiertas de Grupo Barro (BI) → tarimas por armar, con su OV, su OFC y su urgencia, sin el Excel de repedido.

Cada línea trae lo que falta por facturar (open_qty), así que lo que ya se facturó no vuelve a entrar. De qué repedido es, a dónde
va y de qué fecha, lo dice el comentario de la orden: «REPEDIDO S52 - HUB ESCUINTLA - PORCELANITE - 21/12/2026 - …».
Lo que ya está armado y todavía no se factura sigue abierto en el BI: `por_armar` lo resta para que el motor no lo proponga otra vez.
Los pedidos de cliente no entran solos: se despachan cuando Importaciones los pide (imprevisto o booking).

El consumo y el disponible que publica el BI suman HUB y Totonicapán. La consulta los separa por tienda y por bodega (adu_bodega y
disponible_bodega). Si el archivo no trae esas columnas, de Toto solo se toman la OV y la OFC: sin separar, sus urgencias se pierden.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

import pandas as pd

from .correo import disponible_desde
from .escenarios import semana_de
from .repedido import PROVEEDOR

FUENTE = "BI HUB"                                      # toda la lista entra y se reemplaza junta
GT = timezone(timedelta(hours=-6))
COLUMNAS = {"ov", "codigo_producto", "open_qty", "comentarios", "fecha_corte"}                 # con estas se reconoce el archivo
BODEGA = {"138": "HUB", "67": "TOTO"}
_COMENTARIO = re.compile(r"^\s*REPEDIDO\s+S\d+\s*-\s*(.+?)\s*-\s*(.+?)\s*-\s*(\d{1,2})/(\d{1,2})/(\d{4})", re.I)


def criticidad(meses: float | None, disponible: float | None) -> int:
    """1 (urgente) a 5, por meses de cobertura y cajas disponibles: la regla de Resurtido. Sin consumo no hay meses: solo cuenta lo disponible."""
    m, d = float("inf") if meses is None else meses, disponible or 0
    if m < 0.25 or d <= 50:
        return 1
    if m < 0.5 and d < 150:
        return 2
    if m < 0.75 and d < 400:
        return 3
    return 4 if m < 1 and d < 500 else 5


def _momento(texto) -> datetime:
    """Fecha y hora; sin zona, es hora de Guatemala; sin hora, el inicio del día."""
    d = datetime.fromisoformat(str(texto).strip().replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=GT)


def _semana(corte: datetime) -> str:
    d = corte.astimezone(GT)
    return semana_de((d + timedelta(days=2 if d.weekday() >= 5 else 0)).strftime("%Y-%m-%d"))       # en fin de semana ya es para la que viene


def _destino(texto: str) -> str | None:
    t = texto.upper()
    return "HUB" if "HUB" in t else "TOTO" if "TOTO" in t else None


def _num(v) -> float | None:
    try:
        n = float(str(v).strip())
        return None if n != n else n
    except ValueError:
        return None


def leer(filas: list[dict], pesos: dict | None = None) -> dict:
    """filas: textos por columna. → {"cargas": [{destino, referencia, tarimas}], "documentos", "semana", "corte", "avisos"}."""
    if not filas:
        raise ValueError("El backlog no trae órdenes.")
    pesos = pesos or {}
    try:
        momento = max(_momento(f["fecha_corte"]) for f in filas)
    except ValueError:
        raise ValueError("El backlog no trae la fecha del corte (AAAA-MM-DD).") from None
    corte = f"{momento.astimezone(GT):%Y-%m-%d}"
    lineas, docs, clientes, saldos, raras, sin_peso = {}, {}, set(), [], [], set()
    toto = 0
    for f in filas:
        cajas = _num(f["open_qty"]) or 0
        if cajas <= 0:
            continue
        m = _COMENTARIO.match(str(f["comentarios"]))
        if not m:
            clientes.add(str(f["ov"]))
            continue
        cod = str(f["codigo_producto"]).strip().zfill(6)
        destino = _destino(m[1]) or BODEGA.get(str(f.get("bodega_destino") or "").strip())
        if destino is None:                             # repedido de otro país
            continue
        bodega = BODEGA.get(str(f.get("bodega_destino") or "").strip())
        if bodega and bodega != destino:
            raras.append(f"{cod} de la OV {f['ov']}: el comentario dice {destino} y la bodega {bodega}")
            continue
        fecha = f"{m[5]}-{int(m[4]):02d}-{int(m[3]):02d}"
        ref = f"{'TOTO' if destino == 'TOTO' else 'GT'} {fecha[8:]}-{fecha[5:7]}"
        marca = " ".join(str(f.get("marca") or m[2]).upper().split())
        prov = PROVEEDOR.get(marca, marca)
        ov, ofc = str(f["ov"]).strip(), str(f.get("ofc_destino") or "").strip()
        if ofc:
            docs[(ref, prov)] = {"referencia": ref, "proveedor": prov, "ov": ov, "ofc": ofc, "pais": "GT"}
        adu_b, disp_b = _num(f.get("adu_bodega")), _num(f.get("disponible_bodega"))
        propio = adu_b is not None and disp_b is not None
        if destino == "TOTO" and not propio:
            toto += 1
            continue
        por_tarima = _num(f.get("st_x_tarima")) or (cajas / -(-_num(f["pallets"]) // 1) if _num(f.get("pallets")) else None)
        if not por_tarima:
            raras.append(f"{cod} de la OV {f['ov']}: no dice cuántas cajas lleva una tarima")
            continue
        if cajas < por_tarima / 2:                      # lo que quedó de una facturación: no llena ni media tarima
            saldos.append(f"{cod} ({cajas:g} de {por_tarima:g} cajas)")
            continue
        adu = adu_b if propio else _num(f.get("adu_180"))
        disp = disp_b if propio else _num(f.get("inventario_disponible"))
        meses = (disp or 0) / (adu * 30) if propio and adu else None if propio else _num(f.get("meses_inventario"))
        crit = criticidad(meses, disp)
        familia = str(f.get("familia") or "").strip().upper() or None
        kg_caja = pesos.get(cod) or ((_num(f.get("peso_kg")) or 0) / cajas)
        if not kg_caja:
            raras.append(f"{cod} de la OV {f['ov']}: sin peso")
            continue
        if cod not in pesos:
            sin_peso.add(cod)
        c = lineas.setdefault((destino, fecha, ref), {"n": {}, "tarimas": []})
        resta = cajas
        while resta > 0:
            x = min(por_tarima, resta)
            resta -= x
            c["n"][cod] = c["n"].get(cod, 0) + 1
            c["tarimas"].append({
                "tarima_id": f"{destino} {ref} {cod}-{c['n'][cod]}", "codigo": cod, "descripcion": " ".join(str(f.get("producto") or cod).split()),
                "proveedor": prov, "ov": ov, "ofc": ofc or None, "pais": "GT", "cajas": x, "m2": round((_num(f.get("metros")) or 0) * x / cajas, 2) or None,
                "peso_bruto": round(float(kg_caja) * x, 2), "destino": destino, "tipo": "REPEDIDO", "referencia": ref,
                "disponible": disponible_desde(pd.Timestamp(fecha) + pd.Timedelta(hours=15)), "familia": familia, "adu": adu, "meses": meses, "disp": disp,
                "crit": crit, "urgente": int(crit == 1 or familia == "DISTRIBUCION")})
    cargas = [{"destino": d, "referencia": r, "tarimas": c["tarimas"]} for (d, _, r), c in sorted(lineas.items())]
    avisos = []
    if toto:
        avisos.append(f"Totonicapán: {toto} {'producto sigue' if toto == 1 else 'productos siguen'} con su Excel: el archivo no trae adu_bodega ni disponible_bodega")
    if saldos:
        avisos.append("Saldos de menos de media tarima que no se cargan: " + ", ".join(saldos))
    if clientes:
        avisos.append(f"{len(clientes)} órdenes de cliente abiertas no entran solas: se piden como imprevisto")
    if sin_peso:
        avisos.append(f"{len(sin_peso)} productos usan el peso del BI, sin confirmar con un armado")
    return {"cargas": cargas, "documentos": list(docs.values()), "semana": _semana(momento), "corte": corte, "momento": momento.isoformat(), "avisos": avisos + raras}


def por_armar(tarimas: list[dict], armado: list[dict], facturas: dict, momento: str) -> list[dict]:
    """Quita lo que ya va en un armado y el BI todavía muestra abierto: sin factura, o con una que llegó después del corte.

    armado: filas de desp_armado (fecha, ov, referencia, codigo, cajas, factura). facturas: {factura: cuándo llegó}."""
    corte = _momento(momento)
    desde = f"{corte.astimezone(GT) - timedelta(days=3):%Y-%m-%d}"       # un armado más viejo sin factura es historia incompleta, no un camión por salir
    ov_ref = {t["ov"]: t["referencia"] for t in tarimas}
    van = {}
    for a in armado:
        fac = a.get("factura")
        if fac:
            if not facturas.get(fac) or _momento(facturas[fac]) <= corte:
                continue
        elif str(a["fecha"]) < desde:
            continue
        ov = str(a.get("ov") or "")
        ref = ov_ref.get(ov) if ov.isdigit() else a.get("referencia")
        van[(ref, a["codigo"])] = van.get((ref, a["codigo"]), 0) + float(a["cajas"] or 0)
    completa = {}
    for t in tarimas:
        completa[t["codigo"]] = max(completa.get(t["codigo"], 0), t["cajas"])
    out = []
    for t in reversed(tarimas):
        k = (t["referencia"], t["codigo"])
        q = min(van.get(k, 0), t["cajas"])
        van[k] = van.get(k, 0) - q
        queda = t["cajas"] - q
        if queda <= 0 or (q and queda < completa[t["codigo"]] / 2):
            continue
        out.append(t if not q else {**t, "cajas": queda, "m2": round((t["m2"] or 0) * queda / t["cajas"], 2) or None, "peso_bruto": round(t["peso_bruto"] * queda / t["cajas"], 2)})
    return out[::-1]


def numerar(tarimas: list[dict], usados: set[str]) -> list[dict]:
    """El ID de una tarima que ya va en un armado no se vuelve a usar: si no, su saldo se daría por despachado."""
    out, n = [], {}
    for t in tarimas:
        base = t["tarima_id"].rsplit("-", 1)[0]
        n[base] = n.get(base, 0) + 1
        while f"{base}-{n[base]}" in usados:
            n[base] += 1
        out.append({**t, "tarima_id": f"{base}-{n[base]}"})
    return out
