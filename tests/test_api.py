"""La función de Vercel: autenticación, validación y una corrida de punta a punta (con el rol simulado)."""
import json
import threading
import urllib.error
import urllib.request
from http.server import HTTPServer

import pytest

from api import planificar as F
from tests.test_motor import DIAS, tarima


@pytest.fixture()
def servidor(monkeypatch):
    monkeypatch.setattr(F, "rol_del_usuario", lambda tok: "aprobador" if tok == "bueno" else None)
    s = HTTPServer(("127.0.0.1", 0), F.handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{s.server_port}"
    s.shutdown()


def post(url, cuerpo, token="bueno"):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=json.dumps(cuerpo).encode(), headers=h, method="POST")
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def test_sin_sesion(servidor):
    assert post(servidor, {}, token=None)[0] == 401
    assert post(servidor, {}, token="malo")[0] == 403


def test_error_de_datos_es_400(servidor):
    codigo, r = post(servidor, {"dias": DIAS, "cupo_total": {DIAS[0]: 99}, "tarimas": [tarima(1)]})
    assert codigo == 400 and "cupo" in r["error"]


def test_planifica(servidor):
    codigo, r = post(servidor, {"accion": "planificar", "dias": DIAS, "cupos": {"HUB": {d: 2 for d in DIAS}},
                                "tarimas": [tarima(i) for i in range(20)]})
    assert codigo == 200
    assert r["kpis"]["tarimas_plan"] == 20 and r["kpis"]["camiones"] >= 2
