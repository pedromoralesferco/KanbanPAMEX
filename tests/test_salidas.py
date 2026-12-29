"""Qué camiones ya salieron: correo de estatus del predio + factura del armado (todo con datos inventados)."""
import io
import json
import os
from email.message import EmailMessage

import pandas as pd
import pytest

from motor import armados, entradas, escenarios, salidas
from tests.test_escenarios import URL_BASE, local  # noqa: F401 — la misma base local de prueba
from tools.local.corredor import Base, Corredor, datos_semana

SEM = "2026-S51"
ENC = ["CABEZAL", "TC", "TRANSPORTE", "FACTURA GB", "CARTA PORTE", "STATUS DE OPERACIÓN", "UBICACIÓN", "HORA DE DESPACHO"]


def tabla(*filas):
    celdas = lambda f: "".join(f"<td>{c}</td>" for c in f)
    return "<table><tr>" + celdas(ENC) + "</tr>" + "".join("<tr>" + celdas(f) + "</tr>" for f in filas) + "</table>"


def fila(cab, factura, estatus="CARGADO", ubicacion="PROCESO DE DESPACHO", hora=""):
    return [cab, "TC0" + cab, "TRANSX", factura, "CP9" + cab[:3], estatus, ubicacion, hora]


def eml(fecha, *filas, asunto="ESTATUS DE UNIDADES"):
    m = EmailMessage()
    m["Subject"], m["Date"], m["From"] = asunto, fecha, "predio@ejemplo.com"
    m.set_content("ver html")
    m.add_alternative("<p>Buen día</p>" + tabla(*filas), subtype="html")
    return bytes(m)


def armado(*camiones):
    """camiones: (número, factura o None, [(tarima, código, corte, ov)])"""
    filas = [[None] * 7 + ["2 TRANSX"], [None] * 7 + ["HUB", None, "LUNES"]]
    for n, fac, ts in camiones:
        filas.append([f"CAMION No. {n}", None, f"FACTURA NO. {fac}" if fac else None])
        filas.append(["Facts.", "Tarimas", "Cajas", "MT2", "PESO BRUTO", "DESCRIPCCION", "PROVEEDOR", "OV", "OFERTA", "CODIGO", "REFERENCIA", "COMENTARIOS POR CAMBIOS"])
        filas += [[t, 1, 40, 50, 2000, "PISO", "MARCA", ov, "7001", cod, corte, ""] for t, cod, corte, ov in ts]
    b = io.BytesIO()
    pd.DataFrame([f + [None] * (12 - len(f)) for f in filas]).to_excel(b, header=False, index=False)
    return b.getvalue()


def test_armado_sin_el_titulo_de_proveedor():
    def excel(titulos):
        b = io.BytesIO()
        pd.DataFrame([[None] * 7 + ["1 TRANSX", None], [None] * 7 + ["HUB", None], ["CAMION No. 1", None, "FACTURA No. 50001"] + [None] * 6, titulos,
                      ["P1", 1, 40, 50, "PISO", 2000, 1900, "MARCA A", "123"]]).to_excel(b, header=False, index=False)
        return b.getvalue()
    t = ["Facts.", "Tarimas", "Cajas", "MT2", "Descripccion", "Peso Bruto", "Peso Neto", "Proveedor", "CODIGO"]
    leer = lambda ts: armados.leer_armado(io.BytesIO(excel(ts)), 2026, nombre="1 TRANSX HUB LUNES 14-12.xlsx").to_dict("records")  # noqa: E731
    con = leer(t)
    assert con[0]["proveedor"] == "MARCA A" and con[0]["factura"] == "50001"
    assert leer([x if x != "Proveedor" else None for x in t]) == con
    with pytest.raises(ValueError, match="camión 1 le falta la columna CAJAS"):
        leer([x if x != "Cajas" else None for x in t])


def test_una_marca_con_dos_nombres_es_la_misma():
    """Los armados traen «DALTILE» y «DAL TILE»: si se guardan distinto, la OV y la OFC no llegan a las tarimas del repedido."""
    b = io.BytesIO()
    enc = ["Facts.", "Tarimas", "Cajas", "MT2", "PESO BRUTO", "DESCRIPCCION", "PROVEEDOR", "OV", "OFERTA", "CODIGO", "REFERENCIA", "COMENTARIOS POR CAMBIOS"]
    pd.DataFrame([[None] * 7 + ["1 TRANSX"] + [None] * 4, [None] * 7 + ["HUB"] + [None] * 4, ["CAMION No. 1"] + [None] * 11, enc]
                 + [[t, 1, 40, 50, 2000, "PISO", m, "2001", "7001", "100001", "GT 14-12", ""] for t, m in (("P1", "DALTILE"), ("P2", "Dal  Tile "))]).to_excel(b, header=False, index=False)
    r = entradas.interpretar("1 TRANSX HUB LUNES 14-12.xlsx", b.getvalue())
    assert r["documentos"] == [{"referencia": "GT 14-12", "proveedor": "DALTILE", "ov": "2001", "ofc": "7001", "pais": "GT"}]
    assert {f["proveedor"] for f in r["armado"]["filas"]} == {"DALTILE"}
    assert entradas.interpretar("documentos.csv", b"referencia;proveedor;ov;ofc\nGT 14-12;dal tile;2001;7001\n")["filas"][0]["proveedor"] == "DALTILE"


# ---------------------------------------------------------------- leer el correo
def test_facturas_de_una_celda():
    assert salidas.facturas("10003, 10004") == ["10003", "10004"] and salidas.facturas(None) == [] and salidas.facturas("S/F") == []


def test_correo_eml():
    r = entradas.interpretar("estatus.eml", eml("Mon, 14 Dec 2026 18:05:00 -0600", fila("111AAA", "50001", ubicacion="DESPACHADO DE MX", hora="17:30"),
                                                fila("222BBB", "50002, 50003")))
    assert r["tipo"] == "estatus" and r["recibido"] == "2026-12-14T18:05:00-06:00" and r["facturas"] == 3
    assert r["filas"][0]["cabezal"] == "C-111AAA" and r["filas"][0]["despacho"] == "17:30" and r["filas"][1]["factura"] == "50002, 50003"
    assert "2 camiones, 3 facturas, 1 despachados" in r["resumen"]


@pytest.mark.parametrize("enviado,esperado", [("lunes, 14 de diciembre de 2026 18:05", "2026-12-14T18:05:00-06:00"),
                                              ("Monday, December 14, 2026 6:05 PM", "2026-12-14T18:05:00-06:00"),
                                              ("14/12/2026 07:40", "2026-12-14T07:40:00-06:00")])
def test_correo_guardado_como_html(enviado, esperado):
    cita = "<p><b>Enviado el:</b> viernes, 11 de diciembre de 2026 9:00</p>"          # el hilo citado no manda
    html = (f"<html><head><title>x</title></head><body><p><b>De:</b> Predio<br><b>Enviado el:</b>&nbsp;{enviado}<br><b>Asunto:</b> RE: ESTATUS DE UNIDADES "
            f"11/12/2026</p>{tabla(fila('111AAA', '50001'))}{cita}</body></html>").replace("Enviado el:", "Sent:" if "PM" in enviado else "Enviado el:", 1)
    r = salidas.de_estatus("estatus.htm", html.encode("cp1252"))
    assert r["recibido"] == esperado and r["asunto"] == "RE: ESTATUS DE UNIDADES 11/12/2026"


def test_correo_de_graph():
    m = {"receivedDateTime": "2026-12-15T00:30:00Z", "subject": "ESTATUS", "body": {"content": tabla(fila("111AAA", "50001"))}}
    assert salidas.de_estatus("x.json", json.dumps(m).encode())["recibido"] == "2026-12-14T18:30:00-06:00"


@pytest.mark.parametrize("nombre,datos,dice", [("correo.msg", b"x", "no es un correo de Outlook"), ("sin_fecha.htm", tabla(fila("111AAA", "1")).encode(), "cuándo llegó"),
                                               ("otro.eml", eml("Mon, 14 Dec 2026 10:00:00 -0600").replace(b"<table>", b"<p>"), "tabla de estatus"),
                                               ("raro.json", b"{}", "Microsoft Graph")])
def test_correos_que_no_sirven(nombre, datos, dice):
    with pytest.raises(ValueError, match=dice):
        entradas.interpretar(nombre, datos)


def test_armado_trae_la_factura_de_cada_camion():
    r = entradas.interpretar("2 TRANSX HUB LUNES 14-12.xlsx", armado((1, "50001", [("P1", "123", "GT 07-12", "2001")]), (2, None, [("P3", "124", "GT 07-12", "2001")])))
    a = r["armado"]
    assert (a["fecha"], a["transportista"], a["destino"], a["camiones"], a["con_factura"]) == ("2026-12-14", "TRANSX", "HUB", 2, 1)
    assert a["filas"][0] == {"camion": 1, "factura": "50001", "tarima_id": "P1", "referencia": "GT 07-12", "proveedor": "MARCA", "codigo": "000123",
                             "ov": "2001", "ofc": "7001", "cajas": 40.0, "peso_bruto": 2000.0}
    assert a["filas"][1]["factura"] is None and r["avisos"] == ["1 de 2 camiones sin factura: cargue la versión facturada del armado"]


# ---------------------------------------------------------------- en la base
def test_de_la_carpeta_al_estado_y_al_motor(local):  # noqa: F811
    b, t = local
    carpeta = t / "entradas_salidas"
    c = Corredor(b, str(carpeta))
    tar = lambda i, cod="000123", **k: {"tarima_id": i, "codigo": cod, "proveedor": "MARCA", "peso_bruto": 2000, "destino": "HUB", "referencia": "GT 07-12",
                                        "disponible": "2026-12-14", **k}
    b.rpc("desp_cargar_tarimas", p_semana=SEM, p_filas=[tar("R1"), tar("R2"), tar("R3"), tar("R4", "000124"),
                                                        tar("P9", "000200", tipo="BOOKING", referencia=None, ov="4009")])
    (carpeta / "2 TRANSX HUB LUNES 14-12.xlsx").write_bytes(armado(
        (1, "50001", [("P1", "123", "GT 07-12", "2001"), ("P2", "123", "GT 07-12", "2001"), ("P9", "200", None, "4009"),
                      ("P9", "200", None, "4009")]),                            # ID repetido en el armado: la tarima cuenta una vez
        (2, None, [("P3", "124", "GT 07-12", "2001")])))
    (carpeta / "a.eml").write_bytes(eml("Mon, 14 Dec 2026 10:00:00 -0600", fila("111AAA", "50001", "CARGANDO"), fila("222BBB", "50002, 50003")))
    (carpeta / "b.eml").write_bytes(eml("Mon, 14 Dec 2026 18:00:00 -0600", fila("111AAA", "50001", ubicacion="DESPACHADO DE MX", hora="17:30"),
                                        fila("222BBB", "50002, 50003")))
    (carpeta / "c.eml").write_bytes(eml("Tue, 15 Dec 2026 09:00:00 -0600", fila("333CCC", "50004", "P CARGAR")))
    (carpeta / "d.msg").write_bytes(b"x")
    c.vuelta()
    c.vuelta()
    assert sorted(os.listdir(carpeta / "con_error")) == ["d.msg", "d.msg.txt"]
    assert len(b.leer("desp_estatus")) == 3 and len(b.leer("desp_armado")) == 5

    f = {x["factura"]: x for x in b.leer("v_desp_factura")}
    assert (f["50001"]["estado"], f["50001"]["como"], f["50001"]["salio_el"], f["50001"]["hora_despacho"], f["50001"]["tarimas"]) == \
        ("DESPACHADO", "correo", "2026-12-14", "17:30", 4)
    assert (f["50002"]["estado"], f["50002"]["como"], f["50002"]["salio_el"]) == ("SALIO", "deducido", "2026-12-14")       # no volvió a aparecer
    assert f["50003"]["estado"] == "SALIO" and f["50003"]["cabezal"] == "C-222BBB"
    assert (f["50004"]["estado"], f["50004"]["salio_el"], f["50004"]["fecha_armado"]) == ("EN PREDIO", None, None)

    s = {x["tarima_id"]: x for x in b.leer("v_desp_tarima_salida", semana=f"eq.{SEM}")}
    assert sorted(s) == ["P9", "R1", "R2"] and s["P9"]["por"] == "tarima" and s["R1"]["por"] == "corte y código"
    d = datos_semana(b, SEM)
    assert sorted(x["tarima_id"] for x in escenarios.entrada_base(SEM, d)["tarimas"]) == ["R3", "R4"]
    assert escenarios.aviso_salidas(d) == "3 tarimas ya salieron en 1 camión/es facturado/s: no se vuelven a planificar"
    assert b.leer("desp_evento", tipo="eq.salida")

    # la versión facturada del armado reemplaza a la anterior; el camión 2 todavía no aparece en el predio
    b.rpc("desp_guardar_armado", p_fecha="2026-12-14", p_transportista="transx", p_destino="hub", p_entrega=False, p_archivo="v2",
          p_filas=entradas.interpretar("2 TRANSX HUB LUNES 14-12.xlsx", armado((1, "50001", [("P1", "123", "GT 07-12", "2001")]),
                                                                          (2, "50005", [("P3", "124", "GT 07-12", "2001")])))["armado"]["filas"])
    assert len(b.leer("desp_armado")) == 2 and {x["factura"]: x["estado"] for x in b.leer("v_desp_factura")}["50005"] == "SIN ESTATUS"
    assert sorted(x["tarima_id"] for x in b.leer("v_desp_tarima_salida", semana=f"eq.{SEM}")) == ["R1"]

    # marcas a mano: entregado, y se quitan
    b.rpc("desp_marcar_factura", p_factura="50001", p_entregado="2026-12-15", p_nota="confirmó el HUB")
    x = b.leer("v_desp_factura", factura="eq.50001")[0]
    assert (x["estado"], x["como"], x["entregado"], x["salio_el"]) == ("ENTREGADO", "manual", "2026-12-15", "2026-12-14")
    b.rpc("desp_marcar_factura", p_factura="50005", p_despachado="2026-12-16")
    assert b.leer("v_desp_factura", factura="eq.50005")[0]["estado"] == "DESPACHADO"
    with pytest.raises(Exception, match="antes del despacho"):
        b.rpc("desp_marcar_factura", p_factura="50005", p_despachado="2026-12-16", p_entregado="2026-12-15")
    b.rpc("desp_marcar_factura", p_factura="50001")
    assert b.leer("v_desp_factura", factura="eq.50001")[0]["estado"] == "DESPACHADO"

    # el mismo correo otra vez no se duplica ni deja otro evento
    n = len(b.leer("desp_evento", tipo="eq.salida"))
    r = entradas.interpretar("c.eml", eml("Tue, 15 Dec 2026 09:00:00 -0600", fila("333CCC", "50004", "P CARGAR")))
    assert b.rpc("desp_guardar_estatus", p_recibido=r["recibido"], p_asunto=r["asunto"], p_filas=r["filas"]) == 1
    assert len(b.leer("desp_estatus")) == 3 and len(b.leer("desp_evento", tipo="eq.salida")) == n


def test_permisos_de_salidas(local):  # noqa: F811
    with pytest.raises(Exception, match="No tiene permiso"):
        Base(URL_BASE, "local-lector").rpc("desp_guardar_estatus", p_recibido="2026-12-14T10:00:00-06:00", p_asunto="x",
                                                          p_filas=[{"factura": "1"}])
    with pytest.raises(Exception, match="No tiene permiso"):
        Base(URL_BASE, "local-lector").rpc("desp_marcar_factura", p_factura="1", p_entregado="2026-12-15")
    assert Base(URL_BASE, "local-lector").leer("v_desp_factura") is not None
    with pytest.raises(Exception, match="permission denied"):
        Base(URL_BASE, "cualquiera").leer("v_desp_factura")
