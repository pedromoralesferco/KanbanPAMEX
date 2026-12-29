"""Pedido de flota: cuántos camiones pedir a cada transportista, por día y destino, a partir del plan.

Regla provisional (14/12/2026, mientras se define cómo reparte Importaciones): **más barato primero**.
Por día y destino se ordenan los transportistas que sirven ese destino por el flete vigente y se les asignan
camiones hasta su tope de unidades del día. El tope es por transportista y día, sumando todos sus destinos.
Lo que no alcanza a cubrirse queda "por asignar" y lo resuelve Importaciones en el panel de flota.

Catálogo de transportistas (pamex.desp_transportista): nombre, destinos (lista; "DIRECTA" = entregas directas),
tope_dia (None = sin tope), activo.

Disponibilidad (pamex.desp_disponibilidad): lo que el transportista dijo que tiene para un día concreto. Cuando existe,
manda sobre su tope_dia de ese día, para arriba o para abajo (0 = ese día no carga).
"""
from __future__ import annotations

import math

import pandas as pd

from .kpis import Tarifas

POR_ASIGNAR = None


def _sirve(tr: dict, destino: str, directa: bool) -> bool:
    destinos = {str(d).upper() for d in (tr.get("destinos") or [])}
    return destino.upper() in destinos or (directa and "DIRECTA" in destinos)


def asignar(cm: pd.DataFrame, transportistas: list[dict] | None, tarifas: Tarifas,
            col_fecha: str = "fecha_plan", disponibilidad: dict | None = None, fijos: dict | None = None) -> tuple[pd.DataFrame, list[str]]:
    """cm: un renglón por camión (fecha, destino, camion_plan, directa). disponibilidad: {fecha: {transportista: unidades}}.
    fijos: {(fecha, destino, camión): transportista} de los camiones que ya tienen uno y no se vuelven a repartir.
    Devuelve cm con la columna `transportista` y el log de lo que quedó por asignar."""
    cm = cm.copy()
    cm["transportista"] = POR_ASIGNAR
    trs = [t for t in (transportistas or []) if t.get("activo", True) and t.get("nombre")]
    log: list[str] = []
    if not len(cm) or not trs:
        return cm, log
    if "directa" not in cm:
        cm["directa"] = 0
    for fecha, dia in cm.groupby(col_fecha, sort=True):
        usados = {t["nombre"]: 0 for t in trs}
        ofrece = (disponibilidad or {}).get(str(fecha)) or {}
        tope = {t["nombre"]: ofrece.get(t["nombre"], t.get("tope_dia")) for t in trs}
        for ix, c in dia.iterrows():                        # lo ya asignado se queda y gasta su unidad
            fijo = (fijos or {}).get((str(fecha), c.destino, int(c.camion_plan)))
            if fijo:
                cm.at[ix, "transportista"] = fijo
                usados[fijo] = usados.get(fijo, 0) + 1
        grupos = list(dia.groupby("destino"))
        # primero el destino con menos transportistas posibles (el más restringido)
        grupos.sort(key=lambda g: (sum(_sirve(t, g[0], bool(g[1].directa.max())) for t in trs), g[0]))
        for destino, g in grupos:
            directa = bool(g.directa.max())
            fl = tarifas.fletes(str(fecha), destino)
            cand = [t for t in trs if _sirve(t, destino, directa)]
            cand.sort(key=lambda t: (fl.get(t["nombre"], math.inf), t["nombre"]))
            for ix in g.sort_values("camion_plan").index:
                if isinstance(cm.at[ix, "transportista"], str):
                    continue
                elegido = next((t for t in cand if tope[t["nombre"]] is None or usados[t["nombre"]] < int(tope[t["nombre"]])), None)
                if elegido is None:
                    continue
                usados[elegido["nombre"]] += 1
                cm.at[ix, "transportista"] = elegido["nombre"]
            faltan = int(cm.loc[g.index, "transportista"].isna().sum())
            if faltan:
                motivo = "ningún transportista sirve ese destino" if not cand else "no alcanzan las unidades disponibles del día"
                log.append(f"{fecha} {destino}: {faltan} camión/es por asignar ({motivo})")
    return cm, log


def pedido(cm: pd.DataFrame, col_fecha: str = "fecha_plan") -> list[dict]:
    """Resumen para pedir: camiones por día, destino y transportista (None = por asignar)."""
    if not len(cm):
        return []
    g = cm.assign(transportista=cm.transportista.fillna("")).groupby([col_fecha, "destino", "transportista"])
    out = g.agg(camiones=("camion_plan", "count"), flete_q=("flete_q", "sum") if "flete_q" in cm else ("camion_plan", "size"),
                camiones_n=("camion_plan", lambda s: sorted(int(x) for x in s))).reset_index()
    return [{"fecha": getattr(r, col_fecha), "destino": r.destino, "transportista": r.transportista or None,
             "camiones": int(r.camiones), "numeros": r.camiones_n,
             "flete_q": round(float(r.flete_q), 2) if "flete_q" in cm else None} for r in out.itertuples()]
