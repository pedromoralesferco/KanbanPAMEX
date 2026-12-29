"""KPIs de un plan: cajas sin inventario, urgentes el mismo día, espera, camiones, marcas extra, peso y costo.

Supuestos acordados (08/12/2026): caja sin inventario = venta perdida al 100%; ADU de lunes a sábado;
inventario de partida = `disp` del repedido, sin tránsito; la tarima llega el día siguiente a su salida.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import pandas as pd

from . import motor as M


def faltantes(df: pd.DataFrame, col_fecha: str, corte_fecha: dict[str, str], hasta: str) -> tuple[float, pd.DataFrame]:
    """Cajas sin inventario por SKU y corte, simulando día a día desde el día siguiente al corte hasta `hasta`."""
    d = df[df.adu.notna() & df.referencia.isin(list(corte_fecha))] if "adu" in df else df.iloc[0:0]
    tot, det = 0.0, []
    for (ref, c), g in d.groupby(["referencia", "codigo"]):
        fechas = pd.to_datetime(g[col_fecha], errors="coerce")
        lleg = g.assign(_f=fechas + pd.Timedelta(days=1)).dropna(subset=["_f"]).groupby("_f").cajas.sum()
        inv, adu, f = float(g.disp.fillna(0).iloc[0]), float(g.adu.iloc[0]), 0.0
        for dia in pd.date_range(pd.Timestamp(corte_fecha[ref]) + pd.Timedelta(days=1), pd.Timestamp(hasta)):
            inv += float(lleg.get(dia, 0))
            if dia.weekday() == 6:
                continue
            usa = min(inv, adu)
            f += adu - usa
            inv -= usa
        tot += f
        det.append((ref, c, g.descripcion.iloc[0] if "descripcion" in g else "", f))
    return tot, pd.DataFrame(det, columns=["corte", "codigo", "descripcion", "cajas"])


def camiones(df: pd.DataFrame, col_f: str, col_c) -> pd.DataFrame:
    """Un renglón por camión: kg, tarimas, marcas, OV y tarimas por clase (BOOK aparte, regla 6)."""
    keys = [col_f] + ([col_c] if isinstance(col_c, str) else list(col_c))
    df = df.copy()
    clase = df["clase"] if "clase" in df else pd.Series("", index=df.index)
    df["_book"] = (clase == "BOOKING").astype(int)
    df["_urg"] = (clase == "URGENTE").astype(int)
    df["_dir"] = (clase == "DIRECTA").astype(int)
    df["_atr"] = df["atrasado"].fillna(False).astype(bool).astype(int) if "atrasado" in df else 0
    g = df.groupby(keys)
    return g.agg(kg=("peso_bruto", "sum"), n=("tarima_id", "count"), pv=("proveedor", "nunique"),
                 provs=("proveedor", lambda s: "+".join(sorted(set(s)))), ov=("ov", "nunique"),
                 book=("_book", "sum"), urgentes=("_urg", "sum"), atrasadas=("_atr", "sum"),
                 directa=("_dir", "max")).reset_index()


def servicio(df: pd.DataFrame, col_fecha: str, dias: list[str], p: M.Parametros) -> dict:
    """% de urgentes que salen el día que se libera su corte y espera promedio (en días del plan)."""
    d = df[df[col_fecha].isin(dias)].copy()
    if not len(d):
        return dict(tarimas=0, urgentes=0, mismo_dia=None, espera_urg=None, espera_resto=None)
    d["clase"] = d.apply(lambda t: M.clase_tarima(t, p), axis=1)
    ix = {x: i for i, x in enumerate(dias)}
    d["espera"] = d[col_fecha].map(ix) - d.disponible.map(ix)
    u, r = d[d.clase == "URGENTE"], d[d.clase == "REPEDIDO"]
    f = lambda s: None if not len(s) or s.isna().all() else float(s.mean())
    return dict(tarimas=int(len(d)), urgentes=int(len(u)), mismo_dia=f(u.espera == 0) if len(u) else None,
                espera_urg=f(u.espera), espera_resto=f(r.espera))


# ---------------------------------------------------------------- costos
CONCEPTOS = {
    "flete": "por camión, por destino y transportista",
    "custodio": "por plataforma (uno solo: el activo más reciente)",
    "declaracion": "por carta porte (una por marca)",
    "despacho_primera": "por camión (primera marca)",
    "despacho_adicional": "por marca adicional",
    "tipo_cambio": "quetzales por dólar",
}


@dataclass
class Tarifas:
    """Catálogo de tarifas con vigencia (pamex.desp_tarifa). Los montos reales viven en Supabase, no en el
    repositorio (es público): sin tarifas, el costo sale en cero.
    Cada fila: concepto, monto, moneda (GTQ/USD), destino, transportista, proveedor, activo, vigente_desde, vigente_hasta.
    Para una fecha vale la fila activa y vigente con `vigente_desde` más reciente (así se recostea un plan viejo)."""
    filas: list = field(default_factory=list)

    def _vigentes(self, concepto: str, fecha: str | None, **filtro) -> list[dict]:
        out = []
        for f in self.filas:
            if f.get("concepto") != concepto or f.get("activo") is False:
                continue
            desde, hasta = f.get("vigente_desde"), f.get("vigente_hasta")
            if fecha and ((desde and str(desde)[:10] > fecha) or (hasta and str(hasta)[:10] < fecha)):
                continue
            if any((f.get(k) or None) != v for k, v in filtro.items()):
                continue
            out.append(f)
        return sorted(out, key=lambda f: (str(f.get("vigente_desde") or ""), f.get("id") or 0))

    def tipo_cambio(self, fecha: str | None) -> float:
        v = self._vigentes("tipo_cambio", fecha)
        return float(v[-1]["monto"]) if v else 1.0

    def _q(self, f: dict, fecha: str | None) -> float:
        m = float(f.get("monto") or 0)
        return m * self.tipo_cambio(fecha) if str(f.get("moneda") or "GTQ").upper() == "USD" else m

    def monto(self, concepto: str, fecha: str | None, **filtro) -> float:
        v = self._vigentes(concepto, fecha, **filtro)
        return self._q(v[-1], fecha) if v else 0.0

    def fletes(self, fecha: str | None, destino: str) -> dict:
        """{transportista: Q} vigentes para el destino (None = flete del destino sin transportista)."""
        out = {}
        for f in self._vigentes("flete", fecha, destino=destino):
            out[f.get("transportista") or None] = self._q(f, fecha)
        return out

    def flete(self, fecha: str | None, destino: str, transportista: str | None = None) -> float:
        fl = self.fletes(fecha, destino)
        if transportista and transportista in fl:
            return fl[transportista]
        if None in fl:
            return fl[None]
        return min(fl.values()) if fl else 0.0      # sin transportista asignado: el más barato

    @classmethod
    def desde(cls, d) -> "Tarifas":
        """Lista = catálogo. Dict = formato plano anterior (flete_q, marchamo_q, ...), vale para todas las fechas."""
        if not d:
            return cls()
        if isinstance(d, list):
            return cls(filas=[dict(f) for f in d])
        filas = []
        for k, v in (d.get("flete_q") or {}).items():   # {"HUB": 7000} o {"HUB|LOPEZ": 7000}
            dest, _, tr = str(k).partition("|")
            filas.append({"concepto": "flete", "destino": dest, "transportista": tr or None, "monto": float(v)})
        for k, c, mon in (("marchamo_q", "custodio", "GTQ"), ("custodio_q", "custodio", "GTQ"),
                          ("declaracion_q", "declaracion", "GTQ"), ("despacho_primera_usd", "despacho_primera", "USD"),
                          ("despacho_adicional_usd", "despacho_adicional", "USD"), ("tipo_cambio", "tipo_cambio", "GTQ")):
            if k in d:
                filas.append({"concepto": c, "monto": float(d[k]), "moneda": mon})
        return cls(filas=filas)

    desde_dict = desde


def costo_camiones(cm: pd.DataFrame, t: Tarifas, col_destino: str = "destino", col_fecha: str = "fecha_plan") -> pd.DataFrame:
    """Agrega a la tabla de camiones el costo en quetzales: flete + custodio + despacho por marca + declaración por CP."""
    cm = cm.copy()
    if not len(cm):
        return cm.assign(flete_q=[], custodio_q=[], despacho_q=[], declaracion_q=[], costo_q=[])
    fecha = cm[col_fecha].astype(str) if col_fecha in cm else pd.Series(None, index=cm.index)
    tr = cm["transportista"] if "transportista" in cm else pd.Series(None, index=cm.index)
    cm["flete_q"] = [t.flete(f, d, x if isinstance(x, str) and x else None) for f, d, x in zip(fecha, cm[col_destino], tr)]
    cm["custodio_q"] = [t.monto("custodio", f) for f in fecha]
    cm["despacho_q"] = [t.monto("despacho_primera", f) + max(int(pv) - 1, 0) * t.monto("despacho_adicional", f)
                        for f, pv in zip(fecha, cm.pv)]
    cm["declaracion_q"] = [int(pv) * t.monto("declaracion", f) for f, pv in zip(fecha, cm.pv)]
    cm["costo_q"] = cm.flete_q + cm.custodio_q + cm.despacho_q + cm.declaracion_q
    return cm


def resumen(plan: pd.DataFrame, dias: list[str], p: M.Parametros, tarifas: Tarifas | None = None,
            corte_fecha: dict[str, str] | None = None, hasta: str | None = None) -> dict:
    """KPIs del plan (solo lo planificado dentro de `dias`)."""
    tarifas = tarifas or Tarifas()
    en = plan[plan.fecha_plan.isin(dias)]
    out = {"tarimas_plan": int(len(en)), "sin_cupo": int((~plan.fecha_plan.isin(dias)).sum())}
    if len(en):
        # un camión es (fecha, destino, número); el transportista es un dato del camión, no parte de la llave
        cm = camiones(en, "fecha_plan", ["destino", "camion_plan"])
        if "transportista" in en:
            tr = en.groupby(["fecha_plan", "destino", "camion_plan"]).transportista.first().rename("transportista").reset_index()
            cm = cm.merge(tr, on=["fecha_plan", "destino", "camion_plan"], how="left")
        cm = costo_camiones(cm, tarifas)
        out.update(camiones=int(len(cm)), marcas_extra=int((cm.pv - 1).sum()),
                   sobre_peso=int((cm.kg > p.peso_max_kg).sum()), kg_max=float(cm.kg.max()),
                   sobre_tarimas=int((cm.n > p.tarimas_max).sum()),
                   book_tarimas=int(cm.book.sum()), atrasadas=int(cm.atrasadas.sum()),
                   costo_total_q=round(float(cm.costo_q.sum()), 2), flete_q=round(float(cm.flete_q.sum()), 2))
    else:
        out.update(camiones=0, marcas_extra=0, sobre_peso=0, kg_max=0.0, sobre_tarimas=0, book_tarimas=0, atrasadas=0,
                   costo_total_q=0.0, flete_q=0.0)
    if "disponible" in plan:
        out.update(servicio(plan, "fecha_plan", dias, p))
    if corte_fecha and hasta and "adu" in plan and plan.adu.notna().any():   # sin ADU no hay con qué simular
        out["cajas_sin_inventario"] = round(faltantes(en[en.clase != "MUDANZA"] if "clase" in en else en, "fecha_plan", corte_fecha, hasta)[0], 1)
    return out
