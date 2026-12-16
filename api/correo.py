"""Función de Vercel: POST /api/correo

Convierte correos, archivos o texto pegado en PROPUESTAS (tarimas, unidades, estatus). No guarda nada: la página las
muestra, una persona las confirma y se guardan con su sesión. Solo aprobador o admin. Nunca devuelve el correo crudo.

Cuerpo: {"accion": ...}
  estado                                            → {"configurado": bool}
  buscar    desde (AAAA-MM-DD), pesos               → lee el buzón de Importaciones por Microsoft Graph (solo lectura)
  unidades  texto | archivo {nombre, base64}        → {"unidades": [...]}
  repedido  archivo, pesos {codigo: kg por caja}    → {"tarimas": [...], ...}
  armado    archivo                                 → {"pesos": [{codigo, kg_caja}]}
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import sys
import zipfile
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from motor import correo, graph, unidades  # noqa: E402
from motor.web import leer_cuerpo, responder, rol_del_usuario  # noqa: E402

MAX_BYTES = 4 * 1024 * 1024
MAX_TEXTO = 50_000


class ErrorEntrada(ValueError):
    pass


def _archivo(p: dict) -> tuple[str, bytes]:
    a = p.get("archivo")
    if not isinstance(a, dict) or not a.get("base64"):
        raise ErrorEntrada("Falta el archivo.")
    nombre = os.path.basename(str(a.get("nombre") or "").replace("\\", "/"))
    if not nombre.lower().endswith(".xlsx"):
        raise ErrorEntrada("Use un archivo de Excel .xlsx.")
    try:
        return nombre, base64.b64decode(a["base64"], validate=True)
    except (binascii.Error, ValueError):
        raise ErrorEntrada("El archivo llegó incompleto; vuelva a subirlo.") from None


def _pesos(p: dict) -> dict:
    v = p.get("pesos") or {}
    if not isinstance(v, dict):
        raise ErrorEntrada("pesos debe ser {codigo: kg por caja}.")
    return {str(k): float(x) for k, x in v.items() if x and float(x) > 0}


def atender(p: dict) -> dict:
    accion = p.get("accion")
    if accion == "estado":
        return {"configurado": graph.configurado()}
    if accion == "buscar":
        if not graph.configurado():
            raise ErrorEntrada("El buzón todavía no está conectado: faltan las credenciales de Microsoft Graph.")
        return correo.buscar(p.get("desde"), _pesos(p))
    if accion == "unidades":
        if p.get("archivo"):
            us = unidades.leer_excel(_archivo(p)[1])
        else:
            t = str(p.get("texto") or "")
            if not t.strip() or len(t) > MAX_TEXTO:
                raise ErrorEntrada("Pegue el texto del transportista.")
            us = unidades.leer_texto(t)
        return {"unidades": us}
    if accion == "repedido":
        return correo.de_repedido(*_archivo(p), _pesos(p))
    if accion == "armado":
        return correo.de_armado(*_archivo(p))
    raise ErrorEntrada(f"Acción desconocida: {accion}")


def ejecutar(p) -> tuple[int, dict]:
    """(código HTTP, respuesta). Separado del handler para usarlo igual en el servidor local."""
    try:
        if not isinstance(p, dict):
            raise ErrorEntrada("El cuerpo no es un objeto JSON.")
        return 200, atender(p)
    except graph.ErrorGraph as e:
        return 502, {"error": str(e)}
    except zipfile.BadZipFile:
        return 400, {"error": "El archivo no es un Excel .xlsx válido."}
    except (ValueError, TypeError) as e:
        return 400, {"error": str(e)}
    except Exception as e:  # noqa: BLE001 — el tipo va al log; el contenido no, puede traer datos personales
        print(f"[correo] error: {type(e).__name__}", file=sys.stderr)
        return 500, {"error": "No se pudo interpretar. Avise al administrador."}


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
        if rol_del_usuario(auth[7:]) not in ("aprobador", "admin"):
            return self._responder(403, {"error": "Solo aprobador o administrador puede leer correos y cargar datos."})
        if cuerpo is None:
            return self._responder(413, {"error": "Archivo vacío o demasiado grande (máximo 3 MB)."})
        try:
            p = json.loads(cuerpo)
        except ValueError:
            return self._responder(400, {"error": "El cuerpo no es JSON válido."})
        self._responder(*ejecutar(p))
