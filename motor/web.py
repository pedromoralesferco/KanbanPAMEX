"""Lo común de las funciones de Vercel: sesión de Supabase, rol en el módulo y respuestas JSON."""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

SUPABASE_URL = os.environ.get("SUPABASE_URL", "https://bxlmxedecchderpzkqyg.supabase.co")
SUPABASE_KEY = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_FA1zcW_uLZGX5EvaYgmCUg_PHUIqxRj")
ROLES = {"lector", "aprobador", "admin"}


def rol_del_usuario(token: str) -> str | None:
    """Rol del usuario en el módulo, o None si el token no es válido o no tiene rol."""
    req = urllib.request.Request(
        f"{SUPABASE_URL}/rest/v1/rpc/rol_actual", data=b"{}", method="POST",
        headers={"apikey": SUPABASE_KEY, "Authorization": f"Bearer {token}", "Content-Type": "application/json",
                 "Content-Profile": "pamex", "Accept-Profile": "pamex"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            rol = json.loads(r.read() or b"null")
    except (urllib.error.URLError, ValueError):
        return None
    return rol if rol in ROLES else None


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
