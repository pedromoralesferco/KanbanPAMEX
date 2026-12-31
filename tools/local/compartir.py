"""Compartir el plan en solo lectura con otras personas, desde esta computadora.

Es un servidor aparte (otro puerto, abierto a la red) que se prende y se apaga desde la pantalla. No es la pantalla del administrador
con menos botones: aquí solo existen las lecturas de la lista PERMITIDAS, con el rol lector, y sin costos, tarifas, placas, pilotos ni correo.
Se entra con un enlace que trae una clave; al apagarlo o cambiar el enlace, la clave anterior deja de servir.
Para quien está fuera de la red hay un segundo enlace, por un túnel limitado a cuentas de la empresa (tunel.py).
"""
from __future__ import annotations

import hmac
import json
import os
import re
import secrets
import socket
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .tunel import Tunel

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
PUBLIC = os.path.join(RAIZ, "public")
PERMITIDAS = {"desp_cupo", "desp_config", "desp_plan", "desp_plan_tarima", "desp_evento", "desp_prioridad", "desp_vobo", "desp_factura_gb", "v_desp_factura",
              "v_desp_tarima_salida", "v_desp_camion_factura", "desp_estatus"}                                   # cualquier otra tabla se contesta vacía
DE_UN_PLAN = {"desp_plan_tarima", "desp_prioridad", "v_desp_camion_factura"}              # solo del plan confirmado: los borradores no salen
# De estas tablas solo salen estas columnas: la etapa de cada camión, sin placas, carta porte, asuntos de correo, notas ni quién hizo cada cosa.
COLUMNAS = {"desp_evento": {"id", "tipo", "plan_id", "creado_en"},                      # del historial solo se necesita saber que algo cambió
            "desp_prioridad": {"plan_id", "fecha", "destino", "camion", "orden"},
            "desp_vobo": {"fecha", "transportista", "destino", "borrador_en", "enviado_en"},
            "desp_factura_gb": {"factura", "fecha", "transportista", "destino", "camion", "cuadra", "tarimas", "recibido", "anulada_por", "anulada_en"},
            "v_desp_factura": {"factura", "fecha_armado", "transportista", "destino", "camion", "tarimas", "ultimo_estatus", "ultima_ubicacion", "primera_vez", "ultima_vez",
                               "hora_despacho", "entregado", "estado", "como", "salio_el"},
            "v_desp_tarima_salida": {"semana", "tarima_id", "factura", "estado", "como", "salio_el"},
            "desp_estatus": {"recibido"}}
FILTROS = {"select", "order", "limit", "offset", "origen"}                                # lo demás que se use para filtrar debe ser una columna que sí sale
SIN_NOTA = {"desp_plan", "desp_config"}                                         # sus notas pueden traer contactos
OCULTO = re.compile(r"costo|tarifas?$|flete|monto|precio|email$|_por$", re.I)
TIPOS = {".js": "application/javascript", ".css": "text/css", ".html": "text/html", ".woff2": "font/woff2"}
GALLETA = "pamex_ver"

CONFIG = """window.PAMEX_INVITADO = true;
window.PAMEX_CONFIG = { supabaseUrl: location.origin, supabaseKey: 'consulta', esquema: 'pamex', refrescoSegundos: 10 };
(function () {
  const s = { access_token: 'consulta', refresh_token: 'consulta', token_type: 'bearer', expires_in: 1e9, expires_at: 4e9,
    user: { id: '00000000-0000-0000-0000-000000000002', email: 'Solo consulta', aud: 'authenticated', app_metadata: {}, user_metadata: {} } };
  localStorage.setItem('sb-' + location.hostname.split('.')[0] + '-auth-token', JSON.stringify(s));
  const c = document.createElement('style');
  c.textContent = 'body:not(.invitado) header, body:not(.invitado) main { visibility: hidden }';        // mientras se arma su vista
  document.head.appendChild(c);
})();
window.sb = window.supabase.createClient(window.PAMEX_CONFIG.supabaseUrl, window.PAMEX_CONFIG.supabaseKey, {
  db: { schema: window.PAMEX_CONFIG.esquema }, auth: { persistSession: true, autoRefreshToken: false } });
"""


def archivos_de_la_pagina() -> set[str]:
    html = open(os.path.join(PUBLIC, "planificacion.html"), encoding="utf-8").read()
    return ({"planificacion.html"} | (set(re.findall(r'(?:src|href)="([\w.]+\.(?:js|css))"', html)) - {"config.js"})) | {"fuentes/" + x for x in os.listdir(os.path.join(PUBLIC, "fuentes"))}


def limpiar(v):
    """Quita costos, tarifas y quién hizo cada cosa, a cualquier profundidad."""
    if isinstance(v, dict):
        return {k: limpiar(x) for k, x in v.items() if not OCULTO.search(k)}
    return [limpiar(x) for x in v] if isinstance(v, list) else v


def ip_local() -> str | None:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("192.0.2.1", 9))          # no manda nada: solo pregunta por cuál red saldría
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


class _Servidor(ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True


class Compartir:
    def __init__(self, archivo: str, puerto: int, puerto_base: int, escucha: str = "0.0.0.0", programa: list[str] | None = None):
        self.escucha = escucha
        self.archivo, self.puerto, self.puerto_base = archivo, puerto, puerto_base
        self.srv, self.clave, self.error, self.vistas = None, None, None, {}
        try:
            d = json.load(open(archivo, encoding="utf-8"))
        except (OSError, ValueError):
            d = {}
        self.fuera, self.tunel, self.tunel_guardado = False, Tunel(puerto, d.get("tunel"), programa), d.get("tunel")
        if d.get("activo") and d.get("clave"):           # estaba compartido al cerrar: sigue con el mismo enlace
            self.prender(d["clave"], bool(d.get("fuera")))

    def estado(self) -> dict:
        ip = ip_local() if self.srv else None
        if self.tunel.fase != "conectando" and self.tunel.id != self.tunel_guardado:
            self._guardar()
        url = self.tunel.url if self.srv else None
        return {"fuera": {**self.tunel.estado(), "activo": self.fuera, "enlace": f"{url}/?clave={self.clave}" if url else None},
                "activo": bool(self.srv), "error": self.error, "enlace": f"http://{ip}:{self.puerto}/?clave={self.clave}" if ip else None,
                "puerto": self.puerto, "equipos": len(self.vistas), "ultima": max(self.vistas.values(), default=None)}

    def _guardar(self):
        os.makedirs(os.path.dirname(self.archivo), exist_ok=True)
        with open(self.archivo, "w", encoding="utf-8") as f:
            json.dump({"activo": bool(self.srv), "clave": self.clave, "fuera": self.fuera, "tunel": self.tunel.id}, f)
        self.tunel_guardado = self.tunel.id

    def pedir_fuera(self, si: bool):
        self.fuera = bool(si and self.srv)
        self.tunel.prender() if self.fuera else self.tunel.apagar()
        self._guardar()

    def prender(self, clave: str | None = None, fuera: bool = False):
        self.apagar()
        self.error = None
        yo = self

        class Manejador(_Manejador):
            c = yo
        try:
            self.srv = _Servidor((self.escucha, self.puerto), Manejador)
        except OSError:
            self.error = f"El puerto {self.puerto} está ocupado por otro programa."
            return
        self.clave, self.vistas = clave or secrets.token_urlsafe(18), {}
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.pedir_fuera(fuera)

    def cerrar(self):
        """Al cerrar el programa: se corta el acceso, pero queda anotado que estaba compartido."""
        self.tunel.apagar()
        if self.srv:
            self.srv.shutdown()
            self.srv.server_close()

    def apagar(self):
        self.fuera = False
        self.tunel.apagar()
        if self.srv:
            self.srv.shutdown()
            self.srv.server_close()
        self.srv = self.clave = None
        self._guardar()


class _Manejador(BaseHTTPRequestHandler):
    c: Compartir
    timeout = 30
    server_version, sys_version = "PAMEX", ""

    def log_message(self, formato, *a):
        pass

    def _responder(self, codigo: int, datos, tipo: str = "application/json", **cab):
        datos = datos if isinstance(datos, bytes) else (datos if isinstance(datos, str) else json.dumps(datos, ensure_ascii=False)).encode("utf-8")
        self.send_response(codigo)
        for k, v in {"Content-Type": tipo + "; charset=utf-8", "Content-Length": str(len(datos)), "Cache-Control": "no-store", "X-Frame-Options": "DENY",
                     "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", **{k.replace("_", "-"): v for k, v in cab.items()}}.items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(datos)

    def _vale(self, clave: str | None) -> bool:
        return bool(clave and self.c.clave) and hmac.compare_digest(clave.encode("utf-8", "ignore"), self.c.clave.encode())

    def _entro(self) -> bool:
        try:
            g = SimpleCookie(self.headers.get("Cookie") or "").get(GALLETA)
        except CookieError:
            return False
        return self._vale(g.value if g else None)

    def _base(self, ruta: str, cuerpo: bytes | None = None):
        req = urllib.request.Request(f"http://127.0.0.1:{self.c.puerto_base}{ruta}", data=cuerpo, headers={
            "Authorization": "Bearer local-lector", "Accept-Profile": "pamex", "Content-Profile": "pamex", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            return e.code, {"message": "No se pudo leer el dato."}
        except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError):
            return 503, {"message": "La computadora que comparte el plan no responde."}

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        clave = (urllib.parse.parse_qs(u.query).get("clave") or [None])[0]
        if u.path == "/" and self._vale(clave):          # la clave pasa a una galleta y sale de la barra de direcciones
            return self._responder(303, b"", Location="/planificacion.html", Set_Cookie=f"{GALLETA}={self.c.clave}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000"
                                   + ("; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""))
        if not self._entro():
            return self._responder(403, "<!DOCTYPE html><html lang='es'><meta charset='utf-8'><title>PAMEX</title><body style='font-family:sans-serif;margin:60px auto;max-width:460px'>"
                                        "<h2>Este enlace ya no funciona</h2><p>Pida uno nuevo a quien le compartió el plan.</p></body></html>", "text/html")
        de = self.client_address[0]
        if de == "127.0.0.1" and self.headers.get("X-Forwarded-For"):      # por el túnel: es solo para contar equipos
            de = self.headers["X-Forwarded-For"].split(",")[0].strip()[:60]
        self.c.vistas[de] = datetime.now().isoformat(timespec="seconds")
        m = re.fullmatch(r"/rest/v1/([a-z0-9_]+)", u.path)
        if m:
            t = m[1]
            if t not in PERMITIDAS:
                return self._responder(200, [])
            # tampoco se puede filtrar, ordenar ni renombrar por una columna oculta
            for k, v in urllib.parse.parse_qsl(u.query, keep_blank_values=True):
                nombres = re.split(r"[,.]", v) if k in ("select", "order") else [k]
                if k in ("or", "and") or any((OCULTO.search(x.strip()) and x.strip() not in COLUMNAS.get(t, ())) or not re.fullmatch(r"\*|[\w ]*", x) for x in nombres):
                    return self._responder(400, {"message": "Consulta no permitida."})
                usadas = [x.split(".")[0].strip() for x in v.split(",")] if k == "order" else [k]
                if t in COLUMNAS and any(x not in COLUMNAS[t] | FILTROS for x in usadas):
                    return self._responder(400, {"message": "Consulta no permitida."})
            ruta = self.path
            if t == "desp_plan":
                ruta += ("&" if u.query else "?") + "estado=eq.confirmado"
            elif t in DE_UN_PLAN:
                codigo, planes = self._base("/rest/v1/desp_plan?select=id&estado=eq.confirmado")
                if codigo != 200 or not planes:
                    return self._responder(codigo, planes)
                ruta += ("&" if u.query else "?") + f"plan_id=in.({','.join(str(p['id']) for p in planes)})"
            codigo, d = self._base(ruta)
            if codigo == 200:
                d = [{k: v for k, v in f.items() if k in COLUMNAS[t]} for f in d] if t in COLUMNAS else limpiar(d)
                if t in SIN_NOTA:
                    d = [{k: v for k, v in f.items() if k != "nota"} for f in d]
            return self._responder(codigo, d)
        n = u.path.lstrip("/")
        if n == "config.js":
            return self._responder(200, CONFIG, TIPOS[".js"])
        if n in archivos_de_la_pagina():
            return self._responder(200, open(os.path.join(PUBLIC, n), "rb").read(), TIPOS[os.path.splitext(n)[1]])
        if n in ("", "menu.html", "index.html"):
            return self._responder(303, b"", Location="/planificacion.html")
        return self._responder(404, {"message": "No existe."})

    do_HEAD = do_GET

    def do_POST(self):
        if self._entro() and self.path == "/rest/v1/rpc/desp_rol_actual":      # lo único que se puede llamar: saber que es lector
            return self._responder(200, '"lector"')
        self.close_connection = True
        return self._responder(403, {"code": "42501", "message": "permission denied"})
