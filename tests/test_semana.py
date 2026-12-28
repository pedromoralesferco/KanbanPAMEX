"""Vista Semana: asignar transportista a mano y conservar los imprevistos (script 16_semana.sql)."""
from __future__ import annotations

import pytest

from motor import servicio
from tests.test_escenarios import URL_BASE, local  # noqa: F401 — la base local de verdad
from tools.local.corredor import Base, ErrorBase

LUN, MAR, S = "2026-11-23", "2026-11-24", "2026-S48"


def fila(i, fecha, camion, tr=None, **k):
    return {"tarima_id": f"S{i}", "codigo": f"C{i}", "descripcion": f"P{i}", "proveedor": "M1", "peso_bruto": 11000, "cajas": 10, "destino": "HUB", "tipo": "REPEDIDO",
            "referencia": "GT 20-11", "disponible": "2026-11-20", "clase": "REPEDIDO", "fecha_plan": fecha, "camion_plan": camion, "transportista": tr, "urgente": 0, "crit": 0, "meses": None, **k}


def guardar(b, filas, origen=None, tipo="corrida"):
    return b.rpc("desp_guardar_plan", p_semana=S, p_dias=[LUN, MAR], p_config_id=None, p_parametros={}, p_cupos={}, p_kpis={}, p_filas=filas, p_tipo=tipo, p_origen_id=origen)


def test_asignar_transportista(local):  # noqa: F811
    b, _ = local
    pid = guardar(b, [fila(1, LUN, 1), fila(2, LUN, 2)])
    pon = lambda c, t, base=b: base.rpc("desp_asignar_transportista", p_plan_id=pid, p_fecha=LUN, p_destino="HUB", p_camion=c, p_transportista=t)
    pon(1, "alfa")
    ts = {t["tarima_id"]: t["datos"]["transportista"] for t in b.leer("desp_plan_tarima", plan_id=f"eq.{pid}")}
    assert ts == {"S1": "ALFA", "S2": None}
    e = b.leer("desp_evento", plan_id=f"eq.{pid}", tipo="eq.ajuste_manual")
    assert len(e) == 1 and e[0]["origen"] == "usuario" and e[0]["detalle"]["transportista"] == "ALFA"
    pon(1, "ALFA")                                                               # lo mismo: no ensucia la bitácora
    assert len(b.leer("desp_evento", plan_id=f"eq.{pid}", tipo="eq.ajuste_manual")) == 1
    with pytest.raises(ErrorBase, match="no es un transportista activo"):
        pon(1, "NADIE")
    b.rpc("desp_guardar_transportista", p_nombre="GAMA", p_destinos=["TOTO"], p_tope_dia=1)
    with pytest.raises(ErrorBase, match="no va a HUB"):
        pon(1, "GAMA")
    with pytest.raises(ErrorBase, match="ya no está en el plan"):
        pon(9, "ALFA")
    with pytest.raises(ErrorBase, match="permiso"):
        pon(2, "ALFA", Base(URL_BASE, "local-lector"))


def test_el_imprevisto_hereda_el_orden_y_queda_en_la_semana(local):  # noqa: F811
    b, _ = local
    p1 = guardar(b, [fila(11, LUN, 1), fila(12, LUN, 2), fila(13, LUN, 3)])
    b.rpc("desp_mover_camion", p_plan_id=p1, p_fecha=LUN, p_destino="HUB", p_camion=3, p_fecha_nueva=LUN, p_orden=1)
    p2 = guardar(b, [fila(11, LUN, 1), fila(12, LUN, 2), fila(13, LUN, 3), fila(14, LUN, 2, movido="IMPREVISTO", urgente=1.0)], p1, "imprevisto")
    assert b.rpc("desp_ligar_imprevisto", p_origen_id=p1, p_plan_id=p2) == 1
    assert [x["camion"] for x in b.leer("desp_prioridad", plan_id=f"eq.{p2}", order="orden.asc")] == [3, 1, 2]
    t = b.leer("desp_tarima", semana=f"eq.{S}", tarima_id="eq.S14")
    assert len(t) == 1 and t[0]["fuente"] == "IMPREVISTO" and t[0]["urgente"] == 1
    with pytest.raises(ErrorBase, match="no sale del plan"):
        b.rpc("desp_ligar_imprevisto", p_origen_id=p2, p_plan_id=p1)
    b.rpc("desp_descartar_plan", p_plan_id=p2)                                    # se descarta: tampoco queda pendiente en la semana
    assert b.leer("desp_tarima", semana=f"eq.{S}", tarima_id="eq.S14") == []


def test_el_imprevisto_no_cambia_a_los_transportistas_que_ya_estaban():
    trs = [{"nombre": "ALFA", "destinos": ["HUB"], "tope_dia": 5}, {"nombre": "BETA", "destinos": ["HUB"], "tope_dia": 5}]
    plan = [fila(i * 10 + j, LUN, i, "BETA") for i in (1, 2) for j in (1, 2)]
    nueva = {k: v for k, v in fila(99, None, None, urgente=1).items() if k not in ("fecha_plan", "camion_plan", "transportista", "clase")}
    r = servicio.imprevisto({"plan": plan, "nuevas": [nueva], "dia": LUN, "dias": [LUN, MAR], "destino": "HUB", "transportistas": trs, "cupo_total": {LUN: 5, MAR: 5}})
    por = {(t["fecha_plan"], t["camion_plan"]): t["transportista"] for t in r["plan"]}
    assert por[(LUN, 1)] == por[(LUN, 2)] == "BETA"
    assert set(por.values()) <= {"ALFA", "BETA"}


def test_el_imprevisto_no_toca_los_camiones_cerrados():
    """El 2 del lunes tiene factura: lo nuevo entra al 1. El 1 del martes también: al rearmar el martes se queda como estaba."""
    trs = [{"nombre": "ALFA", "destinos": ["HUB"], "tope_dia": 9}]
    plan = [fila(1, LUN, 1, "ALFA"), fila(2, LUN, 1, "ALFA"), fila(3, LUN, 2, "ALFA"), fila(4, LUN, 2, "ALFA"), fila(5, MAR, 1, "ALFA"), fila(6, MAR, 2, "ALFA")]
    nuevas = [{k: v for k, v in fila(9, None, None, urgente=1).items() if k not in ("fecha_plan", "camion_plan", "clase", "transportista")}]
    p = {"plan": plan, "nuevas": nuevas, "dias": [LUN, MAR], "dia": LUN, "cupo_total": {LUN: 2, MAR: 5}, "transportistas": trs, "destino": "HUB", "parametros": {"peso_max_kg": 23500}}
    donde = lambda r: {t["tarima_id"]: (t["fecha_plan"], t["camion_plan"]) for t in r["plan"]}
    libre = donde(servicio.imprevisto(p))
    assert libre["S9"] == (LUN, 2)                                               # sin cerrados, entra al último
    r = donde(servicio.imprevisto({**p, "cerrados": [{"fecha": LUN, "destino": "HUB", "camion": 2}, {"fecha": MAR, "destino": "HUB", "camion": 1}]}))
    assert r["S9"] == (LUN, 1) and r["S3"] == r["S4"] == (LUN, 2)
    assert r["S5"] == (MAR, 1) and [x for x, d in r.items() if d == (MAR, 1)] == ["S5"]
    todos = [{"fecha": LUN, "destino": "HUB", "camion": n} for n in (1, 2)]
    assert donde(servicio.imprevisto({**p, "cerrados": todos}))["S9"][0] == "SIN CUPO"
