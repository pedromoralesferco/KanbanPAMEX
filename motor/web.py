"""Lo común de las funciones de Vercel: sesión de Supabase, rol en el módulo y respuestas JSON."""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

URL_PUBLICA, LLAVE_PUBLICA = "https://bxlmxedecchderpzkqyg.supabase.co", "sb_publishable_FA1zcW_uLZGX5EvaYgmCUg_PHUIqxRj"   # las de public/config.js
SUPABASE_URL = os.environ.get("SUPABASE_URL", URL_PUBLICA)
SUPABASE_KEY = os.environ.get("SUPABASE_PUBLISHABLE_KEY", LLAVE_PUBLICA)
PLANIFICAN = ("operador", "admin")       # trabajan el plan; Ajustes, solo admin, y eso lo cuida la base
ROLES = {"lector", *PLANIFICAN}


def rol_del_usuario(token: str) -> str | None:
    """Rol del usuario en Planificación (aparte del de Operación), o None si el token no es válido o no tiene rol."""
    req = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/rpc/desp_rol_actual", data=b"{}", method="POST",
        headers={"apikey": SUPABASE_KEY, "Authorization": f"Bearer {token}", "Content-Type": "application/json",
                 "Content-Profile": "pamex", "Accept-Profile": "pamex"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            rol = json.loads(r.read() or b"null")
    except (urllib.error.URLError, ValueError):
        return None
    return rol if rol in ROLES else None


class ErrorBase(RuntimeError):
    """La base no respondió o rechazó la llamada; el mensaje no trae datos ni claves."""


def rpc_publico(nombre: str, args: dict):
    """Función del esquema public sin sesión de usuario (rol anónimo). Las del lector exigen su propia clave."""
    req = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/rpc/{nombre}", data=json.dumps(args, ensure_ascii=False, default=str).encode("utf-8"), method="POST",
        headers={"apikey": SUPABASE_KEY, "Content-Type": "application/json", "Content-Profile": "public", "Accept-Profile": "public"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        motivo = {401: "clave no válida", 403: "clave no válida",
                  404: "falta instalar " + ("18_motor_automatico.sql" if nombre.startswith("pamex_motor") else "09_lectura_automatica.sql")}.get(e.code, f"error {e.code}")
        raise ErrorBase(f"Supabase rechazó {nombre}: {motivo}.") from None
    except (urllib.error.URLError, TimeoutError, ValueError):
        raise ErrorBase(f"Supabase no respondió a {nombre}.") from None


def responder(h, codigo: int, cuerpo: dict):
    datos = json.dumps(cuerpo, ensure_ascii=False, default=str).encode("utf-8")
    h.send_response(codigo)
    h.send_header("Content-Type", "application/json; charset=utf-8")
    h.send_header("Cache-Control", "no-store")
    h.send_header("Content-Length", str(len(datos)))
    h.end_headers()
    h.wfile.write(datos)


def leer_cuerpo(h, maximo: int) -> bytes | None:
    """Cuerpo de la petición; None si viene vacío o pasa del máximo. Se lee antes de responder cualquier cosa: contestar un
    401 con el cuerpo a medio llegar corta la conexión y la página no ve el motivo."""
    try:
        largo = int(h.headers.get("Content-Length") or 0)
    except ValueError:
        return None
    return h.rfile.read(largo) if 0 < largo <= maximo else None
