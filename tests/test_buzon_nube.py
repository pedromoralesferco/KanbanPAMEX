"""La carga del buzón en la nube (api/buzon.py): Graph falso y la base local con el mismo SQL que Supabase. Datos inventados."""
import base64
import json
import re
import urllib.error
import urllib.parse
from datetime import datetime, timedelta, timezone

import pytest

from api import buzon as Z
from motor import graph
from tests.test_correo import repedido_xlsx
from tests.test_facturas import hacer_pdf
from tests.test_motor_nube import CLAVE, URL_BASE, base  # noqa: F401 — la base local con su clave
from tests.test_salidas import armado, fila, tabla
from tools.local.corredor import ErrorBase

BUZON = "importaciones@empresa.test"
QUIEN = {"repedido": ["resurtido@empresa.test"], "estatus": ["predio@externo.test"], "unidades": {}}
AHORA = datetime(2026, 12, 18, 20, tzinfo=timezone.utc)


def pdf(factura, cajas=40):
    return hacer_pdf([f"{factura} X 17/12/2026", f"100001 50.00 {cajas} PISO UNO USD 1.00", "TARIMAS: 1", "PESO BRUTO: 2000.00", "PESO NETO: 1900.00"])


def correo(id_, asunto, de, dia, archivos=(), html=""):
    return {"id": id_, "asunto": asunto, "de": de, "fecha": f"2026-12-{dia}:00:00Z", "archivos": list(archivos), "html": html}


class Graph:
    """Lo que Microsoft Graph contesta a cada pedido. Anota los pedidos y puede fallar en uno."""

    def __init__(self, *correos):
        self.correos, self.pedidos, self.falla = list(correos), [], None

    def __call__(self, req):
        u = urllib.parse.urlsplit(req.full_url)
        ruta = urllib.parse.unquote(u.path)
        self.pedidos.append((req.get_method(), ruta))
        if u.netloc == "login.microsoftonline.com":
            return b'{"access_token": "tok"}'
        if self.falla and self.falla in ruta:
            raise urllib.error.HTTPError(req.full_url, 503, "x", {}, None)
        p = ruta.split("/messages")[1].strip("/").split("/")
        if p == [""]:
            desde = re.search(r"ge (\S+)", urllib.parse.parse_qs(u.query)["$filter"][0])[1]
            return json.dumps({"value": [{"id": c["id"], "subject": c["asunto"], "from": {"emailAddress": {"address": c["de"]}}, "receivedDateTime": c["fecha"],
                                          "hasAttachments": bool(c["archivos"])} for c in self.correos if c["fecha"] >= desde]}).encode()
        c = next(c for c in self.correos if c["id"] == p[0])
        if len(p) == 1:
            return json.dumps({"receivedDateTime": c["fecha"], "subject": c["asunto"], "body": {"contentType": "html", "content": c["html"]}}).encode()
        if len(p) == 2:
            return json.dumps({"value": [{"@odata.type": "#microsoft.graph.fileAttachment", "id": str(i), "name": n, "size": len(b)}
                                         for i, (n, b) in enumerate(c["archivos"])]}).encode()
        return json.dumps({"contentBytes": base64.b64encode(c["archivos"][int(p[2])][1]).decode()}).encode()


def leer(g, ahora=AHORA, **k):
    return Z.revisar(Z.BaseNube(CLAVE, URL_BASE, "local"), graph.Buzon("i", "a", "s", BUZON, http=g), QUIEN, ahora, **k)


HILO = "2 TRANSX HUB JUEVES 17-12"


def test_buzon_de_punta_a_punta(base):  # noqa: F811
    b = base
    g = Graph(correo("ajeno", "Asunto personal", "alguien@empresa.test", "15T14", [("privado.xlsx", b"x")]),
              # la factura llega antes que su armado: se liga cuando el armado entra
              correo("f1", "RE: " + HILO, "agente@externo.test", "16T15", [("50001 HUB.pdf", pdf(50001)), ("CP 10-26.pdf", b"%PDF")], "<p>Adjunto</p>"),
              correo("a1", HILO, BUZON, "16T12", [(HILO + ".xlsx", armado((1, None, [("T1", "100001", "GT 14-12", "123")])))]),
              correo("r1", "Re-Pedido GB-GT S51-2026 / HUB Escuintla GT - 14/12/2026", "resurtido@empresa.test", "14T20",
                     [("Re-Pedido GB-GT S51 -2026 - HUB Escuintla-20261214.xlsx", repedido_xlsx())]),
              correo("e1", "ESTATUS DE UNIDADES 17/12/2026", "predio@externo.test", "17T15", html=tabla(fila("111AAA", "50001"))))
    codigo, r = leer(g)
    assert codigo == 200 and r == {"cargados": 4, "con_error": 0, "faltan": False}, b.leer("desp_buzon")
    assert any(t["fuente"].startswith("repedido HUB") for t in b.leer("desp_tarima", semana="eq.2026-S51", order="tarima_id.asc"))
    f, = b.leer("desp_factura_gb", factura="eq.50001")
    assert (f["camion"], f["cuadra"], f["cp"]) == (1, "exacto", "10-26")
    assert b.leer("desp_vobo", transportista="eq.TRANSX") and b.leer("desp_estatus")
    assert {m for m, r_ in g.pedidos if "login" not in r_ and "/oauth2/" not in r_} == {"GET"}               # solo lee
    assert not [r_ for _, r_ in g.pedidos if "/messages/ajeno" in r_]                                       # lo ajeno no se abre
    ev = b.leer("desp_evento", order="id.desc", limit=5)
    assert ev and all(e["origen"] == "sistema" for e in ev)

    # otra vuelta sin nada nuevo: no baja ni carga nada
    n, ultimo = len(g.pedidos), ev[0]["id"]
    assert leer(g, AHORA + timedelta(minutes=5)) == (200, {"cargados": 0, "con_error": 0, "faltan": False})
    assert not [r_ for _, r_ in g.pedidos[n:] if "/attachments" in r_]                                      # ni pregunta por los adjuntos
    assert b.leer("desp_evento", order="id.desc", limit=1)[0]["id"] == ultimo

    # la anulación que avisa Importaciones
    g.correos.append(correo("f2", "RE: " + HILO, BUZON, "18T10", [("50002 HUB.pdf", pdf(50002))], "<p>Anular factura 50001</p><p>Correcta 50002</p>"))
    assert leer(g)[1]["cargados"] == 1
    fs = {x["factura"]: x for x in b.leer("desp_factura_gb", transportista="eq.TRANSX")}
    assert fs["50001"]["anulada_por"] == "50002" and (fs["50002"]["camion"], fs["50002"]["anulada_por"]) == (1, None)


def test_si_se_corta_lo_repite(base):  # noqa: F811
    asunto = "1 TRANSY HUB VIERNES 18-12"
    g = Graph(correo("y1", asunto, BUZON, "17T12", [(asunto + ".xlsx", armado((1, None, [("Y1", "100001", "GT 14-12", "123")])))]))
    g.falla = "/attachments/0"
    codigo, r = leer(g)
    assert codigo == 502 and "Microsoft" in r["error"] or "error 503" in r["error"]
    f, = base.leer("desp_buzon", select="id,error,leido_en")
    assert f["error"] == r["error"]
    g.falla = None
    assert leer(g, segundos=-1) == (200, {"cargados": 0, "con_error": 0, "faltan": True})      # sin tiempo: no lo da por leído
    assert leer(g)[1]["cargados"] == 1
    assert base.leer("desp_armado", transportista="eq.TRANSY") and base.leer("desp_buzon", select="error")[0]["error"] is None


def test_ponerse_al_dia_por_partes(base):  # noqa: F811
    """Si la primera lectura no alcanza a ver las tres semanas, la siguiente no se queda con los últimos días."""
    asunto = "1 TRANSV HUB JUEVES 03-12"
    g = Graph(correo("v1", asunto, BUZON, "02T12", [(asunto + ".xlsx", armado((1, None, [("V1", "100001", "GT 30-11", "123")])))]))
    n = Z.BaseNube(CLAVE, URL_BASE, "local")
    n.pedir("tomar")
    n.pedir("soltar", p_memoria={"faltan": True}, p_archivos=[], p_error=None)                               # nunca terminó la primera
    assert leer(g, segundos=-1)[1]["faltan"] is True
    assert leer(g)[1] == {"cargados": 1, "con_error": 0, "faltan": False}                                     # 16 días atrás, y sí lo ve
    g.pedidos.clear()
    assert leer(g)[1]["cargados"] == 0 and not [r for _, r in g.pedidos if "/attachments" in r]


def test_un_archivo_malo_no_frena_a_los_demas(base):  # noqa: F811
    a, c = "1 TRANSZ HUB VIERNES 18-12", "1 TRANSW HUB VIERNES 18-12"
    g = Graph(correo("z1", a, BUZON, "17T13", [(a + ".xlsx", b"esto no es un excel")]),
              correo("w1", c, BUZON, "17T14", [(c + ".xlsx", armado((1, None, [("W1", "100001", "GT 14-12", "123")])))]))
    assert leer(g)[1] == {"cargados": 1, "con_error": 1, "faltan": False}
    malo = next(x for x in base.leer("desp_buzon", select="archivos")[0]["archivos"] if not x["ok"])
    assert malo["nombre"].startswith("1 TRANSZ") and malo["detalle"]


def test_una_a_la_vez_y_lista_cerrada(base):  # noqa: F811
    n = Z.BaseNube(CLAVE, URL_BASE, "local")
    assert n.pedir("tomar")
    assert leer(Graph()) == (200, {"ocupado": True})
    n.pedir("soltar", p_memoria=None, p_archivos=[], p_error=None)
    with pytest.raises(ErrorBase, match="no puede hacer eso"):
        n.rpc("desp_confirmar", p_plan_id=1)
    with pytest.raises(ErrorBase, match="solo entran repedidos"):
        n.rpc("desp_cargar_tarimas", p_semana="2026-S51", p_filas=[], p_fuente="manual")
    otra = Z.BaseNube("x" * 64, URL_BASE, "local")
    for f in (lambda: otra.pedir("tomar"), lambda: otra.leer("desp_peso"), lambda: otra.rpc("desp_guardar_pesos", p_filas=[], p_fuente="x")):
        with pytest.raises(ErrorBase):
            f()

