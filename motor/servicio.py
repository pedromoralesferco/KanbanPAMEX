"""Entrada y salida JSON del motor. Lo usa la función de Vercel (api/planificar.py) y las pruebas.

El servicio es puro: recibe tarimas + parámetros, devuelve plan + camiones + KPIs + log.
No lee ni escribe la base: eso lo hace la página con la sesión del usuario (RLS).

Contrato de una tarima (campos obligatorios marcados con *):
  tarima_id*, codigo*, proveedor*, peso_bruto* (kg), destino* (HUB, TOTO o cliente si es DIRECTA),
  tipo (REPEDIDO | BOOKING | DIRECTA | MUDANZA; default REPEDIDO), disponible* (AAAA-MM-DD: día en que entra a la cola),
  fecha_compromiso (DIRECTA), ov, ofc y pais (documentos de SAP para el lote; el motor solo los transporta), descripcion, cajas, m2, referencia (corte), familia, adu, meses, disp, crit, urgente.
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
TEXTO = ["tarima_id", "codigo", "proveedor", "destino", "tipo", "disponible", "fecha_compromiso", "ov", "ofc", "pais",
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


def _flota(plan: pd.DataFrame, dias: list[str], tarifas: K.Tarifas, payload: dict, fijos: dict | None = None):
    """Camiones del plan con transportista (más barato primero) y costo. Devuelve plan con la columna transportista,
    la tabla de camiones, el pedido por día/destino/transportista y el log."""
    plan = plan.drop(columns=["transportista"], errors="ignore")
    en = plan[plan.fecha_plan.isin(dias) & plan.camion_plan.notna()]
    if not len(en):
        return plan.assign(transportista=None), [], [], []
    cm = K.camiones(en, "fecha_plan", ["destino", "camion_plan"])
    cm, log = F.asignar(cm, payload.get("transportistas"), tarifas, disponibilidad=_disponibilidad(payload), fijos=fijos)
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


def _cuadros(camiones: list[dict], dias: list[str], cupo: dict, p: M.Parametros) -> dict:
    """Regla 24: cuadros (camiones) de prioridades y de mudanza por día contra el cupo."""
    op2 = p.cupo_mudanza_operador2 if p.mudanza_activa else 0
    por_dia = {d: {"prioridad": 0, "mudanza": 0, "cupo": cupo.get(d, p.plataformas_default)} for d in dias}
    for x in por_dia.values():
        x["cupo"] += op2 if x["cupo"] else 0
    for c in camiones:
        if c["fecha_plan"] in por_dia:
            por_dia[c["fecha_plan"]]["mudanza" if c["camion_plan"] > M.MUDANZA_DESDE else "prioridad"] += 1
    return {"cuadros_prioridad": sum(x["prioridad"] for x in por_dia.values()), "cuadros_mudanza": sum(x["mudanza"] for x in por_dia.values()),
            "por_dia": por_dia}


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


def _sin_mudanza(total: dict, p: M.Parametros) -> dict:
    """Regla 25: con la mudanza apagada, el día llega hasta el máximo de prioridades."""
    if p.mudanza_activa or p.prioridades_max is None:
        return total
    p.plataformas_default = min(p.plataformas_default, p.prioridades_max)
    return {d: min(n, p.prioridades_max) for d, n in total.items()}


def _dia_texto(d: str) -> str:
    f = pd.Timestamp(d)
    return ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")[f.weekday()] + f" {f.day}"


def _desde(payload: dict, dias: list[str]) -> tuple[str | None, list[str]]:
    """Primer día que se puede planificar a la hora de payload["ahora"] (hora local). Un día se cierra cuando se costea (4 pm del
    día anterior), pero sigue contando si un plan hecho antes de ese cierre ya le había puesto camiones: así volver a correr el
    motor hoy no le quita los suyos a hoy. planes_previos: [{en: cuándo se hizo, dias: [fechas con camiones], conserva: [días cerrados
    que ese plan heredó]}]; conserva hace falta porque la corrida automática borra el borrador que reemplaza.
    (None, []) = la semana completa: no se mandó la hora, o la semana ya terminó. Lo segundo son los días cerrados que se conservan."""
    if not payload.get("ahora"):
        return None, []
    try:
        ahora = pd.Timestamp(payload["ahora"])
        previos = [(pd.Timestamp(x["en"]), x.get("dias") or [], x.get("conserva") or []) for x in payload.get("planes_previos") or []]
        if ahora.tzinfo or pd.isna(ahora) or any(en.tzinfo or pd.isna(en) for en, _, _ in previos):
            raise ValueError
    except (KeyError, TypeError, ValueError):
        raise ErrorEntrada("La hora de la corrida o la de los planes anteriores no es válida.")
    hoy = ahora.strftime("%Y-%m-%d")
    if dias[-1] < hoy:
        return None, []
    ya = [d for d in dias if d >= hoy and any(d in cs or (en < M.cierre_dia(d) and d in ds) for en, ds, cs in previos)]
    abierto = M.primer_dia_abierto(ahora, dias)
    if not ya and abierto is None:
        raise ErrorEntrada("Ya no quedan días abiertos en la semana: cada día se cierra a las 4 pm del anterior.")
    return min(ya + ([abierto] if abierto else [])), [d for d in ya if ahora >= M.cierre_dia(d)]


# ---------------------------------------------------------------- operaciones
def planificar(payload: dict) -> dict:
    """payload: dias, tarimas, parametros, tarifas (catálogo), transportistas, disponibilidad, cortes {ref: fecha}, hasta y uno de:
      cupo_total {fecha: plataformas} -> regla 7: un cupo por día para toda la operación; el motor reparte entre
                                         destinos por prioridad y descuenta las entregas directas (default si no
                                         viene ninguno: parametros.plataformas_default por día);
      cupos {destino: {fecha: camiones}} -> modo anterior, un cupo por destino (validación S49 con los cupos de Importaciones).
    ahora y planes_previos (opcionales): con la semana empezada, solo se planifican los días que todavía se pueden mover (_desde)."""
    dias = payload.get("dias") or []
    if not dias or not all(isinstance(d, str) for d in dias):
        raise ErrorEntrada("Indique los días a planificar (lista de fechas AAAA-MM-DD).")
    dias = sorted(dias)
    desde, conserva = _desde(payload, dias)
    abiertos = [d for d in dias if not desde or d >= desde]
    p = _parametros(payload.get("parametros"))
    tarifas = K.Tarifas.desde(payload.get("tarifas"))
    df = _tarimas(payload.get("tarimas"))
    if not p.mudanza_activa:
        df = df[df.tipo != "MUDANZA"]
        if not len(df):
            raise ErrorEntrada("La semana solo tiene tarimas de mudanza y la mudanza está apagada.")

    directas = df[df.tipo == "DIRECTA"]
    red = df[df.tipo != "DIRECTA"]
    partes, log = [], []
    aviso = []
    if len(abiertos) < len(dias):
        aviso.append(f"Se planifica desde el {_dia_texto(desde)}: los días anteriores ya están cerrados")
        tarde = directas.fecha_compromiso.astype(str) < str(payload["ahora"])[:10]          # no salieron su día: van en el primero abierto
        if tarde.any():
            directas = directas.assign(fecha_compromiso=directas.fecha_compromiso.where(~tarde, desde))
            aviso.append(f"{int(tarde.sum())} tarima/s de entrega directa atrasada pasan al {_dia_texto(desde)}")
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
            partes.append(M.planificar_red(red, abiertos, caps, p))
        modo = "destino"
    else:
        total = _sin_mudanza(_cupo_total(payload, dias), p)
        fijos = {}
        if len(dir_plan):
            fijos = dir_plan.groupby("fecha_plan").apply(lambda g: g[["destino", "camion_plan"]].drop_duplicates().shape[0]).to_dict()
        if len(red):
            sub, log = M.planificar_total(red, abiertos, p, total, fijos)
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
    if modo == "total":
        kp.update(_cuadros(camiones, dias, total, p))
    kp["costo_total_q"] = round(sum(c.get("costo_q") or 0 for c in camiones), 2)   # incluye entregas directas
    kp["flete_q"] = round(sum(c.get("flete_q") or 0 for c in camiones), 2)
    kp["por_asignar"] = sum(x["camiones"] for x in pedido if not x["transportista"])
    if conserva:
        kp["conserva"] = conserva
    usados = {"total": {d: total.get(d, p.plataformas_default) for d in dias}} if modo == "total" else cupos
    return {"plan": _json(plan), "camiones": camiones, "pedido": pedido, "kpis": kp, "log": aviso + log + log_f, "modo": modo, "cupos": usados}


def reacomodar(payload: dict) -> dict:
    """Vuelve a armar la semana sobre un plan que ya existe cuando cambia el cupo de un día (un feriado, por ejemplo).
    payload: el de planificar con cupo_total, más plan (filas del plan que se está viendo), cerrados [{fecha, destino, camion}] y
    cambian [fechas]. No se tocan los camiones de cerrados (con factura o que ya salieron) ni los de un día que ya se costeó, salvo que sea
    uno de los que cambian: ocupan su plataforma y lo demás se acomoda alrededor. Las tarimas que vengan solo en `tarimas` también entran."""
    dias = sorted(payload.get("dias") or [])
    p = _parametros(payload.get("parametros"))
    tarifas = K.Tarifas.desde(payload.get("tarifas"))
    plan = pd.DataFrame(payload.get("plan") or [])
    if plan.empty:
        raise ErrorEntrada("No hay plan que reacomodar.")
    for c in NUMERO + ["camion_plan"]:
        plan[c] = pd.to_numeric(plan[c], errors="coerce") if c in plan else float("nan")
    for c in ("transportista", "movido"):
        if c not in plan:
            plan[c] = None
    ahora = pd.Timestamp(payload["ahora"]) if payload.get("ahora") else None
    costeado = {d for d in dias if ahora is not None and ahora >= M.cierre_dia(d)} - set(payload.get("cambian") or [])
    cerrados = {(str(c["fecha"]), str(c["destino"]), int(c["camion"])) for c in payload.get("cerrados") or []}
    clave = [(str(f), str(d), int(n)) if pd.notna(n) else None for f, d, n in zip(plan.fecha_plan, plan.destino, plan.camion_plan)]
    quieta = pd.Series([k is not None and (k in cerrados or k[0] in costeado) for k in clave], index=plan.index)
    fijas = plan[quieta]
    ocupados = {k for k, q in zip(clave, quieta) if q}

    total = _sin_mudanza({d: _cupo_total(payload, dias).get(d, p.plataformas_default) for d in dias}, p)
    cupo = {d: 0 if d in costeado else max(0, total[d] - sum(k[0] == d for k in ocupados)) for d in dias}
    parametros = {**(payload.get("parametros") or {})}
    if p.tope_semanal is not None:
        parametros["tope_semanal"] = max(0, p.tope_semanal - len(ocupados))
    ids = set(fijas.tarima_id)
    mueven = [t for t in payload.get("tarimas") or [] if t.get("tarima_id") not in ids]
    r = {"plan": [], "log": [], "kpis": {}}
    if mueven:
        r = planificar({**payload, "tarimas": mueven, "cupo_total": cupo, "cupos": None, "parametros": parametros})
    nuevo = pd.DataFrame(r["plan"])
    if len(nuevo):
        era = {t: m for t, m in zip(plan.tarima_id, plan.movido) if m == "IMPREVISTO"}      # sigue siendo el imprevisto que alguien pidió
        nuevo["movido"] = nuevo.tarima_id.map(era)
        nuevo["camion_plan"] = pd.to_numeric(nuevo.camion_plan, errors="coerce")
        usados = {}
        for f, d, n in ocupados:
            usados.setdefault((f, d), set()).add(n)
        for (f, d), quedan in usados.items():                                             # los números de los que no se tocan no se repiten
            suyos = (nuevo.fecha_plan == f) & (nuevo.destino == d) & nuevo.camion_plan.notna()
            otro = {}
            for n in sorted(nuevo[suyos].camion_plan.unique()):
                x = int(n)
                while x in quedan or x in otro.values():
                    x += 1
                otro[n] = x
            nuevo.loc[suyos, "camion_plan"] = nuevo[suyos].camion_plan.map(otro)
    junto = pd.concat([x for x in (fijas, nuevo) if len(x)], ignore_index=True)
    con = {k: t for k, t, q in zip(clave, plan.transportista, quieta) if q and isinstance(t, str) and t}
    junto, camiones, pedido, log_f = _flota(junto, dias, tarifas, payload, con)
    kp = K.resumen(junto[junto.clase != "DIRECTA"], dias, p, tarifas, payload.get("cortes"), payload.get("hasta"))
    kp["directas_tarimas"] = int((junto.clase == "DIRECTA").sum())
    kp["plataformas"] = len(camiones)
    kp.update(_cuadros(camiones, dias, total, p))
    kp["costo_total_q"] = round(sum(c.get("costo_q") or 0 for c in camiones), 2)
    kp["flete_q"] = round(sum(c.get("flete_q") or 0 for c in camiones), 2)
    kp["por_asignar"] = sum(x["camiones"] for x in pedido if not x["transportista"])
    if r["kpis"].get("conserva"):
        kp["conserva"] = r["kpis"]["conserva"]
    log = [f"{len(ocupados)} camión/es no se tocaron: ya tienen factura, ya salieron o su día ya se costeó"] if ocupados else []
    return {"plan": _json(junto), "camiones": camiones, "pedido": pedido, "kpis": kp, "log": log + r["log"] + log_f, "cupos": {"total": total},
            "fijos": sorted("|".join(map(str, k)) for k in ocupados)}


def _caps_imprevisto(plan: pd.DataFrame, dias: list[str], destino: str, total: dict, p: M.Parametros, mudanza: bool = False) -> dict:
    """Con cupo total: el destino puede usar sus camiones del día más las plataformas libres del día (sin pasar el tope
    semanal ni, si no es mudanza, los cuadros de prioridades del día). Cuenta solo los camiones de su grupo."""
    en = plan[plan.fecha_plan.isin(dias) & plan.camion_plan.notna()][["fecha_plan", "destino", "camion_plan"]].drop_duplicates()
    op2 = p.cupo_mudanza_operador2 if p.mudanza_activa else 0        # sus cuadros no gastan el cupo del día ni el tope semanal
    de_op2 = {d: min(op2, int(((en.fecha_plan == d) & (en.camion_plan > M.MUDANZA_DESDE)).sum())) for d in dias}
    libres_semana = (p.tope_semanal - len(en) + sum(de_op2.values())) if p.tope_semanal is not None else 10_000
    caps = {}
    for d in dias:
        del_dia = en[en.fecha_plan == d]
        grupo = del_dia[(del_dia.camion_plan > M.MUDANZA_DESDE) == mudanza]
        propios = int((grupo.destino == destino).sum())
        libres = int(total.get(d, p.plataformas_default)) - len(del_dia) + de_op2[d]
        if not mudanza and p.prioridades_max is not None:
            libres = min(libres, p.prioridades_max - len(grupo))
        caps[d] = propios + max(0, min(libres, libres_semana)) + (op2 - de_op2[d] if mudanza else 0)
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
    for c in NUMERO:                                      # la columna que un plan viejo no traiga entra vacía
        plan[c] = pd.to_numeric(plan[c], errors="coerce") if c in plan else float("nan")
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
    mudanza = M.es_mudanza(nuevas)
    if mudanza.any() and not mudanza.all():
        raise ErrorEntrada("El imprevisto trae mudanza y prioridades; mándelas por separado.")
    if mudanza.any() and not p.mudanza_activa:
        raise ErrorEntrada("La mudanza está apagada en este plan. Enciéndala en la pestaña Mudanza y vuelva a correr el motor.")
    total = None
    cupos = payload.get("cupos") or {}
    if payload.get("cupo_total") or not cupos:
        total = _sin_mudanza(_cupo_total(payload, dias), p)
        p.plataformas_dia = _caps_imprevisto(plan, dias, destino, total, p, bool(mudanza.all()))
        meta = p.plataformas_default
        p.plataformas_default = 0
    elif destino in cupos:
        p.plataformas_dia = {f: int(n) for f, n in cupos[destino].items()}
        p.plataformas_default = 0
    # los camiones que ya tenían transportista se quedan con él (puede tener VOBO pedido); solo se reparten los nuevos
    fijos = {}
    if "transportista" in plan:
        for t in plan[plan.camion_plan.notna() & plan.transportista.notna()].itertuples():
            if t.transportista:
                fijos[(str(t.fecha_plan), t.destino, int(t.camion_plan))] = t.transportista
    cerrados = {(str(c["fecha"]), int(c["camion"])) for c in payload.get("cerrados") or [] if c.get("destino") == destino}
    plan, log = M.insertar_imprevisto(plan, nuevas, dia, sig, p, destino=destino, dias_plan=dias, cerrados=cerrados)
    plan["camion_plan"] = pd.to_numeric(plan.camion_plan, errors="coerce")
    plan, camiones, pedido, log_f = _flota(plan, dias, tarifas, payload, fijos)
    kp = K.resumen(plan[plan.clase != "DIRECTA"], dias, p, tarifas, payload.get("cortes"), payload.get("hasta"))
    kp["directas_tarimas"] = int((plan.clase == "DIRECTA").sum())
    kp["plataformas"] = len(camiones)
    if total is not None:
        kp.update(_cuadros(camiones, dias, {d: total.get(d, meta) for d in dias}, p))
    kp["costo_total_q"] = round(sum(c.get("costo_q") or 0 for c in camiones), 2)
    kp["flete_q"] = round(sum(c.get("flete_q") or 0 for c in camiones), 2)
    kp["por_asignar"] = sum(x["camiones"] for x in pedido if not x["transportista"])
    return {"plan": _json(plan), "camiones": camiones, "pedido": pedido, "kpis": kp, "log": log + log_f, "dia": dia}
