"""Función de Vercel: POST /api/buzon — carga sola lo que llega al buzón de Importaciones, sin la computadora de nadie.

La llama Supabase cada 5 minutos (Supabase/19_buzon_nube.sql) con «Authorization: Bearer MOTOR_CLAVE». Es el mismo lector y el mismo
cargador de la app en la computadora (tools/local/outlook.py y corredor.py); solo cambia la conexión: Microsoft Graph en vez de Outlook,
y la base por una lista cerrada de funciones. Solo lee el buzón: no envía, mueve, marca ni borra.

Lo que ya se trajo se recuerda en pamex.desp_buzon, y solo se anota cuando ya quedó cargado: si algo se corta, la próxima vuelta lo repite.
"""
from __future__ import annotations

import hmac
import json
import os
import re
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api.motor import _clave  # noqa: E402
from motor import graph, web  # noqa: E402
from motor.web import leer_cuerpo, responder  # noqa: E402
from tools.local import outlook, vobo  # noqa: E402
from tools.local.corredor import Base, Corredor, ErrorBase  # noqa: E402

SEGUNDOS = 35                    # después de esto no se abren más correos: lo que falta queda para la próxima vuelta
DIAS = 4                         # en cada vuelta; la primera, o después de estar apagado, las tres semanas del lector
# los mismos asuntos que abre outlook.ps1: estatus, repedidos, booking y el hilo de cada armado o VOBO. El resto no se abre
INTERESA = re.compile(r"ESTATUS|PEDIDO|CONSOLIDADO (DE )?BOOKING|^\W*((RE|RV|RES|FW|FWD|TR)\s*:\s*)*\d{1,2}\s+[A-Z]", re.I)


class BaseNube(Base):
    """La base vista desde la nube: sin sesión de nadie, solo las funciones de 19_buzon_nube.sql y con su clave."""

    def __init__(self, clave: str, url: str | None = None, llave: str | None = None):
        super().__init__(url or web.SUPABASE_URL, "", llave or web.SUPABASE_KEY)
        self.cab = {k: v for k, v in self.cab.items() if k != "Authorization"} | {"Accept-Profile": "public", "Content-Profile": "public"}
        self.clave = clave

    def pedir(self, nombre: str, **args):
        return self._pedir("rpc/pamex_buzon_" + nombre, {"p_clave": self.clave, **args})

    def rpc(self, nombre: str, **args):
        return self.pedir("guardar", p_nombre=nombre, a=args)

    def leer(self, tabla: str, **q) -> list[dict]:
        eq = {k: v[3:] for k, v in q.items() if k not in ("select", "order") and v.startswith("eq.")}
        filas = self.pedir("leer", p_tabla=tabla, **{"p_" + k: eq.pop(k, None) for k in ("fecha", "transportista", "destino")})
        nulos = [k for k, v in q.items() if v == "is.null"]
        return [f for f in filas or [] if all(str(f[k]) == v for k, v in eq.items()) and all(f[k] is None for k in nulos)]


def _base(m: dict) -> str:
    return f"{m['recibido']}|{m.get('remitente', '')}|{m.get('asunto', '')}"            # como la llave de LectorOutlook


def conexion(buzon: graph.Buzon, fin: float, listos: dict, corte: dict):
    """Lo que outlook.ps1 le contesta al lector, pero desde Graph. listos: correos de los que ya se trajo todo (no se vuelve a
    preguntar por sus adjuntos). corte["faltan"]: se acabó el tiempo y quedaron correos sin ver."""
    guardada: dict = {}

    def con_adjuntos(m):
        ver = m["adjuntos"] and _base(m) not in listos
        if ver and time.monotonic() > fin:
            ver, corte["faltan"] = False, True
        elif ver:
            corte["vistos"].append(m["id"])
        return {"id": m["id"], "almacen": "", "asunto": m["asunto"], "remitente": m["remitente"], "recibido": m["recibido"],
                "adjuntos": [{"i": a["id"], "nombre": a["nombre"], "tam": a["tam"]} for a in (buzon.adjuntos(m["id"]) if ver else [])]}

    def correr(args):
        a = dict(zip(args[::2], args[1::2]))
        if a["-Modo"] == "listar":
            if a["-Desde"] not in guardada:
                ms = [m for m in buzon.encabezados(a["-Desde"])[::-1] if INTERESA.search(m["asunto"]) and (m["adjuntos"] or re.search("ESTATUS|BOOKING", m["asunto"], re.I))]
                with ThreadPoolExecutor(4) as hilos:       # Graph atiende hasta cuatro a la vez por buzón
                    guardada[a["-Desde"]] = list(hilos.map(con_adjuntos, ms))       # del más viejo al más nuevo: si no alcanza el tiempo, faltan los últimos
                corte["lista"] = guardada[a["-Desde"]]
            with open(a["-Salida"], "w", encoding="utf-8") as f:
                json.dump(guardada[a["-Desde"]], f)
            return
        with open(a["-Pedido"], encoding="utf-8") as f:
            pedido = json.load(f)
        for p in pedido:                                  # del más viejo al más nuevo
            if time.monotonic() > fin:
                corte["faltan"] = True
                return
            for x in p["adjuntos"]:
                with open(os.path.join(a["-Destino"], x["archivo"]), "wb") as f:
                    f.write(buzon.adjunto(p["id"], x["i"]))
            if p["cuerpo"]:
                with open(os.path.join(a["-Destino"], p["cuerpo"]), "w", encoding="utf-8") as f:
                    json.dump(buzon.completo(p["id"]), f, ensure_ascii=False)
    return correr


def _marcar_listos(memoria: dict, corte: dict, quien: dict) -> None:
    """Anota los correos de los que ya no queda nada por traer. memoria["faltan"]: la próxima vuelta vuelve a mirar las tres semanas."""
    vistos, hechos = set(corte["vistos"]), memoria["hechos"]
    limite = (datetime.now(timezone.utc) - timedelta(days=outlook.GUARDAR_DIAS)).strftime("%Y-%m-%d")
    listos = {k: v for k, v in memoria.get("listos", {}).items() if v >= limite}
    for m in corte["lista"]:
        if m["id"] in vistos:
            b = _base(m)
            llaves = [f"{b}|{a['nombre']}|{a['tam']}" for a in outlook.que_traer(m, quien)[1]] + ([f"{b}|facturas"] if outlook.facturas_de(m) else [])
            if all(k in hechos for k in llaves):
                listos[b] = m["recibido"]
    memoria.update(listos=listos, faltan=corte["faltan"])


def _vobos(b: BaseNube, memoria: dict, buzon: str):
    """marcar_enviados, sin repetir a la base lo que ya se le dijo."""
    dichos = memoria.setdefault("vobos", {})
    corte = (datetime.now(timezone.utc) - timedelta(days=45)).strftime("%Y-%m-%d")
    for k in [k for k, v in dichos.items() if v < corte]:
        del dichos[k]

    class Una:
        def rpc(self, nombre, **x):
            k = "|".join((x["p_transportista"], x["p_destino"], x["p_dia"], x["p_enviado"]))
            if k not in dichos:
                b.rpc(nombre, **x)
                dichos[k] = x["p_enviado"]
    return lambda correos: vobo.marcar_enviados(Una(), buzon, correos)


def revisar(b: BaseNube, buzon: graph.Buzon, quien: dict, ahora: datetime | None = None, segundos: float = SEGUNDOS) -> tuple[int, dict]:
    ahora, fin = ahora or datetime.now(timezone.utc), time.monotonic() + segundos
    toma = b.pedir("tomar")
    if toma is None:
        return 200, {"ocupado": True}
    memoria = error = corredor = None
    corte = {"vistos": [], "lista": [], "faltan": False}
    try:
        with tempfile.TemporaryDirectory(prefix="pamex_buzon_") as tmp:
            entradas, estado = os.path.join(tmp, "entradas"), os.path.join(tmp, "estado.json")
            os.makedirs(entradas)
            with open(estado, "w", encoding="utf-8") as f:
                json.dump(toma["memoria"], f)
            lector = outlook.LectorOutlook(buzon.buzon, entradas, estado, quien, conexion(buzon, fin, toma["memoria"].get("listos", {}), corte))
            lector.al_listar = _vobos(b, lector.memoria, buzon.buzon)
            antes = toma["leido_en"] and datetime.fromisoformat(toma["leido_en"].replace("Z", "+00:00"))
            if antes and not toma["memoria"].get("faltan") and ahora - antes < timedelta(days=DIAS - 1):
                lector.dias = DIAS
            corredor = Corredor(b, entradas)
            while lector.vuelta(ahora):                    # otra vuelta por si hay más versiones del mismo archivo
                corredor.revisar_carpeta()                 # la primera pasada solo anota los archivos; la segunda los carga
                corredor.revisar_carpeta()
                with open(estado, encoding="utf-8") as f:
                    memoria = json.load(f)                 # lo de esta vuelta ya quedó cargado
                if time.monotonic() > fin:
                    corte["faltan"] = True
                    break
            else:
                with open(estado, encoding="utf-8") as f:
                    memoria = json.load(f)
            _marcar_listos(memoria, corte, quien)
    except (graph.ErrorGraph, ErrorBase, ValueError) as e:
        error = str(e)
    except Exception as e:  # noqa: BLE001 — el tipo va al log; el contenido no, puede traer datos personales
        print(f"[buzon] error: {type(e).__name__}", file=sys.stderr)
        error = "No se pudo leer el buzón. Avise al administrador."
    en = datetime.now(timezone.utc).isoformat(timespec="seconds")
    archivos = [{**a, "en": en} for a in corredor.estado["archivos"]] if corredor else []
    b.pedir("soltar", p_memoria=memoria, p_archivos=archivos, p_error=error)
    r = {"cargados": sum(a["ok"] for a in archivos), "con_error": sum(not a["ok"] for a in archivos), "faltan": corte["faltan"]}
    return (502, {**r, "error": error}) if error else (200, r)


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        responder(self, 405, {"error": "Use POST."})

    def do_POST(self):
        leer_cuerpo(self, 1024)
        clave = _clave()
        if not clave:
            return responder(self, 503, {"error": "La carga automática no está configurada (MOTOR_CLAVE)."})
        if not hmac.compare_digest(self.headers.get("Authorization", "").encode(), f"Bearer {clave}".encode()):
            return responder(self, 401, {"error": "No autorizado."})
        if not graph.configurado():
            return responder(self, 503, {"error": "Faltan las credenciales de Microsoft Graph en Vercel."})
        try:
            quien = json.loads(os.environ.get("CORREO_REMITENTES") or "{}")
            if not quien:
                raise ValueError
        except ValueError:
            return responder(self, 503, {"error": "Falta la variable CORREO_REMITENTES, o no es JSON válido."})
        try:
            codigo, r = revisar(BaseNube(clave), graph.Buzon(), quien)
        except ErrorBase as e:
            print(f"[buzon] {e}", file=sys.stderr)
            codigo, r = 502, {"error": str(e)}
        responder(self, codigo, r)
