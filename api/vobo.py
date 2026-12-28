"""Función de Vercel: POST /api/vobo — prepara el correo «VOBO para facturación» de una hoja de ruta. No envía nada ni guarda nada.

Cuerpo: {"plan_id", "fecha", "destino", "transportista"}
Respuesta: asunto, para y cc (los del último VOBO de ese transportista y destino, si el buzón está conectado), texto, camiones con su
contenido, y el armado en Excel (base64) con el formato de Importaciones. La página lo enseña; una persona lo adjunta y lo envía.
Lee el plan con la sesión de quien pide, así que valen sus permisos. Solo aprobador o admin.
"""
from __future__ import annotations

import base64
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from motor import correo, graph, vobo, web  # noqa: E402
from motor.web import leer_cuerpo, responder, rol_del_usuario  # noqa: E402
from tools.local.corredor import Base, ErrorBase  # noqa: E402


def preparar(b, p: dict, buzon: graph.Buzon | None = None, ahora: datetime | None = None) -> dict:
    try:
        plan_id, fecha = int(p["plan_id"]), datetime.strptime(str(p["fecha"]), "%Y-%m-%d").strftime("%Y-%m-%d")
        destino, transportista = str(p["destino"]).upper(), str(p["transportista"]).strip()
    except (KeyError, TypeError, ValueError):
        raise ValueError("Falta decir qué hoja de ruta.") from None
    if destino not in vobo.NOMBRE_DESTINO:
        raise ValueError("Destino no válido.")
    g = vobo.hoja(b, plan_id, fecha, destino, transportista)
    para, cc, copiado, anterior, avisos = [], [], None, "", []
    if buzon:
        try:
            m = vobo.referencia(buzon.por_asunto(f"{g['transportista']} {destino}"), buzon.buzon, g["transportista"], destino)
            if m:
                para, cc = vobo.a_quien(m, buzon.buzon)
                copiado, anterior = m["asunto"], correo.html_a_texto((buzon.completo(m["id"]).get("body") or {}).get("content") or "")
        except graph.ErrorGraph as e:                    # sin el buzón igual se puede pedir: solo faltan los destinatarios
            avisos.append(str(e))
    if g["falta"]:
        avisos.append("Faltan " + " y ".join(g["falta"]) + " en algunas tarimas.")
    hora = ((ahora or datetime.now(timezone.utc)) - timedelta(hours=6)).hour                       # Guatemala
    return {"asunto": g["nombre"], "archivo": g["nombre"] + ".xlsx", "excel": base64.b64encode(vobo.excel(g)).decode(), "para": para, "cc": cc,
            "copiado_de": copiado, "texto": vobo.texto(g, anterior, hora), "camiones": vobo.resumen(g), "tarimas": g["tarimas"], "avisos": avisos}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        responder(self, 405, {"error": "Use POST."})

    def do_POST(self):
        cuerpo = leer_cuerpo(self, 4096)
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return responder(self, 401, {"error": "Inicie sesión."})
        if rol_del_usuario(auth[7:]) not in ("aprobador", "admin"):
            return responder(self, 403, {"error": "Solo aprobador o administrador puede pedir el VOBO."})
        try:
            p = json.loads(cuerpo or b"")
            if not isinstance(p, dict):
                raise ValueError
        except ValueError:
            return responder(self, 400, {"error": "El cuerpo no es JSON válido."})
        try:
            return responder(self, 200, preparar(Base(web.SUPABASE_URL, auth[7:], web.SUPABASE_KEY), p, graph.Buzon() if graph.configurado() else None))
        except ErrorBase as e:
            return responder(self, 502, {"error": str(e)})
        except ValueError as e:
            return responder(self, 400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001 — el tipo va al log; el contenido no, puede traer datos personales
            print(f"[vobo] error: {type(e).__name__}", file=sys.stderr)
            return responder(self, 500, {"error": "No se pudo preparar el VOBO. Avise al administrador."})
