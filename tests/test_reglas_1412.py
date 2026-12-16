"""Reglas acordadas el 14/12/2026 (CONTEXTO_MOTOR_DESPACHOS.md, secciones 6 y 8). Datos inventados."""
import pandas as pd

from motor import flota as F
from motor import kpis as K
from motor import motor as M
from motor import servicio as S

DIAS = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"]   # lunes a sábado


def tarima(i, prov="LAMOSA", kg=1500.0, destino="HUB", dia=DIAS[0], **kw):
    return {"tarima_id": f"T{i}", "codigo": f"{100000 + i % 7}", "proveedor": prov, "peso_bruto": kg,
            "destino": destino, "disponible": dia, "ov": "OV1", "cajas": 50, "referencia": "GT 11-12", **kw}


def plan_de(r):
    return pd.DataFrame(r["plan"])


# ---------------------------------------------------------------- regla 13
def test_no_urgente_linea_antes_que_descontinuado():
    p = M.Parametros()
    pool = pd.DataFrame([tarima(1, familia="DESCONTINUADO", adu=99), tarima(2, familia="LINEA", adu=1),
                         tarima(3, familia="DESCONTINUADO", urgente=1, crit=1)])
    for c in ("crit", "meses", "adu", "urgente"):
        pool[c] = pd.to_numeric(pool.get(c), errors="coerce")
    orden = list(M.ordenar(pool, p, hoy=DIAS[0]).tarima_id)
    assert orden == ["T3", "T2", "T1"]      # urgente descontinuado se respeta; LINEA antes que DESCONTINUADO


# ---------------------------------------------------------------- regla 14
def test_atraso_de_7_dias_sube_de_prioridad():
    viejas = [tarima(i, dia="2026-12-03") for i in range(15)]            # 9 días de despacho esperando
    nuevas = [tarima(100 + i, adu=500) for i in range(15)]
    urg = [tarima(200 + i, urgente=1, crit=1) for i in range(3)]
    r = S.planificar({"dias": DIAS, "cupo_total": {d: 1 for d in DIAS}, "tarimas": viejas + nuevas + urg,
                      "parametros": {"tope_semanal": None}})
    plan = plan_de(r)
    dia1 = plan[plan.fecha_plan == DIAS[0]]
    assert set(f"T{200 + i}" for i in range(3)) <= set(dia1.tarima_id)          # urgentes primero
    assert dia1.tarima_id.str.match(r"T\d$|T1[0-4]$").sum() == 12              # luego las atrasadas
    assert plan[plan.tarima_id == "T0"].atrasado.iloc[0]
    assert r["kpis"]["atrasadas"] >= 12


def test_lo_disponible_antes_de_la_semana_entra_el_primer_dia():
    r = S.planificar({"dias": DIAS, "tarimas": [tarima(1, dia="2026-12-09")]})
    assert plan_de(r).fecha_plan.iloc[0] == DIAS[0]


# ---------------------------------------------------------------- regla 15
def test_tarimas_max_es_tope_blando():
    ligeras = [tarima(i, kg=500) for i in range(25)]
    duro = S.planificar({"dias": DIAS[:1], "cupo_total": {DIAS[0]: 1}, "tarimas": ligeras,
                         "parametros": {"tarimas_blando": False}})
    blando = S.planificar({"dias": DIAS[:1], "cupo_total": {DIAS[0]: 1}, "tarimas": ligeras})
    assert duro["camiones"][0]["n"] == 21 and duro["kpis"]["sin_cupo"] == 4
    assert blando["camiones"][0]["n"] == 25 and blando["kpis"]["sobre_tarimas"] == 1
    assert blando["camiones"][0]["kg"] <= 23_500


# ---------------------------------------------------------------- regla 7
def test_cupo_total_reparte_entre_destinos_por_prioridad():
    hub = [tarima(i, adu=1) for i in range(30)]                              # repedido HUB: 2 camiones
    toto = [tarima(100 + i, destino="TOTO", urgente=1, crit=1) for i in range(5)]
    r = S.planificar({"dias": DIAS[:1], "cupo_total": {DIAS[0]: 1}, "tarimas": hub + toto})
    cams = pd.DataFrame(r["camiones"])
    assert len(cams) == 1 and cams.destino.iloc[0] == "TOTO"                 # el urgente de Toto gana la plataforma
    assert r["modo"] == "total"
    plan = plan_de(r)
    assert (plan.groupby(["fecha_plan", "destino", "camion_plan"]).destino.nunique() == 1).all()


def test_cupo_total_cuenta_las_directas_y_usa_15_por_defecto():
    hub = [tarima(i) for i in range(600)]
    directas = [tarima(900 + i, destino="CLIENTE1", tipo="DIRECTA", fecha_compromiso=DIAS[1]) for i in range(10)]
    r = S.planificar({"dias": DIAS[:2], "tarimas": hub + directas, "parametros": {"tope_semanal": None}})
    cams = pd.DataFrame(r["camiones"])
    por_dia = cams.groupby("fecha_plan").size().to_dict()
    assert por_dia == {DIAS[0]: 15, DIAS[1]: 15}
    assert (cams[cams.fecha_plan == DIAS[1]].destino == "CLIENTE1").sum() == 1
    assert any("directas 1" in l for l in r["log"])


def test_tope_semanal():
    r = S.planificar({"dias": DIAS, "tarimas": [tarima(i) for i in range(600)], "parametros": {"tope_semanal": 20}})
    assert r["kpis"]["camiones"] == 20
    assert any("20 de 20" in l for l in r["log"])


def test_imprevisto_con_cupo_total_abre_plataforma_libre():
    base = S.planificar({"dias": DIAS[:2], "cupo_total": {d: 3 for d in DIAS[:2]},
                         "tarimas": [tarima(i, urgente=1, crit=1) for i in range(15)]})
    assert base["kpis"]["camiones"] == 1
    r = S.imprevisto({"plan": base["plan"], "dias": DIAS[:2], "dia": DIAS[0], "cupo_total": {d: 3 for d in DIAS[:2]},
                      "nuevas": [tarima(900 + i, destino="TOTO", urgente=1, crit=1) for i in range(2)]})
    plan = plan_de(r)
    assert (plan[plan.tarima_id.str.startswith("T90")].fecha_plan == DIAS[0]).all()
    assert any("plataforma del día que estaba libre" in l for l in r["log"])


# ---------------------------------------------------------------- tarifas con vigencia (catálogo)
CATALOGO = [
    {"concepto": "tipo_cambio", "monto": 8, "moneda": "GTQ", "vigente_desde": "2026-01-01"},
    {"concepto": "flete", "destino": "HUB", "transportista": "A", "monto": 100, "vigente_desde": "2026-01-01"},
    {"concepto": "flete", "destino": "HUB", "transportista": "A", "monto": 90, "vigente_desde": "2026-12-16"},
    {"concepto": "flete", "destino": "HUB", "transportista": "B", "monto": 95, "vigente_desde": "2026-01-01"},
    {"concepto": "custodio", "proveedor": "X", "monto": 30, "vigente_desde": "2026-01-01", "activo": True},
    {"concepto": "custodio", "proveedor": "Y", "monto": 25, "vigente_desde": "2026-01-01", "activo": False},
    {"concepto": "despacho_primera", "monto": 10, "moneda": "USD", "vigente_desde": "2026-01-01"},
    {"concepto": "despacho_adicional", "monto": 5, "moneda": "USD", "vigente_desde": "2026-01-01"},
    {"concepto": "declaracion", "monto": 7, "vigente_desde": "2026-01-01"},
]


def test_tarifa_vigente_por_fecha_y_moneda():
    t = K.Tarifas.desde(CATALOGO)
    assert t.flete("2026-12-15", "HUB", "A") == 100
    assert t.flete("2026-12-16", "HUB", "A") == 90                  # cambió a media semana
    assert t.flete("2026-12-15", "HUB") == 95                       # sin transportista: el más barato
    assert t.monto("custodio", "2026-12-15") == 30                  # solo el activo
    assert t.monto("despacho_primera", "2026-12-15") == 80          # USD x tipo de cambio
    cm = pd.DataFrame([{"fecha_plan": "2026-12-15", "destino": "HUB", "transportista": "B", "pv": 3}])
    c = K.costo_camiones(cm, t).iloc[0]
    assert c.costo_q == 95 + 30 + (80 + 2 * 40) + 3 * 7


def test_formato_plano_anterior_sigue_funcionando():
    t = K.Tarifas.desde({"flete_q": {"HUB": 7}, "marchamo_q": 2, "despacho_primera_usd": 1, "tipo_cambio": 7.75})
    assert t.flete(None, "HUB") == 7 and t.monto("custodio", None) == 2 and t.monto("despacho_primera", None) == 7.75


# ---------------------------------------------------------------- flota: más barato primero
def test_flota_mas_barato_primero_con_tope():
    transp = [{"nombre": "A", "destinos": ["HUB"], "tope_dia": 2}, {"nombre": "B", "destinos": ["HUB", "TOTO"], "tope_dia": 1},
              {"nombre": "C", "destinos": ["TOTO"], "tope_dia": None}]
    r = S.planificar({"dias": DIAS[:1], "cupo_total": {DIAS[0]: 6}, "tarifas": CATALOGO, "transportistas": transp,
                      "tarimas": [tarima(i) for i in range(60)] + [tarima(300 + i, destino="TOTO", urgente=1) for i in range(15)]})
    ped = {(x["destino"], x["transportista"]): x["camiones"] for x in r["pedido"]}
    # HUB el 14/12: B (95) es más barato que A (100) -> B hasta su tope (1), luego A hasta el suyo (2), 1 por asignar
    assert ped[("HUB", "B")] == 1 and ped[("HUB", "A")] == 2
    # TOTO: B ya usó su tope del día (es por transportista, sumando destinos) -> C
    assert ped[("TOTO", "C")] == 1
    assert ped[("HUB", None)] == r["kpis"]["por_asignar"] == 1
    assert any("por asignar" in l for l in r["log"])
    plan = plan_de(r)
    assert set(plan.transportista.dropna()) == {"A", "B", "C"}


def test_flota_sin_catalogo_deja_todo_por_asignar():
    cm = pd.DataFrame([{"fecha_plan": DIAS[0], "destino": "HUB", "camion_plan": 1}])
    out, log = F.asignar(cm, [], K.Tarifas())
    assert out.transportista.isna().all() and log == []
