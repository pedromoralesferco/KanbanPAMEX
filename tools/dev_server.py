"""Servidor local para probar Planificación sin desplegar.

  python tools/dev_server.py            → http://localhost:3001  (public/ + /api/* con el motor local)
  python tools/dev_server.py --simulado → además, abra http://localhost:3001/planificacion.html?simulado=1
                                          para usar una base simulada en el navegador (no toca Supabase).

El modo simulado carga datos_privados/simulado.json si existe (ver tools/fixture_simulado.py) y omite la
validación de sesión de la API. El buzón son los correos de muestra de datos_privados/correos/buzon.json (no se conecta a
Microsoft), con los remitentes de datos_privados/correos/remitentes.json. Solo escucha en 127.0.0.1. No es para producción.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import pandas as pd

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, RAIZ)

from api import correo as C  # noqa: E402
from api import lectura as L  # noqa: E402
from api import planificar as F  # noqa: E402
from motor import servicio  # noqa: E402

SIMULADO = False
CORREOS = os.path.join(RAIZ, "datos_privados", "correos")


class BuzonLocal:
    """Mismo contrato que motor.graph.Buzon, con correos guardados en esta computadora."""

    def __init__(self):
        self.ms = json.load(open(os.path.join(CORREOS, "buzon.json"), encoding="utf-8"))

    def encabezados(self, desde_utc, hasta_utc=None):
        return sorted(({k: m[k] for k in ("id", "asunto", "remitente", "recibido", "adjuntos")} for m in self.ms
                       if m["recibido"] >= desde_utc), key=lambda m: m["recibido"], reverse=True)

    def cuerpo(self, id_):
        return next(m["cuerpo"] for m in self.ms if m["id"] == id_)

    def excels(self, id_):
        m = next(m for m in self.ms if m["id"] == id_)
        return [(n, open(os.path.join(CORREOS, f), "rb").read()) for n, f in m["archivos"].items()]


def simular_buzon():
    if not os.path.exists(os.path.join(CORREOS, "buzon.json")):
        return
    os.environ["CORREO_REMITENTES"] = open(os.path.join(CORREOS, "remitentes.json"), encoding="utf-8").read()
    C.correo.Buzon = BuzonLocal
    C.graph.configurado = lambda: True


def leer_automatico(pesos: dict) -> dict | None:
    """Fila de desp_lectura como la dejaría /api/lectura con los correos de muestra (el «hoy» es el día del último correo)."""
    if C.correo.Buzon is not BuzonLocal:
        return None
    fila = {}

    def rpc(nombre, a):
        if nombre == "pamex_lector_pesos":
            return pesos
        fila.update(id=1, datos=a["p_datos"], error=a["p_error"], intento_en=a["p_inicio"], leido_en=a["p_inicio"] if a["p_datos"] else None)
        return True

    b = BuzonLocal()
    hoy = pd.Timestamp(max(m["recibido"] for m in b.ms)).tz_localize(None) + C.correo.HORA_LOCAL
    L.leer("simulado", rpc, b, hoy)
    return fila


class Manejador(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=os.path.join(RAIZ, "public"), **kw)

    def _json(self, codigo, cuerpo):
        datos = json.dumps(cuerpo, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def do_GET(self):
        ruta, _, query = self.path.partition("?")
        if SIMULADO and ruta == "/dev/sb_simulado.js":
            return self._archivo(os.path.join(RAIZ, "tools", "sb_simulado.js"), "application/javascript")
        if SIMULADO and ruta == "/dev/simulado.json":
            f = os.path.join(RAIZ, "datos_privados", "simulado.json")
            return self._archivo(f, "application/json") if os.path.exists(f) else self._json(200, {})
        if SIMULADO and ruta.endswith(".html") and "simulado=1" in query:
            html = open(os.path.join(RAIZ, "public", ruta.lstrip("/")), encoding="utf-8").read()
            html = html.replace('<script src="config.js"></script>',
                                '<script src="config.js"></script>\n  <script src="/dev/sb_simulado.js"></script>')
            datos = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(datos)))
            self.end_headers()
            return self.wfile.write(datos)
        return super().do_GET()

    def _archivo(self, f, tipo):
        datos = open(f, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type", tipo + "; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def do_POST(self):
        if SIMULADO and self.path == "/dev/lectura":
            return self._json(200, leer_automatico(json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))))
        if self.path == "/api/lectura":      # exige LECTOR_CLAVE también en local
            return L.handler.do_POST(self)
        modulo = {"/api/planificar": F, "/api/correo": C}.get(self.path)
        if modulo is None:
            return self._json(404, {"error": "No existe."})
        if not SIMULADO:                     # mismo comportamiento que en Vercel
            return modulo.handler.do_POST(self)
        payload = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
        if modulo is C:
            codigo, r = C.ejecutar(payload)
            return self._json(codigo, {**r, "simulado": C.correo.Buzon is BuzonLocal} if payload.get("accion") == "estado" else r)
        accion = payload.pop("accion", "planificar")
        try:
            return self._json(200, getattr(servicio, accion)(payload))
        except servicio.ErrorEntrada as e:
            return self._json(400, {"error": str(e)})

    _responder = _json                       # para reusar handler.do_POST


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--puerto", type=int, default=3001)
    ap.add_argument("--simulado", action="store_true")
    a = ap.parse_args()
    SIMULADO = a.simulado
    if SIMULADO:
        simular_buzon()
    print(f"Planificación local: http://localhost:{a.puerto}/planificacion.html" + ("?simulado=1" if SIMULADO else ""))
    ThreadingHTTPServer(("127.0.0.1", a.puerto), Manejador).serve_forever()
