"""Motor de planificación de despachos Ciudad Hidalgo -> GT (v2).

Núcleo determinístico: recibe tarimas disponibles y parámetros, devuelve un plan
por día y camión. No depende de ningún LLM; el agente lo llama como herramienta.
"""
from __future__ import annotations
import math
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

# ---------------------------------------------------------------- parámetros
@dataclass
class Parametros:
    peso_max_kg: float = 23_500       # peso bruto por plataforma
    tolerancia_kg: float = 0          # margen sobre el peso máximo (real observado: ~260 kg)
    tarimas_max: int = 21             # máximo observado en la semana 49
    tarimas_blando: bool = True       # regla 15: manda el peso; el relleno de huecos puede pasar de tarimas_max
    plataformas_dia: dict = field(default_factory=lambda: {})  # fecha -> camiones; default abajo
    plataformas_default: int = 15     # regla 7 (ajustada 14/12: 90 / 6 días): meta diaria de toda la operación (HUB + Toto + directas + mudanza)
    tope_semanal: int | None = 90     # regla 7: plataformas por semana, toda la operación (solo con cupo total)
    excluir_descontinuado_de_urgente: bool = False  # regla 13: si viene urgente = 1 se respeta
    atraso_dias: int | None = 7       # regla 14: con 7 días de despacho (lun-sáb) esperando, sube de prioridad
    permitir_mezcla: bool = True      # mezclar OV/proveedor solo para no dejar espacio vacío
    max_marcas: int | None = None     # tope de proveedores (marcas) por camión; None = sin tope

    def cap(self, fecha: str) -> int:
        return self.plataformas_dia.get(fecha, self.plataformas_default)

    @property
    def limite(self) -> float:
        return self.peso_max_kg + self.tolerancia_kg


# ---------------------------------------------------------------- prioridad
CLASE = {"BOOKING": 0, "URGENTE": 1, "REPEDIDO": 2, "MUDANZA": 3}

def clase_tarima(t: pd.Series, p: Parametros) -> str:
    if t.get("tipo") == "BOOKING":
        return "BOOKING"
    if t.get("tipo") == "MUDANZA":
        return "MUDANZA"
    u = t.get("urgente", 0)
    urg = bool(u) if u is not None and not pd.isna(u) else False   # sin dato de repedido = no urgente
    # (en el prototipo, bool(NaN) daba True: toda tarima sin línea de repedido contaba como urgente)
    fam = t.get("familia")
    if urg and p.excluir_descontinuado_de_urgente and isinstance(fam, str) and fam == "DESCONTINUADO":
        urg = False
    return "URGENTE" if urg else "REPEDIDO"

DIAS_DESPACHO = "1111110"     # regla 16: se despacha de lunes a sábado


def dias_espera(disponible: pd.Series, hoy: str) -> pd.Series:
    """Días de despacho (lun-sáb) que la tarima lleva esperando desde que está disponible."""
    d = pd.to_datetime(disponible, errors="coerce")
    out = pd.Series(0, index=disponible.index, dtype="int64")
    ok = d.notna()
    if ok.any():
        out[ok] = np.busday_count(d[ok].values.astype("datetime64[D]"), np.datetime64(hoy, "D"), weekmask=DIAS_DESPACHO)
    return out.clip(lower=0)


def ordenar(pool: pd.DataFrame, p: Parametros, hoy: str | None = None) -> pd.DataFrame:
    """Orden de carga: clase -> (urgentes por criticidad y cobertura) -> familia -> corte más antiguo.
    Regla 14: repedido o mudanza con `atraso_dias` o más de espera va después de los urgentes y antes del resto.
    Regla 13: en lo no urgente, LINEA y ALINEA van antes que DESCONTINUADO."""
    pool = pool.copy()
    if not len(pool):
        return pool.assign(clase=[], k_clase=[], atrasado=[])
    pool["clase"] = pool.apply(lambda t: clase_tarima(t, p), axis=1)
    pool["k_clase"] = pool.clase.map(CLASE).astype(float)
    pool["atrasado"] = False
    if hoy and p.atraso_dias:
        atr = pool.clase.isin(["REPEDIDO", "MUDANZA"]) & (dias_espera(pool.disponible, hoy) >= p.atraso_dias)
        pool.loc[atr, "k_clase"] = CLASE["URGENTE"] + 0.5
        pool["atrasado"] = atr
    pool["k_crit"] = pool.crit.fillna(5)
    pool["k_cob"] = pool.meses.fillna(99)
    pool["k_adu"] = -pool.adu.fillna(0)
    fam = pool.familia if "familia" in pool else pd.Series(None, index=pool.index)
    pool["k_fam"] = ((pool.clase != "URGENTE") & (fam.fillna("").str.upper() == "DESCONTINUADO")).astype(int)
    # urgentes: los más críticos primero; repedido: FIFO por corte
    pool["k1"] = pool.apply(lambda t: (t.k_crit, t.k_cob) if t.clase == "URGENTE" else (0, 0), axis=1)
    return pool.sort_values(["k_clase", "k1", "k_fam", "disponible", "k_adu", "codigo", "tarima_id"]).reset_index(drop=True)


# ---------------------------------------------------------------- armado de un día
@dataclass
class Camion:
    n: int
    tarimas: list = field(default_factory=list)
    kg: float = 0.0

    def ovs(self):  return {t["ov"] for t in self.tarimas}
    def provs(self): return {t["proveedor"] for t in self.tarimas}

    def cabe(self, t, p: Parametros, blando: bool = False) -> bool:
        """blando: solo manda el peso (relleno de huecos, regla 15)."""
        return self.kg + t["peso_bruto"] <= p.limite and (blando or len(self.tarimas) < p.tarimas_max)

    def subir(self, t):
        self.tarimas.append(t); self.kg += t["peso_bruto"]


def _empacar(sel: list[dict], p: Parametros) -> list[Camion]:
    """Empaca por bloques de proveedor/OV (como opera Importaciones) y luego une remanentes."""
    camiones: list[Camion] = []
    orden_prov = list(dict.fromkeys(t["proveedor"] for t in sel))      # proveedor con la tarima más prioritaria primero
    for prov in orden_prov:
        bloque = [t for t in sel if t["proveedor"] == prov]
        bloque.sort(key=lambda t: (t["ov"], -t["peso_bruto"]))         # por OV, pesadas primero
        propios: list[Camion] = []
        for t in bloque:
            dest = next((c for c in propios if t["ov"] in c.ovs() and c.cabe(t, p)), None) \
                or next((c for c in propios if c.cabe(t, p)), None)
            if dest is None:
                dest = Camion(0); propios.append(dest)
            dest.subir(t)
        camiones += propios
    # unir remanentes: el camión más vacío se vacía en otros si cabe completo
    cambio = True
    while cambio and p.permitir_mezcla:
        cambio = False
        camiones.sort(key=lambda c: c.kg)
        chico = camiones[0] if camiones else None
        if chico and chico.kg < 0.6 * p.limite:
            for otro in camiones[1:]:
                if otro.kg + chico.kg <= p.limite and len(otro.tarimas) + len(chico.tarimas) <= p.tarimas_max \
                        and (p.max_marcas is None or len(otro.provs() | chico.provs()) <= p.max_marcas):
                    for t in chico.tarimas: otro.subir(t)
                    camiones.remove(chico); cambio = True; break
    for i, c in enumerate(camiones, 1): c.n = i
    return camiones


def armar_dia(cola: pd.DataFrame, n_camiones: int, p: Parametros, llenado: float = 0.96) -> tuple[list[Camion], pd.DataFrame]:
    """1) Selecciona por prioridad hasta llenar n_camiones (en kg). 2) Empaca por proveedor/OV.
    3) Si salen más camiones de los disponibles, baja lo de menor prioridad. 4) Rellena huecos."""
    cola = [r.to_dict() for _, r in cola.iterrows()]
    presupuesto = n_camiones * p.limite * llenado
    sel, resto, kg = [], [], 0.0
    for t in cola:
        if kg + t["peso_bruto"] <= presupuesto:
            sel.append(t); kg += t["peso_bruto"]
        else:
            resto.append(t)
    camiones = _empacar(sel, p)
    while len(camiones) > n_camiones:
        resto.insert(0, sel.pop())            # sale la de menor prioridad
        camiones = _empacar(sel, p)
    pendientes = []
    bl = p.tarimas_blando
    for t in resto:                           # relleno: mismo proveedor primero, luego cualquiera
        dest = next((c for c in camiones if t["proveedor"] in c.provs() and c.cabe(t, p, bl)), None)
        if dest is None and p.permitir_mezcla:
            dest = next((c for c in sorted(camiones, key=lambda c: -c.kg) if c.cabe(t, p, bl)
                         and (p.max_marcas is None or len(c.provs() | {t["proveedor"]}) <= p.max_marcas)), None)
        if dest is None and len(camiones) < n_camiones:
            dest = Camion(len(camiones) + 1); camiones.append(dest)
        if dest is None: pendientes.append(t)
        else: dest.subir(t)
    return camiones, pd.DataFrame(pendientes)


def _liberadas(pool: pd.DataFrame, dias: list[str], i: int) -> pd.DataFrame:
    """Tarimas que entran a la cola el día dias[i]. El primer día entra también lo disponible desde antes (arrastre)."""
    disp = pool.disponible.astype(str)
    return pool[(disp <= dias[i]) & ((disp > dias[i - 1]) if i else True)]


def _cierre(asignado: list, pendiente: pd.DataFrame, pool: pd.DataFrame, dias: list[str]) -> pd.DataFrame:
    plan = pd.DataFrame(asignado)
    tarde = pool[pool.disponible.astype(str) > dias[-1]]          # se liberan después de la semana: no entran
    resto = [x for x in (pendiente, tarde) if len(x)]
    if resto:
        plan = pd.concat([plan] + [x.assign(fecha_plan="SIN CUPO", camion_plan=None) for x in resto], ignore_index=True)
    return plan


def planificar(pool: pd.DataFrame, dias: list[str], p: Parametros) -> pd.DataFrame:
    """Planifica varios días. Cada tarima entra a la cola el día que su corte está disponible."""
    asignado = []
    pendiente = pool.iloc[0:0].copy()
    for i, d in enumerate(dias):
        cola = ordenar(pd.concat([pendiente, _liberadas(pool, dias, i)], ignore_index=True), p, hoy=d)
        cams, pendiente = armar_dia(cola, p.cap(d), p)
        for c in cams:
            for t in c.tarimas:
                asignado.append({**t, "fecha_plan": d, "camion_plan": c.n})
    return _cierre(asignado, pendiente, pool, dias)


# ---------------------------------------------------------------- cupo total del día (regla 7)
def repartir_dia(cola: pd.DataFrame, n: int, p: Parametros, llenado: float = 0.96) -> dict[str, int]:
    """Reparte n plataformas entre destinos siguiendo la cola global por prioridad: la tarima entra si su destino
    no necesita un camión más de los que quedan. Lo que no entra no frena a lo siguiente (regla 23: no dejar hueco)."""
    cap = p.limite * llenado
    kg: dict[str, float] = {}
    for dest, peso in zip(cola.destino, cola.peso_bruto):
        prueba = kg.get(dest, 0.0) + float(peso)
        otros = sum(math.ceil(v / cap) for k, v in kg.items() if k != dest)
        if otros + math.ceil(prueba / cap) <= n:
            kg[dest] = prueba
    return {k: math.ceil(v / cap) for k, v in kg.items()}


def armar_dia_red(cola: pd.DataFrame, n: int, p: Parametros, hoy: str | None = None) -> dict[str, tuple[list[Camion], pd.DataFrame]]:
    """Arma un día con n plataformas para todos los destinos. Un camión nunca mezcla destinos.
    Si al empacar sobran plataformas, se reparten otra vez con lo que quedó pendiente."""
    destinos = list(dict.fromkeys(cola.destino))
    asign = repartir_dia(cola, n, p)
    res = {}
    for _ in range(4):
        res = {d: armar_dia(cola[cola.destino == d], asign.get(d, 0), p) for d in destinos}
        libres = n - sum(len(c) for c, _ in res.values())
        pend = [x for _, x in res.values() if len(x)]
        if libres <= 0 or not pend:
            break
        extra = repartir_dia(ordenar(pd.concat(pend, ignore_index=True), p, hoy), libres, p)
        if not extra:
            break
        asign = {d: len(res[d][0]) + extra.get(d, 0) for d in destinos}
    return res


def planificar_total(pool: pd.DataFrame, dias: list[str], p: Parametros, cupo_total: dict | None = None,
                     fijos: dict | None = None) -> tuple[pd.DataFrame, list[str]]:
    """Planifica la semana con un cupo de plataformas por día para TODA la operación (regla 7).
    cupo_total: fecha -> plataformas (default p.plataformas_default). fijos: fecha -> camiones ya comprometidos
    (entregas directas), que se descuentan del cupo del día. Respeta p.tope_semanal."""
    cupo_total, fijos = cupo_total or {}, fijos or {}
    asignado, log = [], []
    pendiente = pool.iloc[0:0].copy()
    usados = 0
    for i, d in enumerate(dias):
        cupo = int(cupo_total.get(d, p.plataformas_default))
        n = cupo - int(fijos.get(d, 0))
        if p.tope_semanal is not None:
            n = min(n, p.tope_semanal - usados - int(fijos.get(d, 0)))
        n = max(n, 0)
        cola = ordenar(pd.concat([pendiente, _liberadas(pool, dias, i)], ignore_index=True), p, hoy=d)
        res = armar_dia_red(cola, n, p, d) if len(cola) else {}
        partes = []
        for dest, (cams, pend) in res.items():
            partes.append(f"{dest} {len(cams)}")
            for c in cams:
                for t in c.tarimas:
                    asignado.append({**t, "destino": dest, "fecha_plan": d, "camion_plan": c.n})
        pend = [x for _, x in res.values() if len(x)]
        pendiente = pd.concat(pend, ignore_index=True) if pend else pool.iloc[0:0].copy()
        del_dia = sum(len(c) for c, _ in res.values()) + int(fijos.get(d, 0))
        usados += del_dia
        txt = f"{d}: {del_dia} de {cupo} plataformas"
        detalle = ([f"directas {int(fijos[d])}"] if fijos.get(d) else []) + partes
        if detalle:
            txt += " (" + ", ".join(detalle) + ")"
        if fijos.get(d, 0) > cupo:
            txt += " · las entregas directas ya pasan del cupo del día"
        if len(pendiente):
            txt += f" · {len(pendiente)} tarima/s pasan al día siguiente"
        log.append(txt)
    if p.tope_semanal is not None:
        log.append(f"Semana: {usados} de {p.tope_semanal} plataformas")
    return _cierre(asignado, pendiente, pool, dias), log


# ---------------------------------------------------------------- red: varios destinos y entregas directas
def planificar_red(pool: pd.DataFrame, dias: list[str], caps: dict, p: Parametros) -> pd.DataFrame:
    """Planifica cada destino (HUB, TOTO...) con sus propias plataformas por día. Un camión nunca mezcla destinos."""
    partes = []
    for dest, cap in caps.items():
        q = Parametros(**{**p.__dict__, "plataformas_dia": cap, "plataformas_default": 0})
        sub = planificar(pool[pool.destino == dest], dias, q)
        partes.append(sub.assign(destino=dest))
    return pd.concat(partes, ignore_index=True)


def armar_directas(df: pd.DataFrame, p: Parametros) -> pd.DataFrame:
    """Entregas directas a obra: salen el día comprometido, en camión propio por proyecto. No compiten por cupo HUB."""
    filas = []
    for (dest, fecha), g in df.groupby(["destino", "fecha_compromiso"]):
        for c in _empacar([r.to_dict() for _, r in g.iterrows()], p):
            filas += [{**t, "fecha_plan": fecha, "camion_plan": c.n, "clase": "DIRECTA"} for t in c.tarimas]
    return pd.DataFrame(filas)


# ---------------------------------------------------------------- imprevistos (regla de Importaciones, afinada)
def primer_dia_abierto(llegada: pd.Timestamp, dias: list[str], hora_costeo: int = 16) -> str | None:
    """Un día queda congelado cuando se costea: el día anterior a las 4 pm. Devuelve el primer día que aún se puede mover."""
    for d in dias:
        corte = pd.Timestamp(d) - pd.Timedelta(days=1) + pd.Timedelta(hours=hora_costeo)
        if llegada < corte:
            return d
    return None


def _menos_importante_primero(g: pd.DataFrame, p: Parametros) -> pd.DataFrame:
    return ordenar(g, p).iloc[::-1]


def _set_a_bajar(g: pd.DataFrame, t: dict, nivel: int, p: Parametros):
    """Conjunto mínimo de tarimas a bajar de un camión para que entre t.
    Solo se baja lo de clase menor que t. Se recorre de lo menos importante a lo más importante y se baja
    la primera tarima que ya cubre lo que falta; si ninguna lo cubre sola, se baja la menos importante y se repite."""
    cand = _menos_importante_primero(g[(g.clase.map(CLASE) > nivel) & (g.movido != "IMPREVISTO")], p)
    falta_kg = g.peso_bruto.sum() + t["peso_bruto"] - p.limite
    falta_n = len(g) + 1 - p.tarimas_max
    bajar = []
    while (falta_kg > 0 or falta_n > 0) and len(cand):
        cubre = cand[cand.peso_bruto >= falta_kg]                  # la menos importante que ya cubre lo que falta
        v = cubre.iloc[0] if len(cubre) else cand.iloc[0]
        bajar.append(v); falta_kg -= v.peso_bruto; falta_n -= 1
        cand = cand[cand.tarima_id != v.tarima_id]
    if falta_kg > 0 or falta_n > 0:
        return None
    return bajar


def insertar_imprevisto(plan: pd.DataFrame, nuevas: pd.DataFrame, dia: str, dia_siguiente: str,
                        p: Parametros, destino: str | None = None, dias_plan: list[str] | None = None) -> tuple[pd.DataFrame, list[str]]:
    """Regla de Importaciones, afinada.
    1) La tarima nueva entra a un camión del día con holgura, del último al primero.
    2) Si ninguno tiene, se busca el camión donde haya que bajar MENOS: menos tarimas, de la clase menos importante,
       lo más atrás posible en la cola del día y con el menor exceso de kg; en empate, el último camión.
       Solo baja lo de clase menor que la que entra.
    3) Si no hay nada que bajar y el día tiene una plataforma de su cupo sin usar, se abre esa.
    4) Si no hay forma, SIN CUPO y decide Importaciones.
    Lo que baja pasa al día siguiente; si ese día está en el plan, se vuelve a armar."""
    log, plan = [], plan.copy()
    if "movido" not in plan: plan["movido"] = None
    plan["clase"] = plan.apply(lambda t: clase_tarima(t, p) if t.get("clase") != "DIRECTA" else "DIRECTA", axis=1)
    en_dia = (plan.fecha_plan == dia) & ((plan.destino == destino) if destino else True)
    desplazadas = []
    nv = ordenar(nuevas, p)
    nv = nv.sort_values(["k_clase", "peso_bruto"], ascending=[True, False])
    for _, t in nv.iterrows():
        t = t.to_dict(); nivel = CLASE[clase_tarima(pd.Series(t), p)]
        dia_df = plan[en_dia & plan.camion_plan.notna()]
        cams = sorted((int(x) for x in dia_df.camion_plan.unique()), reverse=True)
        destino_c, bajar = None, []
        for c in cams:                                                          # 1) holgura
            g = dia_df[dia_df.camion_plan == c]
            if g.peso_bruto.sum() + t["peso_bruto"] <= p.limite and len(g) < p.tarimas_max:
                destino_c = c; log.append(f"{t['descripcion']}: entra al camión {c} (tenía holgura)"); break
        if destino_c is None:                                                   # 2) bajar lo mínimo
            mejor = None
            pos = {tid: i for i, tid in enumerate(ordenar(dia_df, p).tarima_id)}   # posición en la cola del día
            for c in cams:
                g = dia_df[dia_df.camion_plan == c]
                b = _set_a_bajar(g, t, nivel, p)
                if b is None: continue
                exceso = g.peso_bruto.sum() + t["peso_bruto"] - p.limite
                costo = (len(b), -min(CLASE[v.clase] for v in b), -min(pos[v.tarima_id] for v in b),
                         sum(v.peso_bruto for v in b) - max(exceso, 0), -c)
                if mejor is None or costo < mejor[0]: mejor = (costo, c, b)
            if mejor:
                _, destino_c, bajar = mejor
                for v in bajar:
                    m = plan.tarima_id == v.tarima_id
                    plan.loc[m, ["fecha_plan", "camion_plan", "movido"]] = [dia_siguiente, None, "DESPLAZADO"]
                    desplazadas.append(v.tarima_id)
                    log.append(f"  baja del camión {destino_c}: {v.descripcion} ({v.peso_bruto:,.0f} kg, {v.clase.lower()}) → {dia_siguiente}")
                log.append(f"{t['descripcion']}: entra al camión {destino_c} (baja {len(bajar)} tarima/s)")
        if destino_c is None and len(cams) < p.cap(dia):                         # 3) plataforma del día sin usar
            destino_c = (max(cams) if cams else 0) + 1
            log.append(f"{t['descripcion']}: entra al camión {destino_c} (plataforma del día que estaba libre)")
        fila = {**t, "fecha_plan": dia, "camion_plan": destino_c, "movido": "IMPREVISTO", "clase": clase_tarima(pd.Series(t), p)}
        if destino: fila["destino"] = destino
        if destino_c is None:
            fila["fecha_plan"] = "SIN CUPO"; log.append(f"{t['descripcion']}: SIN CUPO el {dia}, decide Importaciones")
        plan = pd.concat([plan, pd.DataFrame([fila])], ignore_index=True)
        en_dia = (plan.fecha_plan == dia) & ((plan.destino == destino) if destino else True)
    if desplazadas and dias_plan and dia_siguiente in dias_plan:               # rearmar el día siguiente
        sel = (plan.fecha_plan == dia_siguiente) & ((plan.destino == destino) if destino else True)
        cams, pend = armar_dia(ordenar(plan[sel], p), p.cap(dia_siguiente), p)
        filas = [{**t, "fecha_plan": dia_siguiente, "camion_plan": c.n} for c in cams for t in c.tarimas]
        plan = pd.concat([plan[~sel], pd.DataFrame(filas)], ignore_index=True)
        if len(pend):
            plan = pd.concat([plan, pend.assign(fecha_plan="SIGUE EN FILA", camion_plan=None)], ignore_index=True)
            log.append(f"{len(pend)} tarima/s del {dia_siguiente} quedan en fila para el siguiente día")
        log.append(f"Se rearmó el {dia_siguiente} con {len(desplazadas)} tarima/s desplazada/s")
    return plan, log
