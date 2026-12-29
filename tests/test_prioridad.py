"""Prioridad de los camiones por día (15_prioridad.sql) y bitácora solo con cambios de personas. Datos inventados."""
import pytest

from motor import escenarios
from tests.test_escenarios import URL_BASE, local  # noqa: F401 — fixture de la base local
from tools.local.corredor import Base, ErrorBase

SEM = "2026-S48"
LUN, MAR = "2026-11-23", "2026-11-24"


def fila(i, fecha, camion, destino="HUB"):
    return {"tarima_id": f"P{i}", "fecha_plan": fecha, "destino": destino, "camion_plan": camion, "clase": "REPEDIDO",
            "codigo": f"0001{camion:02d}", "cajas": 10, "proveedor": "MARCA", "peso_bruto": 1000, "transportista": "ALFA"}


def plan(b):
    filas = [fila(1, LUN, 1), fila(2, LUN, 1), fila(3, LUN, 2), fila(4, LUN, 3), fila(5, MAR, 1), fila(6, LUN, 1, "TOTO")]
    return b.rpc("desp_guardar_plan", p_semana=SEM, p_dias=escenarios.dias_de(SEM), p_config_id=None, p_parametros={}, p_cupos={}, p_kpis={}, p_filas=filas)


def orden(b, pid, fecha, destino="HUB"):
    return [p["camion"] for p in b.leer("desp_prioridad", plan_id=f"eq.{pid}", fecha=f"eq.{fecha}", destino=f"eq.{destino}", order="orden.asc")]


def mover(b, pid, fecha, camion, nueva, lugar, nota=None, destino="HUB"):
    return b.rpc("desp_mover_camion", p_plan_id=pid, p_fecha=fecha, p_destino=destino, p_camion=camion, p_fecha_nueva=nueva, p_orden=lugar, p_nota=nota)


def lugar(r):
    return {"camion": r["camion"], "orden": r["orden"]}


def test_prioridad_y_cambio_de_dia(local):
    b, _ = local
    pid = plan(b)
    assert orden(b, pid, LUN) == []                                               # sin cambios, el orden es el del motor
    assert lugar(mover(b, pid, LUN, 3, LUN, 1, "lo pide el CEDI")) == {"camion": 3, "orden": 1}
    assert orden(b, pid, LUN) == [3, 1, 2]
    assert lugar(mover(b, pid, LUN, 3, LUN, 99)) == {"camion": 3, "orden": 3}            # más allá del final: al final
    assert orden(b, pid, LUN) == [1, 2, 3]

    assert lugar(mover(b, pid, LUN, 1, MAR, 1)) == {"camion": 2, "orden": 1}             # otro día: toma el siguiente cuadro libre
    ts = {t["tarima_id"]: t for t in b.leer("desp_plan_tarima", plan_id=f"eq.{pid}")}
    assert (ts["P1"]["fecha_plan"], ts["P1"]["camion"], ts["P1"]["movido"]) == (MAR, 2, "MANUAL")
    assert (ts["P1"]["datos"]["fecha_plan"], ts["P1"]["datos"]["camion_plan"]) == (MAR, 2)
    assert ts["P6"]["fecha_plan"] == LUN                                          # el de TOTO no se toca
    assert orden(b, pid, LUN) == [2, 3] and orden(b, pid, MAR) == [2, 1]
    assert [l["id_lote"] for l in b.leer("v_desp_lote", plan_id=f"eq.{pid}", camion="eq.2", fecha=f"eq.{MAR}")] == ["20261124-HUB-02"]

    ev = b.leer("desp_evento", plan_id=f"eq.{pid}", tipo="eq.prioridad", order="id.asc")
    assert len(ev) == 3 and all(e["origen"] == "usuario" and e["email"] == "local@pamex" for e in ev)
    assert ev[0]["detalle"]["nota"] == "lo pide el CEDI" and (ev[0]["detalle"]["orden_antes"], ev[0]["detalle"]["orden"]) == (3, 1)
    assert (ev[2]["detalle"]["fecha_nueva"], ev[2]["detalle"]["camion_nuevo"], ev[2]["detalle"]["tarimas"]) == (MAR, 2, 2)

    with pytest.raises(ErrorBase, match="no es un día"):
        mover(b, pid, LUN, 2, "2026-11-30", 1)
    with pytest.raises(ErrorBase, match="ya no está en el plan"):
        mover(b, pid, LUN, 1, LUN, 1)
    with pytest.raises(ErrorBase, match="permiso"):
        mover(Base(URL_BASE, "local-lector"), pid, LUN, 2, LUN, 1)
    b.rpc("desp_descartar_plan", p_plan_id=pid)
    with pytest.raises(ErrorBase, match="descartado"):
        mover(b, pid, LUN, 2, LUN, 1)


def test_no_cambia_de_dia_con_factura(local):
    b, _ = local
    pid = plan(b)
    b.rpc("desp_guardar_facturas", p_fecha=LUN, p_transportista="ALFA", p_destino="HUB",
          p_filas=[{"factura": "99001", "camion": 1, "cuadra": "exacto", "tarimas": 1, "lineas": [{"codigo": "000102", "cajas": 10}]}], p_asunto="prueba", p_recibido="2026-11-23T10:00:00-06:00")
    with pytest.raises(ErrorBase, match="ya tiene factura"):
        mover(b, pid, LUN, 2, MAR, 1)
    assert mover(b, pid, LUN, 2, LUN, 1)["orden"] == 1                            # dentro del día sí
    assert mover(b, pid, LUN, 1, MAR, 1)["orden"] == 1                            # la factura dice camión 1, pero lleva lo del 2


def test_bitacora_separa_usuario_y_sistema(local):
    b, _ = local
    sistema = Base(URL_BASE, "local-sistema")                      # así entra el Corredor
    sistema.rpc("desp_guardar_cupos", p_filas=[{"fecha": "2026-11-25", "plataformas": 3, "causa": "archivo"}])
    b.rpc("desp_guardar_cupos", p_filas=[{"fecha": "2026-11-26", "plataformas": 4, "causa": "a mano"}])
    ev = {e["detalle"]["nota"]: e for e in b.leer("desp_evento", tipo="eq.cupo") if e["detalle"].get("nota") in ("archivo", "a mano")}
    assert ev["archivo"]["origen"] == "sistema" and ev["archivo"]["email"] == "sistema@pamex"
    assert ev["a mano"]["origen"] == "usuario"


# ---------------------------------------------------------------- acomodo de la semana por el cupo del día
S47 = "2026-S47"
D47 = escenarios.dias_de(S47)                                                     # lunes 16 a sábado 21 de noviembre


def plan_con_cupo(b, filas, cupo):
    return b.rpc("desp_guardar_plan", p_semana=S47, p_dias=D47, p_config_id=None, p_parametros={},
                 p_cupos={"total": {d: cupo.get(d, 1) for d in D47}}, p_kpis={}, p_filas=filas)


def test_acomodo_en_cascada(local):
    b, _ = local
    lun, mar, mie = D47[:3]
    filas = [fila("a1", lun, 1), fila("a2", lun, 2), fila("b1", mar, 1), fila("b2", mar, 1, "TOTO"), fila("c1", mie, 1)]
    pid = plan_con_cupo(b, filas, {lun: 2, mar: 2, mie: 2})
    antes = b.leer("desp_plan_tarima", plan_id=f"eq.{pid}")
    sim = b.rpc("desp_mover_camion", p_plan_id=pid, p_fecha=mie, p_destino="HUB", p_camion=1,
                                                            p_fecha_nueva=lun, p_orden=1, p_simular=True)
    assert sim["simulado"] and sim["camion"] == 3 and sim["orden"] == 1
    assert [(p["camion"], p["de"], p["a"], p["camion_nuevo"]) for p in sim["pasos"]] == [(2, lun, mar, 2), (1, mar, mie, 1)]
    assert b.leer("desp_plan_tarima", plan_id=f"eq.{pid}") == antes                # simular no guarda nada
    assert not b.leer("desp_evento", plan_id=f"eq.{pid}", tipo="eq.prioridad")

    r = mover(b, pid, mie, 1, lun, 1, "urgente del CEDI")
    assert r["pasos"] == sim["pasos"] and not r["simulado"]
    ts = {t["tarima_id"]: (t["fecha_plan"], t["camion"]) for t in b.leer("desp_plan_tarima", plan_id=f"eq.{pid}")}
    assert ts == {"Pa1": (lun, 1), "Pc1": (lun, 3), "Pa2": (mar, 2), "Pb1": (mie, 1), "Pb2": (mar, 1)}
    assert orden(b, pid, lun) == [3, 1] and orden(b, pid, mar) == [2] and orden(b, pid, mie) == [1]
    ev = b.leer("desp_evento", plan_id=f"eq.{pid}", tipo="eq.prioridad")[0]
    assert len(ev["detalle"]["acomodo"]) == 2 and ev["detalle"]["nota"] == "urgente del CEDI" and ev["origen"] == "usuario"


def test_acomodo_hasta_la_semana_siguiente(local):
    b, _ = local
    filas = [fila(f"s{i}", d, 1) for i, d in enumerate(D47)]                    # un camión por día y cupo de 1
    pid = plan_con_cupo(b, filas, {})
    r = mover(b, pid, D47[0], 1, D47[3], 1)                                       # el lunes al jueves
    assert [(p["de"], p["a"]) for p in r["pasos"]] == [(D47[3], D47[4]), (D47[4], D47[5]), (D47[5], None)]
    assert "pasa a la semana siguiente" in r["avisos"][0]
    t = b.leer("desp_plan_tarima", plan_id=f"eq.{pid}", tarima_id="eq.Ps5")[0]   # el del sábado
    assert (t["fecha_plan"], t["camion"], t["datos"]["fecha_plan"], t["movido"]) == ("SIGUE EN FILA", None, "SIGUE EN FILA", "MANUAL")


def test_acomodo_no_recorre_lo_facturado(local):
    b, _ = local
    lun, mar = D47[:2]
    pid = plan_con_cupo(b, [fila("f1", lun, 1), fila("f2", mar, 1)], {lun: 1, mar: 1})
    b.rpc("desp_guardar_facturas", p_fecha=lun, p_transportista="ALFA", p_destino="HUB",
          p_filas=[{"factura": "99047", "camion": 1, "cuadra": "exacto", "tarimas": 1, "lineas": [{"codigo": "000101", "cajas": 10}]}], p_asunto="prueba")
    r = mover(b, pid, mar, 1, lun, 2)
    assert r["pasos"] == [] and "ningún otro camión de HUB" in r["avisos"][0]


def test_todos_los_scripts_aceptan_los_mismos_eventos():
    """La base local vuelve a correr todos los scripts al abrir: si uno redefine la lista de tipos sin alguno que ya está
    guardado (por ejemplo 'prioridad'), la base no arranca."""
    import glob
    import os
    import re
    listas = {}
    for f in sorted(glob.glob(os.path.join(os.path.dirname(__file__), "..", "Supabase", "*.sql"))):
        m = re.search(r"desp_evento_tipo_check check \(tipo in \((.*?)\)\)", open(f, encoding="utf-8").read(), re.S)
        if m:
            listas[os.path.basename(f)] = set(re.findall(r"'(\w+)'", m.group(1)))
    assert len(listas) >= 4 and "prioridad" in listas["15_prioridad.sql"]
    assert all(v == listas["15_prioridad.sql"] for v in listas.values()), {k: listas["15_prioridad.sql"] - v for k, v in listas.items()}
