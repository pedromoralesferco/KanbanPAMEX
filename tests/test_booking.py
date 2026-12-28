"""Consolidado de booking por correo (datos inventados)."""
import json

import pytest

from api import buzon as Z
from motor import booking, entradas
from tests.test_backlog import ENC, linea
from tests.test_buzon_nube import AHORA, BUZON, CLAVE, QUIEN, URL_BASE, Graph, correo
from tests.test_escenarios import local  # noqa: F401
from tests.test_motor_nube import base  # noqa: F401
from tests.test_salidas import armado, fila, tabla
from tests import test_outlook as O
from tools.local.corredor import Corredor

COLS = ["Destino", "O.V. Grupo BARRO", "SKU", "OFERTA DE COMPRA", "Proveedor / Marca", "CANTIDAD DE PALLETS", "CAJAS SOLICITADAS", "MOTIVO", "FACTURAS", "SIGLAS"]
PESOS = {"100001": 30.0, "001234": 20.5}


def html(*filas, cols=COLS):
    f = lambda cs: "<tr>" + "".join(f"<td><p><b><span>{c}<o:p></o:p></span></b></p></td>" for c in cs) + "</tr>"
    return "<p>Buen día, comparto el consolidado.</p><table>" + f(cols) + "".join(f(x) for x in filas) + "</table><p>Saludos</p>"


def pide(ov="4100001", sku="100001", pal="2", cajas="81", destino="HUB Escuintla", marca="DAL TILE + DAL MONTE"):
    return [destino, ov, sku, "55001", marca, pal, cajas, "Venta Puntual", "Stock", "X-1"]


def leer(*filas, recibido="2026-12-17T18:42:00Z", **k):
    return booking.leer("Consolidado booking HUB Escuintla 17/12/2026", recibido, html(*filas, **k), PESOS)


def test_la_tabla_se_vuelve_tarimas():
    r = leer(pide(), pide(ov="4100002", sku="1234", pal="1", cajas="1,080", marca="ALFA"))
    a = [t for t in r["tarimas"] if t["codigo"] == "100001"]
    assert [t["cajas"] for t in a] == [41, 40] and [t["peso_bruto"] for t in a] == [1230, 1200]
    assert {(t["tipo"], t["ov"], t["ofc"], t["destino"], t["referencia"], t["disponible"], t["proveedor"]) for t in a} == {
        ("BOOKING", "4100001", "55001", "HUB", "BOOK 17-12", "2026-12-18", "DALTILE")}
    assert r["tarimas"][2]["codigo"] == "001234" and r["tarimas"][2]["cajas"] == 1080
    assert (r["semana"], r["fuente"], r["avisos"]) == ("2026-S51", "booking 2026-12-17 12:42", [])
    assert len({t["tarima_id"] for t in r["tarimas"]}) == 3


def test_lo_que_no_se_puede_cargar_se_avisa():
    r = leer(pide(), pide(sku="999999"), pide(destino="CEDI Z5"), pide(sku="SIN CODIGO"), pide(pal=""))
    assert len(r["tarimas"]) == 2 and len(r["avisos"]) == 4
    for x in ("sin peso", "fuera del plan", "tienen que ser números", "revise los pallets"):
        assert any(x in a for a in r["avisos"]), x
    with pytest.raises(ValueError, match="el SKU, las cajas"):                            # el formato que solo trae la OV
        leer(["1", "55001", "4100001", "CEDI HUB", "3", "X-1", "900"], cols=["", "", "OV", "Destino", "pallet por pedido", "Pedido1", "peso de pallet por pedido"])
    with pytest.raises(ValueError, match="imagen"):                                       # el que viene como imagen
        booking.leer("CONSOLIDADO BOOKING PARA PROYECTOS", "2026-12-17T18:42:00Z", "<p>Adjunto</p><img src='cid:1'>", PESOS)
    with pytest.raises(ValueError, match="sin peso"):
        leer(pide(sku="999999"))


def test_solo_el_original():
    assert booking.es_booking("CONSOLIDADO BOOKING PARA PROYECTOS | JUEVES") and booking.es_booking("Consolidado booking HUB")
    assert not booking.es_booking("RE: Consolidado booking HUB") and not booking.es_booking("Tabla booking")


def test_outlook_trae_el_cuerpo(tmp_path, monkeypatch):
    monkeypatch.setitem(O.QUIEN, "booking", ["resurtido@ejemplo.com"])
    cs = [O.correo("b1", "Consolidado booking HUB 09/12", "resurtido@ejemplo.com", "2026-12-09T15:00:00Z"),
          O.correo("b2", "RE: Consolidado booking HUB 09/12", "resurtido@ejemplo.com", "2026-12-09T16:00:00Z"),
          O.correo("b3", "Consolidado booking HUB 09/12", "otro@ejemplo.com", "2026-12-09T17:00:00Z")]
    lec, ent = O.lector(tmp_path, O.OutlookFalso(cs, {"b1": html(pide())}))
    assert lec.vuelta(O.AHORA) == ["booking_20261209-150000.json"]


def test_del_buzon_al_plan_y_sale_por_su_ov(base):  # noqa: F811
    b, hilo = base, "1 TRANSB HUB VIERNES 18-12"
    quien = {**QUIEN, "booking": ["resurtido@empresa.test"]}
    leer_ = lambda g: Z.revisar(Z.BaseNube(CLAVE, URL_BASE, "local"), Z.graph.Buzon("i", "a", "s", BUZON, http=g), quien, AHORA)
    g = Graph(correo("p1", "1 TRANSB HUB LUNES 14-12", BUZON, "13T12", [("1 TRANSB HUB LUNES 14-12.xlsx", armado((1, None, [("P1", "100001", "GT 10-12", "123")])))]),
              correo("k1", "Consolidado booking HUB 16/12/2026", "resurtido@empresa.test", "16T15", html=html(pide(pal="2", cajas="80"))))
    codigo, r = leer_(g)
    assert codigo == 200 and r["con_error"] == 0 and r["cargados"] == 2, b.leer("desp_buzon", select="archivos,error")
    hay = b.leer("desp_tarima", semana="eq.2026-S51", tipo="eq.BOOKING", order="tarima_id.asc")
    assert [(t["ov"], t["cajas"], t["referencia"]) for t in hay] == [("4100001", 40, "BOOK 16-12")] * 2
    assert leer_(g)[1]["cargados"] == 0                                                   # no se repite

    # el armado lo rotula con otra fecha; al salir el camión se reconoce por OV y producto
    b.rpc("desp_guardar_armado", p_fecha="2026-12-18", p_transportista="TRANSB", p_destino="HUB", p_entrega=False, p_archivo="x.xlsx", p_filas=[
        {"fila": 1, "camion": 1, "tarima_id": "OTRA-1", "codigo": "100001", "cajas": 40, "ov": "4100001", "referencia": "BOOK 17-12", "factura": "71001", "peso_bruto": 900}])
    b.rpc("desp_guardar_estatus", p_recibido="2026-12-18T18:00:00-06:00", p_asunto="x", p_fuente="x", p_filas=[
        {"fila": 1, "furgon": "F1", "facturas": ["71001"], "factura": "71001", "estatus": "CARGADO", "ubicacion": "DESPACHADO DE MX", "hora_despacho": "17:00", "despachado": True}])
    s = b.leer("v_desp_tarima_salida", semana="eq.2026-S51", factura="eq.71001")
    assert len(s) == 1 and s[0]["tarima_id"] in {t["tarima_id"] for t in hay}


def test_toto_ya_armado_no_se_propone_otra_vez(local):  # noqa: F811
    b, t = local
    carpeta = t / "entradas_toto"
    c = Corredor(b, str(carpeta))
    b.rpc("desp_guardar_armado", p_fecha="2026-12-28", p_transportista="BETA", p_destino="TOTO", p_entrega=False, p_archivo="t.xlsx", p_filas=[
        {"fila": 1, "camion": 1, "tarima_id": "TOTO TOTO 21-12 100009-1", "codigo": "100009", "cajas": 36, "ov": "13", "referencia": "TOTO 21-12", "proveedor": "ALFA", "peso_bruto": 720}])
    cols = ENC + ["adu_bodega", "disponible_bodega"]
    x = linea(13, "100009", 108, dest="CEDI TOTO", bodega="67", adu_bodega="10", disponible_bodega="60")
    (carpeta / "bi.csv").write_text("\n".join(";".join(f[k] for k in cols) for f in (dict(zip(cols, cols)), x)), encoding="utf-8")
    c.vuelta(); c.vuelta()
    assert c.estado["archivos"][0]["ok"], c.estado["archivos"][0]
    hay = b.leer("desp_tarima", semana="eq.2026-S53", referencia="eq.TOTO 21-12", order="tarima_id.asc")
    assert [x["tarima_id"][-1] for x in hay] == ["2", "3"]


def test_entradas_reconoce_el_archivo():
    d = json.dumps({"subject": "Consolidado booking", "receivedDateTime": "2026-12-17T18:42:00Z", "body": {"content": html(pide())}}).encode()
    assert entradas.interpretar("booking_20261217-184200.json", d, PESOS)["tipo"] == "tarimas"
