"""Trae solo, del buzón de Importaciones en el Outlook clásico de esta computadora, lo que la carpeta de entradas sabe leer.

Cada CADA_MIN minutos lista los correos de las últimas tres semanas (outlook.ps1, sin instalar nada) y deja en la carpeta de entradas:
  - los «Estatus de unidades» del predio (cuerpo del correo, .json),
  - los armados (.xlsx que se llaman «8 EZTIA HUB VIERNES 04-12»), cada versión en el orden en que llegó,
  - los repedidos de Resurtido (.xlsx del correo original «RE-PEDIDO …»),
  - los consolidados de booking (cuerpo del correo original «Consolidado booking …», .json),
  - las facturas de GB (PDF «10002 HUB.pdf») que el agente manda en el hilo del VOBO: se leen aquí y se deja un
    facturas_….json por correo, con la carta porte y el manifiesto de cada camión.
Solo lee: no mueve, marca, borra ni envía nada en el buzón. El mismo archivo (mismo contenido) no se trae dos veces.
Luego lo carga el Corredor, como si alguien lo hubiera copiado a mano.

Configuración privada en datos_privados/correos/outlook.json: {"buzon": "<dirección>"}; los remitentes de
datos_privados/correos/remitentes.json. Sin outlook.json no corre.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from datetime import datetime, timedelta, timezone

from motor import booking, facturas, vobo
from motor.correo import destino_de
from motor.unidades import plano

CADA_MIN = 5
DIAS = 21                         # cada lectura mira tres semanas: lo que Outlook sincroniza tarde no se pierde (lo ya traído no se repite)
ESPERA_SEG = 180
GUARDAR_DIAS = 45
SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "outlook.ps1")
PS = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")


class ErrorOutlook(RuntimeError):
    """Mensaje apto para la pantalla."""


def _powershell(args: list[str]) -> None:
    try:
        r = subprocess.run([PS, "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, *args],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=ESPERA_SEG,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        raise ErrorOutlook("Outlook no respondió. Ábralo (el clásico, no el nuevo) y revise que no esté esperando algo en pantalla.") from None
    if r.returncode:
        txt = " ".join((r.stderr or r.stdout or "").split())
        m = re.search(r"Outlook no reconoce el buzón[^.]*\.", txt)
        raise ErrorOutlook(m.group(0) if m else "No se pudo leer Outlook: " + txt[:300])


def _limpio(nombre: str) -> str:
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", nombre).strip(" .") or "adjunto"


def que_traer(m: dict, quien: dict) -> tuple[bool, list[dict]]:
    """(¿el cuerpo es un estatus?, adjuntos a traer). m: un correo de outlook.ps1 listar. quien: remitentes.json."""
    asunto, de = plano(m.get("asunto") or ""), (m.get("remitente") or "").lower().strip()
    es = lambda tipo: de in {c.lower().strip() for c in quien.get(tipo) or []}  # noqa: E731
    estatus = es("estatus") and "ESTATUS" in asunto and "UNIDADES" in asunto
    adj = []
    for a in m.get("adjuntos") or []:
        n = a.get("nombre") or ""
        if not n.lower().endswith(".xlsx"):
            continue
        armado = re.match(r"^\d{1,2}\s+[A-Z]", plano(n)) and destino_de(n)
        repedido = es("repedido") and re.match(r"^RE-?\s?PEDIDO\b", asunto) and destino_de(asunto)
        if armado or repedido:
            adj.append(a)
    return estatus, adj


def es_booking(m: dict, quien: dict) -> bool:
    return booking.es_booking(m.get("asunto") or "") and (m.get("remitente") or "").lower().strip() in {c.lower().strip() for c in quien.get("booking") or []}


def facturas_de(m: dict) -> list[dict]:
    """Los PDF de factura de un correo del hilo de un VOBO («RE: 9 LOPEZ HUB JUEVES 17-12»), o []."""
    asunto = m.get("asunto") or ""
    if not (vobo.de_asunto(asunto, respuestas=True) or vobo.de_asunto(asunto)):
        return []
    return [a for a in m.get("adjuntos") or [] if facturas.NOMBRE_FACTURA.match(a.get("nombre") or "")]


class LectorOutlook:
    """correr(args): ejecuta outlook.ps1 (se reemplaza en las pruebas). al_listar(correos): ve cada lista (p. ej. los VOBO enviados)."""

    def __init__(self, buzon: str, entradas: str, archivo_estado: str, remitentes: dict, correr=_powershell, al_listar=None):
        self.buzon, self.entradas, self.archivo, self.quien, self._correr = buzon, entradas, archivo_estado, remitentes, correr
        self.al_listar, self.dias = al_listar, DIAS
        self.estado = {"activo": True, "ultima": None, "error": None, "traidos": [], "leyendo": False}
        self._ya = threading.Event()
        try:
            with open(archivo_estado, encoding="utf-8") as f:
                self.memoria = json.load(f)
        except (OSError, ValueError):
            self.memoria = {}
        self.memoria.setdefault("hechos", {})       # llave del correo o adjunto → fecha en que llegó
        self.memoria.setdefault("huellas", {})      # sha256 del contenido → fecha

    def _guardar_memoria(self):
        corte = (datetime.now(timezone.utc) - timedelta(days=GUARDAR_DIAS)).strftime("%Y-%m-%dT%H:%M:%SZ")
        for k in ("hechos", "huellas"):
            self.memoria[k] = {a: b for a, b in self.memoria[k].items() if b >= corte}
        tmp = self.archivo + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.memoria, f, ensure_ascii=False)
        os.replace(tmp, self.archivo)

    def vuelta(self, ahora: datetime | None = None) -> list[str]:
        """Una lectura. Devuelve los nombres que dejó en la carpeta de entradas."""
        ahora = ahora or datetime.now(timezone.utc)
        desde = ahora - timedelta(days=self.dias)
        with tempfile.TemporaryDirectory(prefix="pamex_outlook_") as tmp:
            lista = os.path.join(tmp, "lista.json")
            self._correr(["-Modo", "listar", "-Buzon", self.buzon, "-Desde", desde.strftime("%Y-%m-%dT%H:%M:%SZ"), "-Salida", lista])
            with open(lista, encoding="utf-8-sig") as f:
                correos = json.load(f) or []
            if self.al_listar:
                self.al_listar(correos)
            pedido, salen, grupos = [], [], []        # salen: (llave, recibido, archivo temporal, nombre en entradas)
            for m in sorted(correos, key=lambda x: x["recibido"]):
                estatus, adj = que_traer(m, self.quien)
                base = f"{m['recibido']}|{m.get('remitente', '')}|{m.get('asunto', '')}"
                p = {"id": m["id"], "almacen": m["almacen"], "cuerpo": None, "adjuntos": []}
                cuerpo = "estatus_" if estatus else booking.PREFIJO if es_booking(m, self.quien) else None
                if cuerpo and base not in self.memoria["hechos"]:
                    p["cuerpo"] = f"c{len(salen)}.json"
                    fecha = m["recibido"][:19].replace("-", "").replace(":", "").replace("T", "-")
                    salen.append((base, m["recibido"], p["cuerpo"], f"{cuerpo}{fecha}.json"))
                for a in adj:
                    llave = f"{base}|{a['nombre']}|{a.get('tam')}"
                    if llave not in self.memoria["hechos"]:
                        archivo = f"a{len(salen)}_{_limpio(a['nombre'])}"
                        p["adjuntos"].append({"i": a["i"], "archivo": archivo})
                        salen.append((llave, m["recibido"], archivo, _limpio(a["nombre"])))
                fs = facturas_de(m)
                if fs and f"{base}|facturas" not in self.memoria["hechos"]:
                    pdfs = []
                    for a in fs:
                        archivo = f"f{len(salen)}_{len(pdfs)}.pdf"
                        p["adjuntos"].append({"i": a["i"], "archivo": archivo})
                        pdfs.append((archivo, a["nombre"]))
                    fecha = m["recibido"][:19].replace("-", "").replace(":", "").replace("T", "-")
                    p["cuerpo"] = p["cuerpo"] or f"b{len(salen)}.json"      # ahí se escribe «Anular X / Correcta Y»
                    nombre = f"{facturas.PREFIJO}{_limpio(plano(m['asunto']))[:60]}_{fecha}.json"
                    grupos.append((m, pdfs, f"g{len(salen)}.json", p["cuerpo"]))
                    salen.append((f"{base}|facturas", m["recibido"], f"g{len(salen)}.json", nombre))
                if p["cuerpo"] or p["adjuntos"]:
                    pedido.append(p)
            if pedido:
                with open(os.path.join(tmp, "pedido.json"), "w", encoding="utf-8") as f:
                    json.dump(pedido, f, ensure_ascii=False)
                self._correr(["-Modo", "exportar", "-Buzon", self.buzon, "-Pedido", os.path.join(tmp, "pedido.json"), "-Destino", tmp])
            for m, pdfs, archivo, cuerpo in grupos:            # las facturas se leen aquí: a la carpeta va un .json por correo
                leidos = {n: open(os.path.join(tmp, a), "rb").read() for a, n in pdfs if os.path.exists(os.path.join(tmp, a))}
                if len(leidos) < len(pdfs) or not os.path.exists(os.path.join(tmp, cuerpo)):
                    continue                          # se intenta en la próxima lectura
                with open(os.path.join(tmp, cuerpo), encoding="utf-8-sig") as h:
                    texto = json.load(h)["body"]["content"]
                r = facturas.de_correo(m["asunto"], m["recibido"], leidos, [a.get("nombre") or "" for a in m.get("adjuntos") or []], texto)
                if r.get("anuladas"):
                    r["remitente"] = m.get("remitente")                # para la bitácora: de quién es el correo que la anuló
                with open(os.path.join(tmp, archivo), "w", encoding="utf-8") as h:
                    json.dump(r, h, ensure_ascii=False)
            dejados, ocupados = [], set()
            for llave, recibido, archivo, nombre in salen:
                f = os.path.join(tmp, archivo)
                if not os.path.exists(f):
                    continue                          # se intenta en la próxima lectura
                if nombre in ocupados or os.path.exists(os.path.join(self.entradas, nombre)):
                    ocupados.add(nombre)              # otra versión con el mismo nombre todavía no se carga: espera su turno
                    continue
                with open(f, "rb") as h:
                    huella = hashlib.sha256(h.read()).hexdigest()
                if huella not in self.memoria["huellas"]:
                    shutil.move(f, os.path.join(self.entradas, nombre + ".partial"))
                    os.replace(os.path.join(self.entradas, nombre + ".partial"), os.path.join(self.entradas, nombre))
                    dejados.append(nombre)
                    ocupados.add(nombre)
                    self.memoria["huellas"][huella] = recibido
                self.memoria["hechos"][llave] = recibido
            self._guardar_memoria()
        return dejados

    def pedir(self):
        """«Buscar ahora»: no espera a que toque la siguiente lectura."""
        self.estado["leyendo"] = True
        self._ya.set()

    def arrancar(self) -> threading.Thread:
        def ciclo():
            while True:
                self._ya.clear()
                self.estado["leyendo"] = True
                try:
                    dejados = self.vuelta()
                    self.estado.update(error=None, ultima=datetime.now().isoformat(timespec="seconds"))
                    for n in dejados:
                        print(f"[outlook] trajo {n}", flush=True)
                        self.estado["traidos"].insert(0, {"nombre": n, "en": self.estado["ultima"]})
                    del self.estado["traidos"][20:]
                except Exception as e:  # noqa: BLE001 — se muestra en la pantalla y se intenta en la próxima vuelta
                    m = str(e) if isinstance(e, ErrorOutlook) else f"{type(e).__name__}: {e}"
                    if m != self.estado["error"]:
                        print(f"[outlook] {m}", flush=True)
                    self.estado["error"] = m
                self.estado["leyendo"] = False
                self._ya.wait(CADA_MIN * 60)          # o antes, si alguien presiona «Buscar ahora»
        h = threading.Thread(target=ciclo, daemon=True)
        h.start()
        return h


def desde_config(carpeta_correos: str, entradas: str, casa: str) -> LectorOutlook | None:
    """El lector configurado en datos_privados/correos, o None si no hay outlook.json."""
    f = os.path.join(carpeta_correos, "outlook.json")
    if not os.path.exists(f):
        return None
    with open(f, encoding="utf-8") as h:
        buzon = json.load(h)["buzon"]
    with open(os.path.join(carpeta_correos, "remitentes.json"), encoding="utf-8") as h:
        quien = json.load(h)
    return LectorOutlook(buzon, entradas, os.path.join(casa, "outlook_estado.json"), quien)
