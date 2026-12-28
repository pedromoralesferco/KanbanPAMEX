"""Función de Vercel: POST /api/motor — el motor automático en la nube, sin nadie conectado.

La llama Supabase cuando algo cambió (Supabase/18_motor_automatico.sql) con «Authorization: Bearer MOTOR_CLAVE». Arma el plan de las
semanas abiertas y lo deja como borrador: no confirma nada y no toca un borrador que una persona ya ajustó. Es lo mismo que hace
tools/local/corredor.py en la computadora. Si nada cambió en una semana, no la vuelve a guardar.
"""
from __future__ import annotations

import hmac
import os
import sys
from http.server import BaseHTTPRequestHandler

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from motor import correo, escenarios, servicio  # noqa: E402
from motor.web import ErrorBase, leer_cuerpo, responder, rpc_publico  # noqa: E402

MIN_CLAVE = 32


def _clave() -> str:
    c = os.environ.get("MOTOR_CLAVE", "").strip()
    return c if len(c) >= MIN_CLAVE else ""


def revisar(clave: str, rpc=rpc_publico, ahora: pd.Timestamp | None = None) -> tuple[int, dict]:
    """(código HTTP, respuesta). ahora: hora de Guatemala."""
    ahora = ahora if ahora is not None else pd.Timestamp.now("UTC").tz_localize(None) + correo.HORA_LOCAL
    p = rpc("pamex_motor_pendiente", {"p_clave": clave, "p_tipos": sorted(escenarios.MUEVEN_EL_PLAN)})
    hechas, retenidas, errores = [], [], []
    if p["mueve"]:
        abiertas = {escenarios.semana_de(ahora + pd.Timedelta(weeks=i)) for i in range(escenarios.SEMANAS_ADELANTE + 1)}
        for s in sorted(abiertas | set(p["semanas"]) | set(p["con_plan"])):
            try:
                dias = escenarios.dias_de(s)
                d = {**rpc("pamex_motor_datos", {"p_clave": clave, "p_semana": s, "p_desde": dias[0], "p_hasta": dias[-1]}), "ahora": ahora.isoformat(timespec="minutes")}
                if not escenarios.entrada_base(s, d)["tarimas"]:
                    continue
                h = escenarios.huella(s, d)
                if d.get("huella") == h:
                    continue
                planes, avisos = escenarios.correr(s, d)
                n = rpc("pamex_motor_guardar", {"p_clave": clave, "p_semana": s, "p_dias": dias, "p_config_id": (d["config"] or {}).get("id"),
                                                "p_huella": h, "p_planes": planes, "p_motivo": "; ".join(avisos) or None})
                (hechas if n else retenidas).append(s)
            except servicio.ErrorEntrada as e:                  # los datos de una semana no detienen a las demás
                errores.append(f"{s}: {e}")
    rpc("pamex_motor_visto", {"p_clave": clave, "p_visto": p["ultimo"], "p_semanas": hechas, "p_error": "; ".join(errores) or None})
    return 200, {"planes": hechas, "con_ajustes": retenidas, "errores": errores}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        responder(self, 405, {"error": "Use POST."})

    def do_POST(self):
        leer_cuerpo(self, 1024)
        clave = _clave()
        if not clave:
            return responder(self, 503, {"error": "El motor automático no está configurado (MOTOR_CLAVE)."})
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), f"Bearer {clave}".encode()):
            return responder(self, 401, {"error": "No autorizado."})
        try:
            codigo, r = revisar(clave)
        except ErrorBase as e:
            print(f"[motor] {e}", file=sys.stderr)
            codigo, r = 502, {"error": str(e)}
        except Exception as e:  # noqa: BLE001 — el tipo va al log de Vercel
            print(f"[motor] error: {type(e).__name__}", file=sys.stderr)
            codigo, r = 500, {"error": "El motor no pudo planificar."}
        responder(self, codigo, r)
