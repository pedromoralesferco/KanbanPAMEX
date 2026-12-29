"""Entradas: buzón por Graph, repedido → tarimas, unidades del transportista y disponibilidad. Todos los datos son inventados."""
import base64
import io
import json
import threading
import urllib.error
import urllib.parse
from http.server import HTTPServer

import openpyxl
import pandas as pd
import pytest

from api import correo as A
from motor import correo as C
from motor import flota, graph, unidades
from motor.servicio import ErrorEntrada, _disponibilidad
from tests.test_api import post

REMITENTES = {"repedido": ["resurtido@empresa.test"], "estatus": ["predio@externo.test"],
              "unidades": {"ALFA": ["ops@alfa.test"], "BETA": ["ops@beta.test"]}}
LUNES = pd.Timestamp("2026-12-14 14:00")


def excel(filas) -> bytes:
    wb = openpyxl.Workbook()
    for f in filas:
        wb.active.append(f)
    b = io.BytesIO()
    wb.save(b)
    return b.getvalue()


def repedido_xlsx() -> bytes:
    return excel([["Codigo Articulo", "Descripción Producto", "Familia", "Marca", "ADU", "Meses Inventario", "Inventario Disponible",
                   "Criticidad", "Comentario", "Pallets", "Cajas", "Metros", "Peso"],
                  ["001001", "PISO UNO", "PISO", "MARCA A", 5, 0.2, 10, 1, "URGENTE", 3, 120, 180, 3600],
                  ["001002", "PISO DOS", "PISO", "KLIPEN", 2, 3, 90, 2, None, 2, 80, 120, 500],
                  ["001003", "SIN PALLETS", "PISO", "MARCA A", 2, 3, 90, 2, None, None, None, None, None]])


# ---------------------------------------------------------------- Graph
class GraphFalso:
    """Responde como Microsoft Graph y anota todo lo que se le pide."""

    def __init__(self, correos, error=None):
        self.correos, self.error, self.pedidos = correos, error, []

    def __call__(self, req):
        u = urllib.parse.urlsplit(req.full_url)
        self.pedidos.append((req.get_method(), u.netloc, urllib.parse.unquote(u.path)))
        if u.netloc == "login.microsoftonline.com":
            return b'{"access_token": "tok"}'
        if self.error:
            raise urllib.error.HTTPError(req.full_url, self.error, "x", {}, None)
        assert req.get_header("Authorization") == "Bearer tok"
        partes = urllib.parse.unquote(u.path).split("/messages")[1].strip("/").split("/")
        if partes == [""]:
            q = urllib.parse.parse_qs(u.query)
            assert "body" not in q["$select"][0].lower()            # el listado no trae contenido
            mitad = 1 if "skip" in u.query else 0
            r = {"value": [{"id": c["id"], "subject": c["asunto"], "from": {"emailAddress": {"address": c["de"]}},
                            "receivedDateTime": c["fecha"], "hasAttachments": bool(c.get("xlsx"))} for c in self.correos[mitad::2]]}
            if not mitad:
                r["@odata.nextLink"] = req.full_url + "&skip=1"
            return json.dumps(r).encode()
        c = next(c for c in self.correos if c["id"] == partes[0])
        if len(partes) == 1:
            return json.dumps({"uniqueBody": {"content": c.get("html", "")}}).encode()
        if len(partes) == 2:
            return json.dumps({"value": [{"id": str(i), "name": n, "size": len(b)} for i, (n, b) in enumerate(c.get("xlsx", []))]}).encode()
        return json.dumps({"contentBytes": base64.b64encode(c["xlsx"][int(partes[2])][1]).decode()}).encode()


def buzon(correos, **k):
    g = GraphFalso(correos, **k)
    return graph.Buzon("inquilino", "app", "secreto-x", "importaciones@empresa.test", http=g), g


UNIDAD = "<p>Juan Prueba Uno</p><p>Lic. 1111 22222 3333</p><p>C-111AAA</p><p>TC-11AAA</p><p>40 pies</p><p>CAAT 9XX9</p>"
CORREOS = [   # del más reciente al más viejo, como los entrega Graph
    {"id": "baja", "asunto": "RE: 2 ALFA HUB MIERCOLES 16-12", "de": "ops@alfa.test", "fecha": "2026-12-15T14:00:00Z",
     "html": "<p>Favor hacer caso omiso de estos datos, esta unidad no carga mañana.</p>" + UNIDAD},
    {"id": "repedido", "asunto": "Re-Pedido GB-GT S51-2026 / HUB Escuintla GT - 14/12/2026", "de": "resurtido@empresa.test", "fecha": "2026-12-14T20:00:00Z",
     "xlsx": [("Re-Pedido GB-GT S51 -2026 - HUB Escuintla-20261214.xlsx", repedido_xlsx()), ("Listado Insuficientes.xlsx", excel([["x"]]))]},
    {"id": "alta", "asunto": "Re: 2 ALFA HUB MIERCOLES 16-12", "de": "ops@alfa.test", "fecha": "2026-12-14T19:00:00Z",
     "html": UNIDAD + "<p>&nbsp;</p><p>Pedro Prueba Dos</p><p>Lic. 4444 55555 6666</p><p>C-222BBB</p><p>TC-22BBB</p>"},
    {"id": "factura", "asunto": "FACTURA 123 HUB MARTES", "de": "ops@alfa.test", "fecha": "2026-12-14T18:00:00Z"},
    {"id": "ajeno", "asunto": "Re-Pedido GB-GT S51 HUB", "de": "otro@fuera.test", "fecha": "2026-12-14T17:00:00Z"},
    {"id": "personal", "asunto": "Asunto personal", "de": "alguien@empresa.test", "fecha": "2026-12-14T16:00:00Z"},
]


@pytest.fixture()
def quien(monkeypatch):
    monkeypatch.setenv("CORREO_REMITENTES", json.dumps(REMITENTES))


def test_buscar_de_punta_a_punta(quien):
    b, g = buzon(CORREOS)
    r = C.buscar("2026-12-14", {"001002": 20}, b, hoy=pd.Timestamp("2026-12-15 10:00"))
    assert r["avisos"] == [] and (r["revisados"], r["abiertos"]) == (6, 3)
    rep, = r["repedidos"]
    assert rep["fuente"] == "repedido HUB 2026-12-14" and rep["disponible"] == "2026-12-15" and len(rep["tarimas"]) == 5
    un, = r["unidades"]                                                 # las dos respuestas se juntan y manda la última
    assert (un["transportista"], un["fecha"], un["camiones"]) == ("ALFA", "2026-12-16", 2)
    assert {u["cabezal"]: u["baja"] for u in un["unidades"]} == {"C-111AAA": True, "C-222BBB": False}


def test_solo_lee_y_no_abre_lo_que_no_interesa(quien):
    b, g = buzon(CORREOS)
    C.buscar("2026-12-14", {}, b, hoy=pd.Timestamp("2026-12-15 10:00"))
    graph_ = [(m, p) for m, h, p in g.pedidos if h == "graph.microsoft.com"]
    assert {m for m, _ in graph_} == {"GET"}
    assert all(p.startswith("/v1.0/users/importaciones@empresa.test/messages") for _, p in graph_)
    assert not any(x in p for _, p in graph_ for x in ("factura", "ajeno", "personal"))


@pytest.mark.parametrize("codigo,texto", [(401, "credenciales"), (403, "permiso"), (429, "esperar"), (500, "error 500")])
def test_errores_de_graph_se_explican_sin_secretos(codigo, texto):
    b, _ = buzon(CORREOS, error=codigo)
    with pytest.raises(graph.ErrorGraph) as e:
        b.encabezados("2026-12-14T06:00:00Z")
    assert texto in str(e.value) and "secreto-x" not in str(e.value)


def test_el_token_no_sale_de_graph():
    b, g = buzon([])
    with pytest.raises(graph.ErrorGraph):
        b._get("https://graph.microsoft.com.malo.test/v1.0/x", "leer")
    assert g.pedidos == []


def test_un_correo_danado_no_frena_a_los_demas(quien):
    malo = {**CORREOS[1], "id": "malo", "xlsx": [("Re-Pedido S51 - Totonicapan-20261214.xlsx", b"no es excel")]}
    b, _ = buzon([malo] + CORREOS)
    r = C.buscar("2026-12-14", {}, b, hoy=pd.Timestamp("2026-12-15 10:00"))
    assert len(r["repedidos"]) == 1 and len(r["avisos"]) == 1


def test_rango_de_busqueda(quien):
    for desde in ("2026-11-01", "2026-12-20", "hola", None):
        with pytest.raises(ValueError):
            C.buscar(desde, {}, buzon([])[0], hoy=pd.Timestamp("2026-12-15 10:00"))


# ---------------------------------------------------------------- asunto y fechas
@pytest.mark.parametrize("asunto,esperado", [
    ("Re: 8 ALFA HUB MIERCOLES 16-12", {"camiones": 8, "destino": "HUB", "fecha": "2026-12-16"}),
    ("Datos de 4 unidades para Hub escuintla, cargan día martes", {"camiones": 4, "destino": "HUB", "fecha": "2026-12-15"}),
    ("2 BETA TOTO SABADO 02-01", {"camiones": 2, "destino": "TOTO", "fecha": "2027-01-02"}),
    ("3 BETA NEJAPA LUNES 14-12", {"camiones": 3, "destino": None, "fecha": "2026-12-14"})])
def test_carga_del_asunto(asunto, esperado):
    assert C.carga_de(asunto, LUNES) == esperado


@pytest.mark.parametrize("llego,esperado", [("2026-12-14 14:00", "2026-12-15"), ("2026-12-14 17:00", "2026-12-16"),
                                            ("2026-12-18 17:00", "2026-12-21"), ("2026-12-19 10:00", "2026-12-21")])
def test_primer_dia_del_repedido(llego, esperado):
    assert C.disponible_desde(pd.Timestamp(llego)) == esperado


# ---------------------------------------------------------------- repedido → tarimas
def test_repedido_a_tarimas_con_peso_real():
    r = C.de_repedido("Re-Pedido GB-GT S51 -2026 - HUB Escuintla-20261214.xlsx", repedido_xlsx(), {"001002": 20})
    t = r["tarimas"]
    assert len(t) == 5 and len({x["tarima_id"] for x in t}) == 5 and r["urgentes"] == 3
    assert [x["peso_bruto"] for x in t if x["codigo"] == "001002"] == [800, 800]      # 40 cajas × 20 kg, no los 250 del archivo
    assert r["pesos_corregidos"] == [{"codigo": "001002", "kg_repedido": 250.0, "kg_real": 800.0}]
    assert r["sin_peso_real"] == ["001001"] and r["tarimas_sin_peso_real"] == 3
    assert next(x for x in t if x["codigo"] == "001002")["proveedor"] == "FIRENZE"
    assert len(r["avisos"]) == 1 and "001003" in r["avisos"][0]


def test_repedido_de_otro_pais_no_se_carga():
    with pytest.raises(ValueError, match="HUB o Totonicap"):
        C.de_repedido("Re-Pedido GB-GT S51 - Nejapa-20261214.xlsx", repedido_xlsx(), {})


# ---------------------------------------------------------------- unidades
def test_unidades_con_etiquetas_y_telefono_fuera():
    u, = unidades.leer_texto("Buenas tardes\n\nUnidad 1\nJuan Prueba Uno\nLicencia 1111 22222 3333\nCabezal C.111AAA\nPlataforma TC.011AAA\n"
                             "Pies 45\nCAAT 9XX9\nCel 5555 0000\n\nSaludos")
    assert (u["cabezal"], u["plataforma"], u["pies"], u["caat"], u["avisos"]) == ("C-111AAA", "TC-11AAA", "45", "9XX9", [])
    assert "5555" not in json.dumps(u)


def test_unidades_de_excel_y_avisos():
    u, = unidades.leer_excel(excel([["DATOS DEL PILOTO"], ["Operador:", "Juan Prueba Uno"], ["Licencia:", "1111 2222"], ["Placas Cabezal:", "111AAA"]]))
    assert u["piloto"] == "Juan Prueba Uno" and u["cabezal"] == "C-111AAA"
    assert "falta plataforma (TC)" in u["avisos"] and "la licencia no tiene 13 dígitos" in u["avisos"]


def test_baja_y_reemplazo():
    us = unidades.leer_texto("Esta unidad no carga mañana:\nJuan Prueba Uno\nC-111AAA\nTC-11AAA\n\nEn su lugar va:\nPedro Prueba Dos\nC-222BBB\nTC-22BBB")
    assert [(u["cabezal"], u["baja"]) for u in us] == [("C-111AAA", True), ("C-222BBB", False)]


def test_el_hilo_citado_no_se_lee():
    us = unidades.leer_texto("Juan Prueba Uno\nC-111AAA\nTC-11AAA\n\nDe: Alguien <a@b.test>\nPedro Prueba Dos\nC-222BBB\nTC-22BBB")
    assert [u["cabezal"] for u in us] == ["C-111AAA"]


def test_estatus_con_celdas_vacias():
    html = ("<table><tr><td>CABEZAL</td><td>TC</td><td>HORA DE INGRESO</td><td>HORA DE SALIDA</td><td>STATUS DE OPERACIÓN</td></tr>"
            "<tr><td>111AAA</td><td>TC011AAA</td><td></td><td>10:00</td><td>CARGADO</td></tr></table>")
    f, = C.leer_estatus(html)
    assert (f["cabezal"], f["plataforma"], f["ingreso"], f["salida"], f["estatus"]) == ("C-111AAA", "TC-11AAA", None, "10:00", "CARGADO")


# ---------------------------------------------------------------- disponibilidad
class SinFlete:
    def fletes(self, fecha, destino):
        return {"ALFA": 100, "BETA": 200}


def test_la_disponibilidad_manda_sobre_el_tope():
    cm = pd.DataFrame([{"fecha_plan": f, "destino": "HUB", "camion_plan": i, "directa": 0} for f in ("2026-12-15", "2026-12-16", "2026-12-17") for i in (1, 2, 3)])
    trs = [{"nombre": "ALFA", "destinos": ["HUB"], "tope_dia": 2}, {"nombre": "BETA", "destinos": ["HUB"], "tope_dia": 5}]
    d = _disponibilidad({"disponibilidad": [{"fecha": "2026-12-16", "transportista": "ALFA", "unidades": 0}, {"fecha": "2026-12-17", "transportista": "ALFA", "unidades": 3}]})
    r, log = flota.asignar(cm, trs, SinFlete(), disponibilidad=d)
    assert r.groupby("fecha_plan").transportista.apply(list).tolist() == [["ALFA", "ALFA", "BETA"], ["BETA"] * 3, ["ALFA"] * 3] and log == []


def test_disponibilidad_invalida():
    for n in (-1, 61, "x", None):
        with pytest.raises(ErrorEntrada):
            _disponibilidad({"disponibilidad": [{"fecha": "2026-12-16", "transportista": "ALFA", "unidades": n}]})


# ---------------------------------------------------------------- API
@pytest.fixture()
def api(monkeypatch):
    for v in graph.VARIABLES:
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setattr(A, "rol_del_usuario", lambda t: {"bueno": "aprobador", "lector": "lector"}.get(t))
    s = HTTPServer(("127.0.0.1", 0), A.handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_port}"
    s.shutdown()


def test_api_permisos(api):
    assert post(api, {"accion": "estado"}, token=None)[0] == 401
    assert post(api, {"accion": "estado"}, token="malo")[0] == 403
    assert post(api, {"accion": "estado"}, token="lector")[0] == 403          # los correos traen datos personales
    assert post(api, {"accion": "estado"}) == (200, {"configurado": False})


def test_api_sin_conexion_y_datos_malos(api):
    codigo, r = post(api, {"accion": "buscar", "desde": "2026-12-14"})
    assert codigo == 400 and "no está conectado" in r["error"]
    b64 = base64.b64encode(b"no es excel").decode()
    for p in ([], {"accion": "otra"}, {"accion": "unidades", "texto": " "}, {"accion": "repedido"}, {"accion": "repedido", "archivo": {"nombre": "a.csv", "base64": b64}},
              {"accion": "repedido", "archivo": {"nombre": "Re-Pedido HUB-20261214.xlsx", "base64": b64}}, {"accion": "unidades", "archivo": {"nombre": "a.xlsx", "base64": "%%%"}}):
        assert post(api, p)[0] == 400, p


def test_api_archivo(api):
    a = {"nombre": "Re-Pedido HUB Escuintla-20261214.xlsx", "base64": base64.b64encode(repedido_xlsx()).decode()}
    codigo, r = post(api, {"accion": "repedido", "archivo": a, "pesos": {"001001": 30}})
    assert codigo == 200 and len(r["tarimas"]) == 5 and r["sin_peso_real"] == ["001002"]
