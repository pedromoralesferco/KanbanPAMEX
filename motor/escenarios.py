"""Corrida automática: el motor arma el mejor plan de la semana con los cupos, reglas, tarifas y flota vigentes.

No hay escenarios para comparar: el motor entrega un solo plan (escenario «base») y, si hace falta, una persona lo ajusta en la
grilla (prioridad, día, cupo, imprevistos) y cada ajuste queda en la bitácora.

Es puro: recibe datos, devuelve el plan listo para pamex.desp_guardar_escenarios. No lee ni escribe la base.
"""
from __future__ import annotations

import glob
import hashlib
import json
import os
import re

import pandas as pd

from . import servicio

SEMANAS_ADELANTE = 3
MUEVEN_EL_PLAN = {"carga", "cupo", "config", "tarifa", "transportista", "disponibilidad", "salida", "anulacion"}      # eventos de la bitácora
CAMPOS_TARIMA = ["tarima_id", "codigo", "descripcion", "proveedor", "ov", "cajas", "m2", "peso_bruto", "destino", "tipo", "referencia",
                 "disponible", "fecha_compromiso", "familia", "adu", "meses", "disp", "crit", "urgente", "ofc", "pais"]
CAMPOS_TARIFA = ["id", "concepto", "destino", "transportista", "proveedor", "monto", "moneda", "activo", "vigente_desde", "vigente_hasta"]


def dias_de(semana: str) -> list[str]:
    """'2026-S51' → lunes a sábado."""
    m = re.fullmatch(r"(\d{4})-S(\d{2})", semana)
    if not m:
        raise servicio.ErrorEntrada(f"Semana no válida: {semana}")
    lunes = pd.Timestamp.fromisocalendar(int(m[1]), int(m[2]), 1)
    return [(lunes + pd.Timedelta(days=i)).strftime("%Y-%m-%d") for i in range(6)]


def semana_de(fecha) -> str:
    a, s, _ = pd.Timestamp(fecha).isocalendar()
    return f"{a}-S{s:02d}"


def _cortes(tarimas: list[dict], fin: str) -> dict:
    """'GT 23-11' → fecha del corte (para cajas sin inventario). Igual que cortes() de planificacion.js."""
    out = {}
    for t in tarimas:
        m = re.search(r"(\d{1,2})-(\d{1,2})\s*$", t.get("referencia") or "")
        if not m or (t.get("tipo") or "REPEDIDO") != "REPEDIDO":
            continue
        f = f"{fin[:4]}-{int(m[2]):02d}-{int(m[1]):02d}"
        out[t["referencia"]] = f if f <= fin else f"{int(fin[:4]) - 1}{f[4:]}"
    return out


def salieron(d: dict) -> dict:
    """tarima_id → factura de las tarimas de la semana que ya van en un camión que salió (vista pamex.v_desp_tarima_salida)."""
    return {s["tarima_id"]: s.get("factura") for s in d.get("salidas") or []}


def aviso_salidas(d: dict) -> str | None:
    ids = {t["tarima_id"] for t in d.get("tarimas") or []}
    s = {k: v for k, v in salieron(d).items() if k in ids}
    if not s:
        return None
    return f"{len(s)} tarimas ya salieron en {len(set(s.values()))} camión/es facturado/s: no se vuelven a planificar"


def entrada_base(semana: str, d: dict) -> dict:
    """Lo mismo que manda la página al presionar «Correr motor». d: filas de las tablas (tarimas, cupos, config, tarifas,
    transportistas, disponibilidad)."""
    dias = dias_de(semana)
    parametros = dict((d.get("config") or {}).get("parametros") or {})
    meta = int(parametros.get("plataformas_default") or 20)
    ajuste = {c["fecha"]: int(c["plataformas"]) for c in d.get("cupos") or [] if c["fecha"] in dias}
    mudanza = bool(parametros.get("mudanza_activa"))      # apagada: su lista no cuenta, ni para volver a correr
    salio = salieron(d)                                   # ya van en un camión despachado: no se vuelven a planificar
    sin_nulos = lambda t, campos: {c: t[c] for c in campos if t.get(c) is not None}
    return {"dias": dias, "cupo_total": {f: ajuste.get(f, meta) for f in dias}, "parametros": parametros,
            "tarifas": [{c: t.get(c) for c in CAMPOS_TARIFA} for t in d.get("tarifas") or []],
            "transportistas": [{"nombre": t["nombre"], "destinos": t.get("destinos") or [], "tope_dia": t.get("tope_dia"), "activo": True}
                               for t in d.get("transportistas") or [] if t.get("activo")],
            "disponibilidad": [{c: x[c] for c in ("fecha", "transportista", "unidades")} for x in d.get("disponibilidad") or []],
            "tarimas": [sin_nulos(t, CAMPOS_TARIMA) for t in d.get("tarimas") or []
                        if (mudanza or t.get("tipo") != "MUDANZA") and t["tarima_id"] not in salio],
            "cortes": _cortes(d.get("tarimas") or [], dias[-1]),
            "hasta": (pd.Timestamp(dias[0]) + pd.Timedelta(days=7)).strftime("%Y-%m-%d"),
            "ahora": d.get("ahora"), "planes_previos": _previos(d)}


def _previos(d: dict) -> list[dict]:
    """Cuándo se hizo cada plan de la semana (hora de Guatemala) y a qué días les puso camiones."""
    out = []
    for x in d.get("planes") or []:
        en = pd.Timestamp(x["creado_en"])
        dias = sorted(f for f, n in ((x.get("kpis") or {}).get("por_dia") or {}).items() if (n.get("prioridad") or 0) + (n.get("mudanza") or 0))
        out.append({"en": (en.tz_convert("America/Guatemala").tz_localize(None) if en.tzinfo else en).isoformat(), "dias": dias,
                    "conserva": (x.get("kpis") or {}).get("conserva") or []})
    return out


def correr(semana: str, d: dict) -> tuple[list[dict], list[str]]:
    """([plan], avisos). Un solo plan: el del motor con los datos vigentes. Si no se puede correr, se lanza el error."""
    e = entrada_base(semana, d)
    r = servicio.planificar(e)
    plan = {"escenario": "base", "parametros": e["parametros"], "cupos": r["cupos"], "kpis": r["kpis"], "filas": r["plan"], "log": r["log"],
            "tarifas": e["tarifas"], "pedido": r["pedido"], "nota": None}
    return [plan], [a for a in [aviso_salidas(d)] if a]


def huella(semana: str, d: dict) -> str:
    """Cambia si cambian los datos o las reglas del motor: con la misma huella no hace falta volver a correr. La hora no cuenta."""
    h = hashlib.sha256()
    h.update(json.dumps([{**entrada_base(semana, d), "ahora": None, "planes_previos": None}, sorted(c["fecha"] for c in d.get("cupos") or [])], sort_keys=True, default=str).encode())
    for f in sorted(glob.glob(os.path.join(os.path.dirname(__file__), "*.py"))):
        if os.path.basename(f) in ("motor.py", "servicio.py", "kpis.py", "flota.py", "escenarios.py"):
            h.update(open(f, "rb").read())
    return h.hexdigest()[:24]
