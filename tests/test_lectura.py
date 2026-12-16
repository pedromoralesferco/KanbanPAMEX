"""Lectura automática: clave, guardado de propuestas y errores. Todos los datos son inventados."""
import json
import threading
import urllib.error
import urllib.request
from http.server import HTTPServer

import pandas as pd
import pytest

from api import lectura as L
from motor import graph, web
from tests.test_correo import CORREOS, REMITENTES, buzon

CLAVE = "k" * 64
HOY = pd.Timestamp("2026-12-15 10:00")


class Base:
    """Anota lo que se guarda, como las funciones de 09_lectura_automatica.sql."""

    def __init__(self, pesos=None):
        self.pesos, self.guardado, self.llamadas = pesos or {}, [], []

    def __call__(self, nombre, args):
        assert args["p_clave"] == CLAVE
        self.llamadas.append(nombre)
        if nombre == "pamex_lector_pesos":
            return self.pesos
        self.guardado.append(args)
        return True


@pytest.fixture()
def listo(monkeypatch):
    monkeypatch.setenv("CORREO_REMITENTES", json.dumps(REMITENTES))
    monkeypatch.setattr(graph, "configurado", lambda: True)


def test_deja_las_propuestas_guardadas(listo):
    base, (b, _) = Base({"001002": "20"}), buzon(CORREOS)
    codigo, r = L.leer(CLAVE, base, b, HOY)
    assert (codigo, r["guardado"], r["repedidos"], r["unidades"]) == (200, True, 1, 1)
    g, = base.guardado
    assert g["p_error"] is None and g["p_datos"]["repedidos"][0]["fuente"] == "repedido HUB 2026-12-14"
    assert g["p_datos"]["repedidos"][0]["pesos_corregidos"]                       # usa los pesos reales de la base
    json.dumps(g)                                                                  # se puede enviar tal cual
    assert "Prueba" not in json.dumps(r) and "AAA" not in json.dumps(r)            # la respuesta no trae datos de pilotos


def test_el_motivo_de_la_falla_queda_guardado(listo):
    base, (b, _) = Base(), buzon(CORREOS, error=403)
    codigo, r = L.leer(CLAVE, base, b, HOY)
    g, = base.guardado
    assert codigo == 502 and g["p_datos"] is None and "permiso" in g["p_error"] and "secreto-x" not in g["p_error"]


def test_sin_credenciales_de_graph_lo_dice(monkeypatch):
    for v in graph.VARIABLES:
        monkeypatch.delenv(v, raising=False)
    base = Base()
    assert L.leer(CLAVE, base, None, HOY)[0] == 502 and "credenciales" in base.guardado[0]["p_error"]


@pytest.fixture()
def api():
    s = HTTPServer(("127.0.0.1", 0), L.handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_port}"
    s.shutdown()


def llamar(url, token=None, metodo="POST"):
    req = urllib.request.Request(url, data=b"{}" if metodo == "POST" else None, method=metodo,
                                 headers={"Authorization": f"Bearer {token}"} if token else {})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def test_solo_con_la_clave(api, monkeypatch):
    veces = []
    monkeypatch.setattr(L, "leer", lambda c: veces.append(c) or (200, {"guardado": True}))
    monkeypatch.delenv("LECTOR_CLAVE", raising=False)
    assert llamar(api, "")[0] == 503 and llamar(api, CLAVE)[0] == 503              # sin clave en Vercel no corre
    monkeypatch.setenv("LECTOR_CLAVE", "corta")
    assert llamar(api, "corta")[0] == 503
    monkeypatch.setenv("LECTOR_CLAVE", CLAVE)
    assert llamar(api)[0] == 401 and llamar(api, "z" * 64)[0] == 401 and llamar(api, CLAVE, "GET")[0] == 405
    assert veces == []
    assert llamar(api, CLAVE)[0] == 200 and veces == [CLAVE]


@pytest.mark.parametrize("codigo,texto", [(403, "clave del lector"), (404, "09_lectura"), (500, "error 500")])
def test_errores_de_la_base_sin_la_clave(api, monkeypatch, codigo, texto):
    def falla(req, timeout):
        assert req.get_header("Content-profile") == "public" and req.get_header("Authorization") is None
        raise urllib.error.HTTPError(req.full_url, codigo, "x", {}, None)
    with monkeypatch.context() as m:
        m.setattr(web.urllib.request, "urlopen", falla)
        with pytest.raises(web.ErrorBase) as e:
            web.rpc_publico("pamex_lector_pesos", {"p_clave": CLAVE})
    assert texto in str(e.value) and CLAVE not in str(e.value)
