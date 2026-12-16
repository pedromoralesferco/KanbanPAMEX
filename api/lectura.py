"""Función de Vercel: POST /api/lectura — lectura automática del buzón, sin nadie conectado.

La llama Supabase cada 30 minutos (Supabase/09_lectura_automatica.sql) con «Authorization: Bearer LECTOR_CLAVE». Lee los
últimos DIAS días del buzón y deja las PROPUESTAS en pamex.desp_lectura; una persona las confirma en la pestaña Correo.
Cada lectura rehace la anterior completa: si una se pierde o se repite, la siguiente la corrige.

Con esa clave solo se pueden leer los pesos por SKU y reemplazar esa fila. La respuesta trae cuentas, no contenido.
"""
from __future__ import annotations

import hmac
import os
import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from motor import correo, graph  # noqa: E402
from motor.web import ErrorBase, leer_cuerpo, responder, rpc_publico  # noqa: E402

DIAS = 5                        # cubre el fin de semana: lo del viernes sigue a la vista el martes
MIN_CLAVE = 32


def _clave() -> str:
    c = os.environ.get("LECTOR_CLAVE", "").strip()
    return c if len(c) >= MIN_CLAVE else ""


def leer(clave: str, rpc=rpc_publico, buzon=None, hoy: pd.Timestamp | None = None) -> tuple[int, dict]:
    """(código HTTP, respuesta). Si la lectura falla, el motivo queda guardado y la página lo muestra."""
    inicio = datetime.now(timezone.utc).isoformat()
    datos = error = None
    try:
        pesos = {k: float(v) for k, v in (rpc("pamex_lector_pesos", {"p_clave": clave}) or {}).items()}
        hoy = hoy if hoy is not None else pd.Timestamp.now("UTC").tz_localize(None) + correo.HORA_LOCAL
        if not graph.configurado():
            raise graph.ErrorGraph("Faltan las credenciales de Microsoft Graph en Vercel.")
        datos = correo.buscar((hoy - pd.Timedelta(days=DIAS)).strftime("%Y-%m-%d"), pesos, buzon, hoy)
    except ErrorBase:
        raise
    except (graph.ErrorGraph, ValueError) as e:
        error = str(e)
    except Exception as e:  # noqa: BLE001 — el tipo va al log; el contenido no, puede traer datos personales
        print(f"[lectura] error: {type(e).__name__}", file=sys.stderr)
        error = "No se pudo interpretar el correo. Avise al administrador."
    guardado = rpc("pamex_lector_guardar", {"p_clave": clave, "p_inicio": inicio, "p_datos": datos, "p_error": error})
    if error:
        return 502, {"error": error}
    return 200, {"guardado": bool(guardado), "revisados": datos["revisados"], "abiertos": datos["abiertos"],
                 "repedidos": len(datos["repedidos"]), "unidades": len(datos["unidades"]), "avisos": len(datos["avisos"])}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        responder(self, 405, {"error": "Use POST."})

    def do_POST(self):
        leer_cuerpo(self, 1024)
        clave = _clave()
        if not clave:
            return responder(self, 503, {"error": "La lectura automática no está configurada (LECTOR_CLAVE)."})
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), f"Bearer {clave}".encode()):
            return responder(self, 401, {"error": "No autorizado."})
        try:
            codigo, r = leer(clave)
        except ErrorBase as e:
            print(f"[lectura] {e}", file=sys.stderr)
            codigo, r = 502, {"error": str(e)}
        responder(self, codigo, r)
