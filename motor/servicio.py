"""Entrada y salida JSON del motor. Lo usa la función de Vercel (api/planificar.py) y las pruebas.

El servicio es puro: recibe tarimas + parámetros, devuelve plan + camiones + KPIs + log.
No lee ni escribe la base: eso lo hace la página con la sesión del usuario (RLS).

Contrato de una tarima (campos obligatorios marcados con *):
  tarima_id*, codigo*, proveedor*, peso_bruto* (kg), destino* (HUB, TOTO o cliente si es DIRECTA),
  tipo (REPEDIDO | BOOKING | DIRECTA | MUDANZA; default REPEDIDO), disponible* (AAAA-MM-DD: día en que entra a la cola),
  fecha_compromiso (DIRECTA), ov, descripcion, cajas, m2, referencia (corte), familia, adu, meses, disp, crit, urgente.
"""
from __future__ import annotations

import math
from dataclasses import fields

import pandas as pd

from . import flota as F
from . import kpis as K
from . import motor as M

MAX_TARIMAS = 10_000
OBLIGATORIOS = ["tarima_id", "codigo", "proveedor", "peso_bruto", "destino", "disponible"]
TEXTO = ["tarima_id", "codigo", "proveedor", "destino", "tipo", "disponible", "fecha_compromiso", "ov",
         "descripcion", "referencia", "familia"]
NUMERO = ["peso_bruto", "cajas", "m2", "adu", "meses", "disp", "crit", "urgente"]
TIPOS = {"REPEDIDO", "BOOKING", "DIRECTA", "MUDANZA"}


class ErrorEntrada(ValueError):
    """Error de datos de entrada: se devuelve al usuario con 400."""


# ---------------------------------------------------------------- conversión
def _parametros(d: dict | None) -> M.Parametros:
    d = dict(d or {})
    validos = {f.name for f in fields(M.Parametros)}
    extra = set(d) - validos
    if extra:
        raise ErrorEntrada(f"Parámetros desconocidos: {', '.join(sorted(extra))}")
    return M.Parametros(**d)


def _tarimas(filas: list[dict]) -> pd.DataFrame:
    if not isinstance(filas, list) or not filas:
        raise ErrorEntrada("No hay tarimas para planificar.")
    if len(filas) > MAX_TARIMAS:
        raise ErrorEntrada(f"Demasiadas tarimas ({len(filas)}); el máximo es {MAX_TARIMAS}.")
    df = pd.DataFrame(filas)
    faltan = [c for c in OBLIGATORIOS if c not in df]
    if faltan:
        raise ErrorEntrada(f"Faltan columnas: {', '.join(faltan)}")
    for c in TEXTO:
        if c not in df:
            df[c] = None
        df[c] = df[c].map(lambda v: None if v is None or (isinstance(v, float) and math.isnan(v)) else str(v).strip())
    for c in NUMERO:
        df[c] = pd.to_numeric(df[c], errors="coerce") if c in df else float("nan")
    df["tipo"] = df.tipo.fillna("REPEDIDO").str.upper()
    df["proveedor"] = df.proveedor.str.upper()
    df["destino"] = df.destino.str.upper()
    df["ov"] = df.ov.fillna("")
    df["descripcion"] = df.descripcion.fillna(df.codigo)
    df["referencia"] = df.referencia.fillna("")
    malos = df[df[OBLIGATORIOS].isna().any(axis=1)]
    if len(malos):
        raise ErrorEntrada(f"{len(malos)} tarima(s) con datos obligatorios vacíos, p. ej. {malos.tarima_id.iloc[0]}")
    if (df.peso_bruto <= 0).any():
        raise ErrorEntrada("Hay tarimas con peso_bruto en cero o negativo.")
    if df.tarima_id.duplicated().any():
        raise ErrorEntrada(f"tarima_id repetido: {df.tarima_id[df.tarima_id.duplicated()].iloc[0]}")
    malos = set(df.tipo) - TIPOS
    if malos:
        raise ErrorEntrada(f"Tipo de tarima desconocido: {', '.join(sorted(malos))}")
    sin_fecha = df[(df.tipo == "DIRECTA") & df.fecha_compromiso.isna()]
    if len(sin_fecha):
        raise ErrorEntrada(f"Entrega directa sin fecha_compromiso: {sin_fecha.tarima_id.iloc[0]}")
    return df


def _json(df: pd.DataFrame) -> list[dict]:
    def limpio(v):
        if v is None:
            return None
        if isinstance(v, float):
            return None if math.isnan(v) else v
        if hasattr(v, "item"):          # numpy
            v = v.item()
            return None if isinstance(v, float) and math.isnan(v) else v
        return v
    df = df.drop(columns=[c for c in df.columns if c.startswith("k_") or c == "k1"], errors="ignore")
    return [{k: limpio(v) for k, v in r.items()} for r in df.to_dict(orient="records")]


def _flota(plan: pd.DataFrame, dias: list[str], tarifas: K.Tarifas, payload: dict):
    """Camiones del plan con transportista (más barato primero) y costo. Devuelve plan con la columna transportista,
    la tabla de camiones, el pedido por día/destino/transportista y el log."""
    plan = plan.drop(columns=["transportista"], errors="ignore")
    en = plan[plan.fecha_plan.isin(dias) & plan.camion_plan.notna()]
    if not len(en):
        return plan.assign(transportista=None), [], [], []
    cm = K.camiones(en, "fecha_plan", ["destino", "camion_plan"])
    cm, log = F.asignar(cm, payload.get("transportistas"), tarifas, disponibilidad=_disponibilidad(payload))
    cm = K.costo_camiones(cm, tarifas)
    plan = plan.merge(cm[["fecha_plan", "destino", "camion_plan", "transportista"]], how="left",
                      on=["fecha_plan", "destino", "camion_plan"])
    return plan, _json(cm.round(2)), F.pedido(cm), log


def _disponibilidad(payload: dict) -> dict:
    """[{fecha, transportista, unidades}] → {fecha: {transportista: unidades}}"""
    out: dict = {}
    for d in payload.get("disponibilidad") or []:
        try:
            n = int(d["unidades"])
        except (KeyError, TypeError, ValueError):
            raise ErrorEntrada("La disponibilidad de flota necesita fecha, transportista y unidades.")
        if not 0 <= n <= 60:
            raise ErrorEntrada(f"Disponibilidad fuera de rango: {d.get('transportista')} {d.get('fecha')}: {n}")
        out.setdefault(str(d.get("fecha")), {})[str(d.get("transportista")).upper()] = n
    return out


def _cupo_total(payload: dict, dias: list[str]) -> dict:
    ct = payload.get("cupo_total") or {}
    if not isinstance(ct, dict):
        raise ErrorEntrada("cupo_total debe ser {fecha: plataformas}.")
    out = {}
    for f, n in ct.items():
        try:
            n = int(n)
        except (TypeError, ValueError):
            raise ErrorEntrada(f"Cupo no válido para {f}: {n}")
        if not 0 <= n <= 60:
            raise ErrorEntrada(f"El cupo del {f} debe estar entre 0 y 60 plataformas.")
        out[str(f)] = n
    return out


# ---------------------------------------------------------------- operaciones
def planificar(payload: dict) -> dict:
    """payload: dias, tarimas, parametros, tarifas (catálogo), transportistas, disponibilidad, cortes {ref: fecha}, hasta y uno de:
      cupo_total {fecha: plataformas} -> regla 7: un cupo por día para toda la operación; el motor reparte entre
                                         destinos por prioridad y descuenta las entregas directas (default si no
                                         viene ninguno: parametros.plataformas_default por día);
      cupos {destino: {fecha: camiones}} -> modo anterior, un cupo por destino (validación S49 con los cupos de Importaciones)."""
    dias = payload.get("dias") or []
    if not dias or not all(isinstance(d, str) for d in dias):
        raise ErrorEntrada("Indique los días a planificar (lista de fechas AAAA-MM-DD).")
    dias = sorted(dias)
    p = _parametros(payload.get("parametros"))
    tarifas = K.Tarifas.desde(payload.get("tarifas"))
    df = _tarimas(payload.get("tarimas"))

    directas = df[df.tipo == "DIRECTA"]
    red = df[df.tipo != "DIRECTA"]
    partes, log = [], []
    dir_plan = M.armar_directas(directas, p) if len(directas) else pd.DataFrame()
    if len(dir_plan):
        partes.append(dir_plan)
    cupos = payload.get("cupos") or {}
    if cupos and not payload.get("cupo_total"):
        sin_cupo = sorted(set(red.destino) - set(cupos))
        if sin_cupo:
            raise ErrorEntrada(f"Falta el cupo de plataformas para: {', '.join(sin_cupo)}")
        caps = {d: {f: int(n) for f, n in (cupos[d] or {}).items()} for d in sorted(set(red.destino))}
        if len(red):
            partes.append(M.planificar_red(red, dias, caps, p))
        modo = "destino"
    else:
        total = _cupo_total(payload, dias)
        fijos = {}
        if len(dir_plan):
            fijos = dir_plan.groupby("fecha_plan").apply(lambda g: g[["destino", "camion_plan"]].drop_duplicates().shape[0]).to_dict()
        if len(red):
            sub, log = M.planificar_total(red, dias, p, total, fijos)
            partes.append(sub)
        modo = "total"
    plan = pd.concat(partes, ignore_index=True)
    plan["clase"] = plan.apply(lambda t: t.get("clase") if t.get("clase") == "DIRECTA" else M.clase_tarima(t, p), axis=1)
    plan["camion_plan"] = pd.to_numeric(plan.camion_plan, errors="coerce")
    if "atrasado" not in plan:
        plan["atrasado"] = False
    plan["atrasado"] = plan.atrasado.fillna(False).astype(bool)

    plan, camiones, pedido, log_f = _flota(plan, dias, tarifas, payload)
    kp = K.resumen(plan[plan.clase != "DIRECTA"], dias, p, tarifas, payload.get("cortes"), payload.get("hasta"))
    kp["directas_tarimas"] = int((plan.clase == "DIRECTA").sum())
    kp["plataformas"] = len(camiones)
    kp["costo_total_q"] = round(sum(c.get("costo_q") or 0 for c in camiones), 2)   # incluye entregas directas
    kp["flete_q"] = round(sum(c.get("flete_q") or 0 for c in camiones), 2)
    kp["por_asignar"] = sum(x["camiones"] for x in pedido if not x["transportista"])
    return {"plan": _json(plan), "camiones": camiones, "pedido": pedido, "kpis": kp, "log": log + log_f, "modo": modo}


def _caps_imprevisto(plan: pd.DataFrame, dias: list[str], destino: str, total: dict, p: M.Parametros) -> dict:
    """Con cupo total: el destino puede usar sus camiones del día más las plataformas libres del día (sin pasar el tope
    semanal)."""
    en = plan[plan.fecha_plan.isin(dias) & plan.camion_plan.notna()][["fecha_plan", "destino", "camion_plan"]].drop_duplicates()
    libres_semana = (p.tope_semanal - len(en)) if p.tope_semanal is not None else 10_000
    caps = {}
    for d in dias:
        del_dia = en[en.fecha_plan == d]
        propios = int((del_dia.destino == destino).sum())
        libres = int(total.get(d, p.plataformas_default)) - len(del_dia)
        caps[d] = propios + max(0, min(libres, libres_semana))
    return caps


def imprevisto(payload: dict) -> dict:
    """payload: plan (filas de un plan anterior), nuevas (tarimas), dia, dia_siguiente, destino, dias, parametros,
    ahora (AAAA-MM-DDTHH:MM, opcional: si viene, el imprevisto entra al primer día todavía abierto)."""
    p = _parametros(payload.get("parametros"))
    tarifas = K.Tarifas.desde(payload.get("tarifas"))
    dias = sorted(payload.get("dias") or [])
    plan = pd.DataFrame(payload.get("plan") or [])
    if plan.empty:
        raise ErrorEntrada("No hay plan sobre el cual insertar el imprevisto.")
    for c in NUMERO:
        if c in plan:
            plan[c] = pd.to_numeric(plan[c], errors="coerce")
    plan["camion_plan"] = pd.to_numeric(plan.camion_plan, errors="coerce")
    nuevas = _tarimas(payload.get("nuevas"))
    dia = payload.get("dia")
    if payload.get("ahora"):
        dia = M.primer_dia_abierto(pd.Timestamp(payload["ahora"]), dias)
        if dia is None:
            raise ErrorEntrada("Todos los días del plan ya están cerrados (costeados).")
    if dia not in dias:
        raise ErrorEntrada("El día del imprevisto no está en el plan.")
    sig = payload.get("dia_siguiente") or (dias[dias.index(dia) + 1] if dias.index(dia) + 1 < len(dias) else "SIN CUPO")
    destino = payload.get("destino") or (nuevas.destino.iloc[0] if nuevas.destino.nunique() == 1 else None)
    if destino is None:
        raise ErrorEntrada("Las tarimas del imprevisto van a varios destinos; mándelas por destino.")
    cupos = payload.get("cupos") or {}
    if payload.get("cupo_total") or not cupos:
        p.plataformas_dia = _caps_imprevisto(plan, dias, destino, _cupo_total(payload, dias), p)
        p.plataformas_default = 0
    elif destino in cupos:
        p.plataformas_dia = {f: int(n) for f, n in cupos[destino].items()}
        p.plataformas_default = 0
    plan, log = M.insertar_imprevisto(plan, nuevas, dia, sig, p, destino=destino, dias_plan=dias)
    plan["camion_plan"] = pd.to_numeric(plan.camion_plan, errors="coerce")
    plan, camiones, pedido, log_f = _flota(plan, dias, tarifas, payload)
    kp = K.resumen(plan[plan.clase != "DIRECTA"], dias, p, tarifas, payload.get("cortes"), payload.get("hasta"))
    kp["directas_tarimas"] = int((plan.clase == "DIRECTA").sum())
    kp["plataformas"] = len(camiones)
    kp["costo_total_q"] = round(sum(c.get("costo_q") or 0 for c in camiones), 2)
    kp["flete_q"] = round(sum(c.get("flete_q") or 0 for c in camiones), 2)
    kp["por_asignar"] = sum(x["camiones"] for x in pedido if not x["transportista"])
    return {"plan": _json(plan), "camiones": camiones, "pedido": pedido, "kpis": kp, "log": log + log_f, "dia": dia}
