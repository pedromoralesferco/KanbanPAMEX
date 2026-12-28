"""Enlace de afuera, con un programa de túnel inventado: nunca se llama al de verdad."""
import json
import os
import sys
import time

import pytest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, RAIZ)
from tools.local.compartir import Compartir  # noqa: E402

FALSO = """
import json, os, sys, time
d = os.path.dirname(os.path.abspath(__file__)); a = sys.argv[1:]
open(os.path.join(d, "llamadas.txt"), "a").write(" ".join(a) + "\\n")
c = json.load(open(os.path.join(d, "conf.json")))
if a[:2] == ["user", "show"]: print("Welcome to dev tunnels!\\n" + json.dumps({"status": "Logged in", "provider": "microsoft", "username": "ana@empresa.test", "tenantId": c["org"]} if c["org"] else {"status": "Not logged in"}))
elif a[:2] == ["access", "list"]: print(json.dumps({"accessControlEntries": c["acceso"]}))
elif a[0] == "host":
    print("Connect via browser: https://abc123.use.devtunnels.ms:3093, https://abc123-3093.use.devtunnels.ms", flush=True)
    print("Inspect network activity: https://abc123-3093-inspect.use.devtunnels.ms", flush=True)
    time.sleep(c["vive"])
"""


EMPRESA = {"type": "Organizations", "provider": "microsoft", "subjects": ["org-1"], "scopes": ["connect"]}


@pytest.fixture
def falso(tmp_path):
    (tmp_path / "falso.py").write_text(FALSO, encoding="utf-8")

    def conf(org="org-1", acceso=(EMPRESA,), vive=60):
        (tmp_path / "conf.json").write_text(json.dumps({"org": org, "acceso": acceso, "vive": vive}), encoding="utf-8")
    conf()
    c = Compartir(str(tmp_path / "compartir.json"), 3093, 3097, "127.0.0.1", [sys.executable, str(tmp_path / "falso.py")])
    yield c, conf, tmp_path
    c.apagar()


def hasta(c, fase, error=False):
    for _ in range(150):
        e = c.estado()["fuera"]
        if e["fase"] == fase and (not error or e["error"]):
            return e
        time.sleep(0.1)
    raise AssertionError(c.estado())


def test_solo_abre_si_se_pide_y_limitado_a_la_empresa(falso):
    c, _, t = falso
    c.pedir_fuera(True)
    assert not c.fuera                                                             # sin compartir no hay túnel
    c.prender()
    assert c.estado()["fuera"]["fase"] == "apagado" and not (t / "llamadas.txt").exists()
    c.pedir_fuera(True)
    e = hasta(c, "listo")
    assert e["enlace"] == f"https://abc123-3093.use.devtunnels.ms/?clave={c.clave}"
    ll = (t / "llamadas.txt").read_text()
    assert f"access create {c.tunel.id} --tenant" in ll and "anonymous" not in ll
    p, clave = c.tunel.proc, c.clave
    c.cerrar()                                                                     # se cierra la ventana: el túnel muere y al reabrir vuelve con el mismo enlace
    assert p.poll() is not None
    otra = Compartir(c.archivo, 3093, 3097, "127.0.0.1", c.tunel.programa)
    hasta(otra, "listo")
    assert otra.clave == clave and otra.tunel.id == c.tunel.id and (t / "llamadas.txt").read_text().count("access create") == 1
    p = otra.tunel.proc
    otra.apagar()
    assert p.poll() is not None and not otra.estado()["fuera"]["activo"]


@pytest.mark.parametrize("conf,dice", [
    ({"org": ""}, "inicie sesión"), ({"org": "9188040d-6c67-4c5b-b112-36a304b66dad"}, "no una personal"), ({"acceso": []}, "no se abrió"),
    ({"acceso": [EMPRESA, {"type": "Anonymous", "scopes": ["connect"]}]}, "no se abrió"), ({"acceso": [{**EMPRESA, "subjects": ["org-2"]}]}, "no se abrió"),
    ({"vive": 0}, "se cerró")])
def test_si_algo_no_cuadra_no_queda_abierto(falso, conf, dice):
    c, cambiar, t = falso
    cambiar(**conf)
    c.prender()
    c.pedir_fuera(True)
    assert dice in hasta(c, "apagado", error=True)["error"] and c.estado()["fuera"]["enlace"] is None
    assert ("host" in (t / "llamadas.txt").read_text()) == ("vive" in conf)
