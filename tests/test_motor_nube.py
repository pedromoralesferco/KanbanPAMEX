"""El motor automático de la nube contra la base local (mismo SQL que Supabase). Datos inventados."""
import json
import os
import shutil
import subprocess
import time
import urllib.error
import urllib.request

import pandas as pd
import pytest

from api import motor as M
from motor.web import ErrorBase
from tools.local.corredor import Base

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUERTO, CLAVE = int(os.environ.get("PAMEX_PUERTO_PRUEBAS", 3097)) + 101, "m" * 64      # uno por grupo, como en test_escenarios
URL_BASE = f"http://127.0.0.1:{PUERTO}"
SEM = "2027-S02"
AHORA = pd.Timestamp("2027-01-08 10:00")


def rpc(nombre, args):
    req = urllib.request.Request(f"{URL_BASE}/rest/v1/rpc/{nombre}", data=json.dumps(args, default=str).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Content-Profile": "public", "Accept-Profile": "public"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raise ErrorBase(f"{e.code} {e.read().decode()}") from None


@pytest.fixture(scope="module")
def base(tmp_path_factory):
    if not shutil.which("node") or not os.path.isdir(os.path.join(RAIZ, "tools", "local", "node_modules")):
        pytest.skip("la base local no está instalada (npm ci --prefix tools/local)")
    t = tmp_path_factory.mktemp("nube")
    (t / "clave.sql").write_text(f"update vault.secrets set secret = '{CLAVE}' where name = 'pamex_motor_clave';", encoding="utf-8")
    p = subprocess.Popen(["node", os.path.join(RAIZ, "tools", "local", "base.mjs"), "--datos", str(t / "base"), "--puerto", str(PUERTO), "--inicial", str(t / "clave.sql")],
                         stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)
    b = Base(URL_BASE, "local-admin")
    for _ in range(120):
        try:
            b.leer("desp_config", limit=1)
            break
        except Exception:  # noqa: BLE001 — todavía está abriendo
            time.sleep(0.25)
    b.rpc("desp_guardar_transportista", p_nombre="ALFA", p_destinos=["HUB"], p_tope_dia=9)
    yield b
    p.stdin.close()
    p.wait(timeout=30)


def test_el_motor_de_la_nube(base):
    b, clave = base, CLAVE
    with pytest.raises(ErrorBase):
        rpc("pamex_motor_pendiente", {"p_clave": "x" * 64, "p_tipos": ["carga"]})
    b.rpc("desp_cargar_tarimas", p_semana=SEM, p_filas=[{"tarima_id": f"N{i}", "codigo": str(i), "proveedor": "M", "peso_bruto": 2000, "destino": "HUB",
                                                         "disponible": "2027-01-11"} for i in range(30)])
    planes = lambda: b.leer("desp_plan", semana=f"eq.{SEM}", estado="eq.borrador", order="id.asc")
    assert M.revisar(clave, rpc, AHORA)[1]["planes"].count(SEM) == 1
    p, = planes()
    assert p["escenario"] == "base" and p["kpis"]["tarimas_plan"] == 30
    ev = b.leer("desp_evento", plan_id=f"eq.{p['id']}")
    assert ev and all(e["origen"] == "sistema" for e in ev)                              # en la bitácora sale como «el motor», no como una persona
    assert M.revisar(clave, rpc, AHORA)[1] == {"planes": [], "con_ajustes": [], "errores": []}     # nada nuevo
    b.rpc("desp_guardar_cupos", p_filas=[{"fecha": "2027-01-11", "plataformas": 1, "causa": "prueba"}])
    assert SEM in M.revisar(clave, rpc, AHORA)[1]["planes"] and planes()[0]["cupos"]["total"]["2027-01-11"] == 1
    assert b.leer("desp_motor")[0]["error"] is None
    # la marca del motor no sale de su transacción: sin sesión nadie guarda
    with pytest.raises(ErrorBase):
        rpc("desp_guardar_cupos", {"p_filas": []})


def test_sin_clave_no_responde(monkeypatch):
    monkeypatch.delenv("MOTOR_CLAVE", raising=False)
    assert M._clave() == ""
    monkeypatch.setenv("MOTOR_CLAVE", "corta")
    assert M._clave() == ""
