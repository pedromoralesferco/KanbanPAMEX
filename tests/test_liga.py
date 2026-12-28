"""La factura se liga al camión del plan por lo que lleva, no por su número (17_liga_facturas.sql). Datos inventados."""
import pytest

from tests.test_escenarios import local  # noqa: F401 — fixture de la base local
from tools.local.corredor import ErrorBase

S, LUN, MAR = "2026-S41", "2026-10-05", "2026-10-06"


def plan(b, camiones):
    """camiones: {(fecha, destino, n, transportista): {codigo: cajas}}"""
    filas = [{"tarima_id": f"L{f[-2:]}{d}{n}{c}", "codigo": c, "proveedor": "M1", "peso_bruto": 1000, "cajas": cj, "destino": d, "clase": "REPEDIDO",
              "fecha_plan": f, "camion_plan": n, "transportista": t} for (f, d, n, t), x in camiones.items() for c, cj in x.items()]
    return b.rpc("desp_guardar_plan", p_semana=S, p_dias=[LUN, MAR], p_config_id=None, p_parametros={}, p_cupos={}, p_kpis={}, p_filas=filas)


def factura(b, num, armado, lleva, tr="ALFA", fecha=LUN, destino="HUB"):
    b.rpc("desp_guardar_facturas", p_fecha=fecha, p_transportista=tr, p_destino=destino, p_filas=[{
        "factura": num, "camion": armado, "cuadra": "exacto", "tarimas": 1, "lineas": [{"codigo": c, "cajas": n} for c, n in lleva.items()]}])


def liga(b, pid):
    return {x["factura"]: (x["fecha"], x["destino"], x["camion"], x["coincide"]) for x in b.leer("v_desp_camion_factura", plan_id=f"eq.{pid}")}


def test_liga_por_contenido(local):  # noqa: F811
    b, _ = local
    igual = {"100009": 40}
    pid = plan(b, {(LUN, "HUB", 1, "ALFA"): {"100001": 100, "100002": 50}, (LUN, "HUB", 2, "ALFA"): {"100003": 80, "100004": 80},
                   (LUN, "HUB", 3, "BETA"): {"100005": 100}, (LUN, "HUB", 4, "ALFA"): {"100006": 60, "100007": 40},
                   (MAR, "HUB", 1, "ALFA"): igual, (MAR, "HUB", 2, "ALFA"): igual})
    factura(b, "71001", 1, {"100003": 80, "100004": 80})                         # en el armado es el 1; en el plan, el 2
    factura(b, "71002", 2, {"100001": 100, "100002": 30})                        # se corrigió: lleva 20 cajas menos
    factura(b, "71003", 3, {"100005": 100})                                      # es la carga de BETA, pero la llevó ALFA
    factura(b, "71004", 4, {"100008": 100})                                      # nada de esto está en el plan
    factura(b, "71005", 5, {"100006": 60})                                       # un camión con dos facturas
    b.rpc("desp_guardar_facturas", p_fecha=LUN, p_transportista="ALFA", p_destino="HUB",
          p_filas=[{"factura": "71006", "camion": 5, "cuadra": "exacto", "lineas": [{"codigo": "100007", "cajas": 40}]}])
    factura(b, "71007", None, igual, fecha=MAR)                                  # sin armado todavía
    factura(b, "71008", 1, igual, fecha=MAR)                                     # idéntica a la anterior: cada una a un camión distinto
    r = liga(b, pid)
    assert r["71001"] == (LUN, "HUB", 2, 1) and r["71002"][:3] == (LUN, "HUB", 1) and 0.8 < r["71002"][3] < 0.9
    assert "71003" not in r and "71004" not in r
    assert r["71005"] == r["71006"] == (LUN, "HUB", 4, 1)
    assert {r["71007"][2], r["71008"][2]} == {1, 2}

    # con factura no cambia de transportista; el que solo comparte el número de armado, sí
    pon = lambda c, t: b.rpc("desp_asignar_transportista", p_plan_id=pid, p_fecha=LUN, p_destino="HUB", p_camion=c, p_transportista=t)
    b.rpc("desp_guardar_transportista", p_nombre="BETA", p_destinos=["HUB"], p_tope_dia=5)
    with pytest.raises(ErrorBase, match="ya tiene factura"):
        pon(2, "BETA")
    pon(3, "ALFA")                                                               # ahora sí es de quien lo llevó
    assert liga(b, pid)["71003"] == (LUN, "HUB", 3, 1)
    b.rpc("desp_guardar_transportista", p_nombre="BETA", p_destinos=["HUB"], p_tope_dia=5, p_activo=False)

    # una factura anulada deja de contar en su camión
    b.rpc("desp_anular_facturas", p_fecha=LUN, p_transportista="ALFA", p_destino="HUB", p_filas=[{"factura": "71001", "correcta": "71099"}])
    assert "71001" not in liga(b, pid)


def test_liga_con_el_armado(local):  # noqa: F811
    """Sin el PDF, la factura escrita en el armado se liga por lo que dice el armado."""
    b, _ = local
    pid = plan(b, {(MAR, "TOTO", 1, "ALFA"): {"200001": 30}, (MAR, "TOTO", 2, "ALFA"): {"200002": 30}})
    b.rpc("desp_guardar_armado", p_fecha=MAR, p_transportista="ALFA", p_destino="TOTO", p_entrega=False,
          p_filas=[{"camion": 1, "factura": "72001", "tarima_id": "Z1", "codigo": "200002", "cajas": 30},
                   {"camion": 2, "factura": None, "tarima_id": "Z2", "codigo": "200001", "cajas": 30}])
    assert liga(b, pid) == {"72001": (MAR, "TOTO", 2, 1)}                        # el camión 2 del armado todavía no tiene factura


def test_manda_el_armado_vigente(local):  # noqa: F811
    """El armado se volvió a mandar en otro orden: la factura guardada como camión 1 ahora es la del 2."""
    b, _ = local
    pid = plan(b, {(LUN, "TOTO", 1, "ALFA"): {"300001": 30}, (LUN, "TOTO", 2, "ALFA"): {"300002": 30}})
    factura(b, "73001", 1, {"300002": 30}, destino="TOTO")
    b.rpc("desp_guardar_armado", p_fecha=LUN, p_transportista="ALFA", p_destino="TOTO", p_entrega=False,
          p_filas=[{"camion": 1, "factura": "73002", "tarima_id": "Y1", "codigo": "300001", "cajas": 30},
                   {"camion": 2, "factura": "73001", "tarima_id": "Y2", "codigo": "300002", "cajas": 30}])
    assert liga(b, pid) == {"73001": (LUN, "TOTO", 2, 1), "73002": (LUN, "TOTO", 1, 1)}
    assert {x["factura"]: x["armado"] for x in b.leer("v_desp_camion_factura", plan_id=f"eq.{pid}")} == {"73001": 2, "73002": 1}
