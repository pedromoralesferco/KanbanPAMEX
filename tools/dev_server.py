"""Servidor local para probar Planificación sin desplegar.

  python tools/dev_server.py --local    → Planificación completa en esta computadora: base propia con las mismas tablas que
                                          Supabase, carpeta de entradas y el motor automático (ver docs/local.md)
  python tools/dev_server.py            → http://localhost:3001  (public/ + /api/* con el motor local, contra Supabase)
  python tools/dev_server.py --simulado → además, abra http://localhost:3001/planificacion.html?simulado=1
                                          para usar una base simulada en el navegador (no toca Supabase).

El modo simulado carga datos_privados/simulado.json si existe (ver tools/fixture_simulado.py) y omite la
validación de sesión de la API. El buzón son los correos de muestra de datos_privados/correos/buzon.json (no se conecta a
Microsoft), con los remitentes de datos_privados/correos/remitentes.json. Solo escucha en 127.0.0.1, salvo el enlace de solo lectura si
se prende (tools/local/compartir.py). No es para producción.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import pandas as pd

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, RAIZ)

from api import correo as C  # noqa: E402
from api import lectura as L  # noqa: E402
from api import planificar as F  # noqa: E402
from api import vobo as V  # noqa: E402
from motor import servicio, web  # noqa: E402
from tools.local.compartir import Compartir  # noqa: E402
from tools.local import outlook, vobo  # noqa: E402
from tools.local.corredor import Base, Corredor  # noqa: E402

SIMULADO = False
CORREDOR = None                              # modo --local
COMPARTIR = None                             # modo --local: enlace de solo lectura para otras personas (apagado por defecto)
PUERTO_BASE = 3002
CASA = os.environ.get("PAMEX_LOCAL") or os.path.join(os.path.expanduser("~"), "pamex_local")   # fuera de OneDrive: sincronizar una base abierta la daña
CORREOS = os.path.join(RAIZ, "datos_privados", "correos")
LECTOR = None                                # modo --local con datos_privados/correos/outlook.json: lee el buzón y abre los borradores de VOBO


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


def arrancar_base(datos: str, respaldos: str, restaurar: str | None = None) -> subprocess.Popen:
    """Prende la base local (Node) y espera a que esté lista. Se apaga sola cuando se cierra este programa."""
    aqui, priv = os.path.join(RAIZ, "tools", "local"), os.path.join(RAIZ, "datos_privados")
    node = shutil.which("node")
    if not node:
        raise SystemExit("Falta Node.js (https://nodejs.org).")
    if not os.path.isdir(os.path.join(aqui, "node_modules", "@electric-sql", "pglite")):
        raise SystemExit("Falta instalar la base local: npm ci --prefix tools/local")
    cmd = [node, os.path.join(aqui, "base.mjs"), "--datos", datos, "--puerto", str(PUERTO_BASE), "--respaldos", respaldos]
    for f in ("desp_catalogo_inicial.sql", "desp_peso_inicial.sql"):
        cmd += ["--inicial", os.path.join(priv, f)]
    if restaurar:
        cmd += ["--restaurar", restaurar]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8",
                         creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0))      # Ctrl+C llega aquí; la base cierra después, en orden
    for linea in p.stdout:
        if linea.strip() == "LISTA":
            return p
        print(linea.rstrip())
    raise SystemExit("La base local no arrancó.")


def config_local() -> str:
    """public/config.js apuntando a la base local y con la sesión ya iniciada."""
    sesion = {"access_token": "local-admin", "refresh_token": "local", "token_type": "bearer", "expires_in": 10 ** 9, "expires_at": 4 * 10 ** 9,
              "user": {"id": "00000000-0000-0000-0000-000000000001", "email": "local@pamex", "aud": "authenticated", "app_metadata": {}, "user_metadata": {}}}
    t = open(os.path.join(RAIZ, "public", "config.js"), encoding="utf-8").read().replace(web.URL_PUBLICA, "' + location.origin + '").replace(web.LLAVE_PUBLICA, "local")
    return ("window.PAMEX_LOCAL = true;\n(function () { const k = 'sb-' + location.hostname.split('.')[0] + '-auth-token'; const s = " + json.dumps(sesion) +
            ";\n  const rol = new URLSearchParams(location.search).get('rol'); if (rol) sessionStorage.setItem('rol-local', rol);\n"
            "  const r = sessionStorage.getItem('rol-local'); if (r) s.access_token = 'local-' + r;\n  localStorage.setItem(k, JSON.stringify(s)); })();\n" + t +
            "\ndocument.addEventListener('DOMContentLoaded', function () { if (!document.querySelector('.barra-derecha')) return; const s = document.createElement('script'); s.src = '/dev/compartir.js'; document.body.appendChild(s); });\n")


class Servidor(ThreadingHTTPServer):
    request_queue_size = 128                 # la página pide muchas tablas a la vez; con la cola normal (5) Windows rechaza algunas


class Manejador(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=os.path.join(RAIZ, "public"), **kw)

    def _ajeno(self) -> bool:
        """Solo se atiende a esta computadora por su nombre: otra página no puede hacerse pasar por ella."""
        return (self.headers.get("Host") or "").split(":")[0] not in ("localhost", "127.0.0.1")

    def _a_la_base(self):
        largo = int(self.headers.get("Content-Length") or 0)
        cab = {k: self.headers[k] for k in ("Authorization", "Accept-Profile", "Content-Profile", "Content-Type") if self.headers.get(k)}
        req = urllib.request.Request(f"http://127.0.0.1:{PUERTO_BASE}{self.path}", data=self.rfile.read(largo) if self.command == "POST" else None, headers=cab, method=self.command)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                codigo, datos = r.status, r.read()
        except urllib.error.HTTPError as e:
            codigo, datos = e.code, e.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            codigo, datos = 503, json.dumps({"code": "LOCAL", "message": "La base local no responde. Cierre y vuelva a abrir Planificación local."}).encode()
        self.send_response(codigo)
        if codigo != 204:
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def end_headers(self):
        # Sin esto el navegador mezcla la página nueva con archivos viejos que tenía guardados.
        if not any(h.lower().startswith(b"cache-control") for h in getattr(self, "_headers_buffer", [])):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, formato, *a):
        if not CORREDOR:
            super().log_message(formato, *a)

    def _json(self, codigo, cuerpo):
        datos = json.dumps(cuerpo, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(codigo)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def do_GET(self):
        ruta, _, query = self.path.partition("?")
        if self._ajeno():
            return self._json(403, {"error": "Use http://localhost."})
        if CORREDOR:
            if ruta.startswith("/rest/v1/"):
                return self._a_la_base()
            if ruta == "/config.js":
                return self._texto(config_local(), "application/javascript")
            if ruta == "/dev/local":
                return self._json(200, CORREDOR.estado)
            if ruta == "/dev/compartir":
                if "cuenta=1" in query:
                    COMPARTIR.tunel.ver_cuenta()
                return self._json(200, COMPARTIR.estado())
            if ruta == "/dev/compartir.js":
                return self._archivo(os.path.join(RAIZ, "tools", "local", "compartir.js"), "application/javascript")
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
        self._texto(open(f, "rb").read(), tipo)

    def _texto(self, datos, tipo):
        datos = datos.encode("utf-8") if isinstance(datos, str) else datos
        self.send_response(200)
        self.send_header("Content-Type", tipo + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(datos)))
        self.end_headers()
        self.wfile.write(datos)

    def do_POST(self):
        if self._ajeno():
            return self._json(403, {"error": "Use http://localhost."})
        if CORREDOR and self.path.startswith("/rest/v1/"):
            return self._a_la_base()
        if CORREDOR and self.path == "/dev/compartir":
            if self.headers.get("X-Pamex") != "1":                    # otra página abierta en el navegador no puede mandarlo
                return self._json(403, {"error": "No permitido."})
            pide = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
            if pide.get("sesion") is True:
                COMPARTIR.tunel.iniciar_sesion()
            elif "fuera" in pide:
                COMPARTIR.pedir_fuera(pide["fuera"] is True)
            elif pide.get("activo") is True:
                COMPARTIR.prender(fuera=COMPARTIR.fuera)                # con enlace nuevo
            else:
                COMPARTIR.apagar()
            return self._json(200, COMPARTIR.estado())
        if CORREDOR and self.path == "/dev/buzon":                    # «Buscar ahora» en Entradas
            if self.headers.get("X-Pamex") != "1":
                return self._json(403, {"error": "No permitido."})
            if not LECTOR:
                return self._json(400, {"error": "Outlook no está configurado en esta computadora."})
            LECTOR.pedir()
            return self._json(200, {})
        if CORREDOR and self.path == "/dev/vobo":
            if self.headers.get("X-Pamex") != "1":
                return self._json(403, {"error": "No permitido."})
            if not LECTOR:
                return self._json(400, {"error": "Outlook no está configurado en esta computadora."})
            pide = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
            token = (self.headers.get("Authorization") or "").removeprefix("Bearer ").strip() or "local-lector"
            try:
                r = vobo.pedir(Base(web.SUPABASE_URL, token), pide["plan_id"], pide["fecha"], pide["destino"], pide["transportista"],
                               LECTOR.buzon, os.path.join(RAIZ, "datos_privados", "vobo"))
            except (ValueError, outlook.ErrorOutlook) as e:
                return self._json(400, {"error": str(e)})
            except Exception as e:  # noqa: BLE001 — ErrorBase y demás: el mensaje ya es para la persona
                return self._json(400, {"error": str(e) or type(e).__name__})
            return self._json(200, r)
        if CORREDOR and self.path.startswith("/auth/v1/"):           # «Salir»: en local no hay sesión que cerrar
            return self._json(200, {})
        if SIMULADO and self.path == "/dev/lectura":
            return self._json(200, leer_automatico(json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))))
        if self.path == "/api/lectura":      # exige LECTOR_CLAVE también en local
            return L.handler.do_POST(self)
        modulo = {"/api/planificar": F, "/api/correo": C, "/api/vobo": V}.get(self.path)
        if modulo is None:
            return self._json(404, {"error": "No existe."})
        if not SIMULADO:                     # mismo comportamiento que en Vercel
            return modulo.handler.do_POST(self)
        if modulo is V:
            return self._json(400, {"error": "El VOBO necesita la base: use --local."})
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
    ap.add_argument("--local", action="store_true")
    ap.add_argument("--datos", default=os.path.join(CASA, "base"), help="carpeta de la base local")
    ap.add_argument("--entradas", default=os.path.join(RAIZ, "datos_privados", "entradas"), help="carpeta de entradas")
    ap.add_argument("--puerto-base", type=int, default=3002)
    ap.add_argument("--puerto-compartir", type=int, default=3003, help="puerto del enlace de solo lectura")
    ap.add_argument("--restaurar", help="respaldo base_AAAA-MM-DD.tar.gz con el que se crea la base")
    ap.add_argument("--sin-outlook", action="store_true", help="no leer el buzón en Outlook")
    ap.add_argument("--abrir", action="store_true", help="abrir la página en el navegador")
    a = ap.parse_args()
    if a.local and a.simulado:
        ap.error("use --local o --simulado, no los dos")
    SIMULADO, PUERTO_BASE = a.simulado, a.puerto_base
    try:
        servidor = Servidor(("127.0.0.1", a.puerto), Manejador)
    except OSError:
        raise SystemExit(f"El puerto {a.puerto} ya está en uso: Planificación local ya está abierta en otra ventana.")
    url = f"http://localhost:{a.puerto}/planificacion.html" + ("?simulado=1" if SIMULADO else "")
    base = None
    if SIMULADO:
        simular_buzon()
    if a.local:
        print("Abriendo la base local…", flush=True)
        propia = os.path.normcase(os.path.abspath(a.datos)) == os.path.normcase(os.path.join(CASA, "base"))     # una base de prueba no pisa los respaldos
        base = arrancar_base(a.datos, os.path.join(RAIZ, "datos_privados", "respaldos") if propia else a.datos + "_respaldos", a.restaurar)
        web.SUPABASE_URL, web.SUPABASE_KEY = f"http://127.0.0.1:{PUERTO_BASE}", "local"
        CORREDOR = Corredor(Base(web.SUPABASE_URL, "local-sistema"), a.entradas)     # lo que hace el Corredor queda como «sistema» en la bitácora
        CORREDOR.arrancar()
        LECTOR = outlook.desde_config(CORREOS, a.entradas, CASA) if propia and not a.sin_outlook else None     # una base de prueba no lee el buzón
        if LECTOR:
            LECTOR.al_listar = lambda cs: vobo.marcar_enviados(CORREDOR.b, LECTOR.buzon, cs)
            CORREDOR.estado["outlook"] = LECTOR.estado
            LECTOR.arrancar()
            print("Leyendo el buzón en Outlook clásico cada", outlook.CADA_MIN, "minutos.", flush=True)
        COMPARTIR = Compartir(a.datos.rstrip("/\\") + "_compartir.json", a.puerto_compartir, PUERTO_BASE)
        print(f"Carpeta de entradas: {a.entradas}")
    print(f"Planificación local: {url}\nPara cerrarla: Ctrl+C.", flush=True)
    if a.abrir:
        import webbrowser
        webbrowser.open(url)
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if COMPARTIR:
            COMPARTIR.cerrar()
        if base:
            print("Guardando y cerrando la base…", flush=True)
            base.stdin.close()
            base.wait(timeout=60)
