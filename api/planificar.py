"""Función de Vercel: POST /api/planificar

Corre el motor de despachos. Es pura: no lee ni escribe la base y no usa secretos.
Solo atiende a usuarios con sesión de Supabase y rol en el módulo PAMEX: valida el token llamando a
pamex.desp_rol_actual() con la clave publishable (pública) y el JWT del usuario.

Cuerpo: {"accion": "planificar" | "imprevisto" | "reacomodar", ...payload de motor.servicio}
Respuesta: {"plan": [...], "camiones": [...], "kpis": {...}, "log": [...]} o {"error": "..."}
"""
from __future__ import annotations

import json
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from motor import servicio  # noqa: E402
from motor.web import leer_cuerpo, responder, rol_del_usuario  # noqa: E402

MAX_BYTES = 8 * 1024 * 1024


class handler(BaseHTTPRequestHandler):
    def _responder(self, codigo: int, cuerpo: dict):
        responder(self, codigo, cuerpo)

    def do_GET(self):
        self._responder(405, {"error": "Use POST."})

    def do_POST(self):
        cuerpo = leer_cuerpo(self, MAX_BYTES)
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return self._responder(401, {"error": "Inicie sesión."})
        if rol_del_usuario(auth[7:]) is None:
            return self._responder(403, {"error": "Su usuario no tiene acceso al módulo PAMEX."})
        if cuerpo is None:
            return self._responder(413, {"error": "Cuerpo vacío o demasiado grande."})
        try:
            payload = json.loads(cuerpo)
        except ValueError:
            return self._responder(400, {"error": "El cuerpo no es JSON válido."})
        accion = payload.pop("accion", "planificar")
        try:
            if accion == "planificar":
                return self._responder(200, servicio.planificar(payload))
            if accion == "imprevisto":
                return self._responder(200, servicio.imprevisto(payload))
            if accion == "reacomodar":
                return self._responder(200, servicio.reacomodar(payload))
            return self._responder(400, {"error": f"Acción desconocida: {accion}"})
        except servicio.ErrorEntrada as e:
            return self._responder(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001 — el detalle va al log de Vercel, no al usuario
            print(f"[planificar] error: {e!r}", file=sys.stderr)
            return self._responder(500, {"error": "El motor no pudo planificar. Avise al administrador."})
