"""Un archivo suelto → qué es y qué trae. Lo usa la carpeta de entradas (tools/local).

  repedido   Excel de Resurtido («Re-Pedido … HUB Escuintla-20261214.xlsx»)                        → tarimas
  armado     Excel de Importaciones («5 LOPEZ HUB LUNES 30-11.xlsx»)                               → kg reales por caja, OV y OFC,
                                                                                                    y la factura de cada camión
  estatus    correo «Estatus de unidades» del predio (.msg, .eml, .htm, .mht o .json)                      → qué camiones salieron
  booking    correo «Consolidado booking …» de Resurtido (booking_….json, lo deja el lector del buzón)  → tarimas
  flota      tabla con fecha, transportista, unidades; o transportistas en filas y fechas en columnas → unidades disponibles
  cupos      tabla con fecha, plataformas, causa                                                  → plataformas por día
  documentos tabla con referencia, proveedor, ov, ofc y, opcional, pais                           → OV de GB y OFC por repedido y marca
  backlog    órdenes de venta abiertas del BI (motor/backlog.py)                                    → tarimas por armar, OV y OFC
  tarimas    tabla con las columnas de la pantalla (booking, directas, mudanza)                    → tarimas
Las tablas pueden venir en CSV (; o ,) o en Excel. No guarda nada.
"""
from __future__ import annotations

import csv
import io
import re

import pandas as pd

from . import backlog, booking, correo, facturas, salidas, unidades
from .escenarios import semana_de
from .repedido import proveedor
from .unidades import plano

NUM = ["cajas", "m2", "peso_bruto", "adu", "meses", "disp", "crit", "urgente"]
COLS = ["tarima_id", "codigo", "descripcion", "proveedor", "ov", "cajas", "m2", "peso_bruto", "destino", "tipo", "referencia",
        "disponible", "fecha_compromiso", "familia", "adu", "meses", "disp", "crit", "urgente", "ofc", "pais"]
OBLIGATORIAS = ["tarima_id", "codigo", "proveedor", "peso_bruto", "destino", "disponible"]
TIPOS = {"REPEDIDO", "BOOKING", "DIRECTA", "MUDANZA"}
MAX_ERRORES = 8


def numero(v) -> float | None:
    """Igual que aNumero() de la página: en Guatemala la coma es de miles (2,017); solo es decimal si no deja 3 dígitos."""
    s = re.sub(r"\s", "", str(v if v is not None else ""))
    if not s:
        return None
    p, c = s.rfind("."), s.rfind(",")
    if p >= 0 and c >= 0:
        s = s.replace(".", "").replace(",", ".") if c > p else s.replace(",", "")
    elif c >= 0:
        s = s.replace(",", "") if s.count(",") > 1 or re.search(r",\d{3}$", s) else s.replace(",", ".")
    elif s.count(".") > 1:
        s = s.replace(".", "")
    return float(s)


def fecha(v) -> str | None:
    """AAAA-MM-DD o dd/mm/aaaa → AAAA-MM-DD; None si no es una fecha."""
    s = str(v or "").strip()
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})(?!\d)", s)
    a = (m[1], m[2], m[3]) if m else None
    if not a and (m := re.fullmatch(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})", s)):
        a = (m[3], m[2], m[1])
    try:
        return pd.Timestamp(*map(int, a)).strftime("%Y-%m-%d") if a else None
    except ValueError:
        return None


def _entero(v, nombre: str, fila: int, errores: list) -> int | None:
    try:
        n = numero(v)
    except ValueError:
        n = -1.0
    if n is not None and (n != int(n) or not 0 <= n <= 60):
        errores.append(f"Fila {fila}: {nombre} debe ser un entero de 0 a 60")
        return None
    return None if n is None else int(n)


def _tabla(nombre: str, datos: bytes) -> list[list[str]]:
    """Celdas como texto; la primera fila son los encabezados."""
    if nombre.lower().endswith(".csv"):
        try:
            t = datos.decode("utf-8-sig")
        except UnicodeDecodeError:
            t = datos.decode("cp1252")                  # así guarda Excel un «CSV» en Windows
        prim = t.split("\n", 1)[0]
        filas = list(csv.reader(io.StringIO(t), delimiter=";" if prim.count(";") >= prim.count(",") else ","))
    else:
        df = pd.read_excel(io.BytesIO(datos), header=None, dtype=object)
        def celda(v):
            if v is None or pd.isna(v):
                return ""
            if hasattr(v, "strftime"):
                return v.strftime("%Y-%m-%d")
            return str(int(v)) if isinstance(v, float) and v == int(v) else str(v)
        filas = [[celda(v) for v in f] for f in df.itertuples(index=False)]
    filas = [[c.strip() for c in f] for f in filas]
    return [f for f in filas if any(f)]


def _fallar(errores: list[str]):
    if errores:
        raise ValueError(" · ".join(errores[:MAX_ERRORES]) + (f" · y {len(errores) - MAX_ERRORES} más" if len(errores) > MAX_ERRORES else ""))


def _tarimas(filas: list[dict]) -> list[dict]:
    """Mismas reglas que normalizarTarimas() de la página."""
    faltan = [c for c in OBLIGATORIAS if c not in filas[0]]
    if faltan:
        raise ValueError(f"Faltan columnas: {', '.join(faltan)}")
    errores, vistos, out = [], set(), []
    for n, f in enumerate(filas, 2):
        t = {c: f[c] for c in COLS if f.get(c)}
        for c in NUM:
            if c in t:
                try:
                    t[c] = numero(t[c])
                except ValueError:
                    errores.append(f"Fila {n}: {c} no es número")
                    t[c] = None
        for c in ("disponible", "fecha_compromiso"):
            if c in t:
                t[c] = fecha(t[c])
                if t[c] is None:
                    errores.append(f"Fila {n}: {c} no es fecha (AAAA-MM-DD)")
        t["tipo"] = t.get("tipo", "REPEDIDO").upper()
        t["destino"], t["proveedor"] = t.get("destino", "").upper(), proveedor(t.get("proveedor"))
        if re.fullmatch(r"\d{1,6}", t.get("codigo", "")):
            t["codigo"] = t["codigo"].zfill(6)
        errores += [f"Fila {n}: falta {c}" for c in OBLIGATORIAS if c != "peso_bruto" and not f.get(c)]
        if not (t.get("peso_bruto") or 0) > 0:
            errores.append(f"Fila {n}: peso_bruto debe ser mayor que cero")
        if t["tipo"] not in TIPOS:
            errores.append(f"Fila {n}: tipo {t['tipo']} no válido")
        if t["tipo"] == "DIRECTA" and not t.get("fecha_compromiso"):
            errores.append(f"Fila {n}: la entrega directa necesita fecha_compromiso")
        if t.get("urgente") not in (None, 0, 1):
            errores.append(f"Fila {n}: urgente debe ser 0 o 1")
        if t.get("tarima_id") in vistos:
            errores.append(f"Fila {n}: tarima_id repetido {t['tarima_id']}")
        vistos.add(t.get("tarima_id"))
        if t.get("urgente") is not None:
            t["urgente"] = int(t["urgente"])
        out.append(t)
    _fallar(errores)
    return out


def _flota(enc: list[str], filas: list[list[str]]) -> list[dict] | None:
    errores, out = [], []
    if {"fecha", "transportista", "unidades"} <= set(enc):
        for n, f in enumerate(filas, 2):
            r = dict(zip(enc, f))
            d = fecha(r["fecha"])
            if not d or not r["transportista"]:
                errores.append(f"Fila {n}: falta la fecha o el transportista")
            out.append({"fecha": d, "transportista": r["transportista"].upper(), "unidades": _entero(r["unidades"], "unidades", n, errores),
                        "nota": r.get("nota") or None})
    elif enc[0] == "transportista" and len(enc) > 1 and all(fecha(h) for h in enc[1:] if h):
        for n, f in enumerate(filas, 2):                # una celda vacía no dice nada: no se toca lo que había
            out += [{"fecha": fecha(h), "transportista": f[0].upper(), "unidades": _entero(v, "unidades", n, errores), "nota": None}
                    for h, v in zip(enc[1:], f[1:]) if h and v]
    else:
        return None
    _fallar(errores)
    return out


def _cupos(enc: list[str], filas: list[list[str]]) -> list[dict]:
    errores, out = [], []
    for n, f in enumerate(filas, 2):
        r = dict(zip(enc, f))
        d = fecha(r["fecha"])
        if not d:
            errores.append(f"Fila {n}: fecha no válida")
        out.append({"fecha": d, "plataformas": _entero(r["plataformas"], "plataformas", n, errores), "causa": r.get("causa") or None})
    _fallar(errores)
    return out


def _documentos(enc: list[str], filas: list[list[str]]) -> list[dict]:
    errores, out = [], []
    for n, f in enumerate(filas, 2):
        r = dict(zip(enc, f))
        if not r["referencia"]:
            errores.append(f"Fila {n}: falta la referencia")
        if not all(re.fullmatch(r"\d{1,12}", r[c]) for c in ("ov", "ofc")):
            errores.append(f"Fila {n}: ov y ofc deben ser números")
        out.append({"referencia": r["referencia"].upper(), "proveedor": proveedor(r.get("proveedor")) or "*", "ov": r["ov"], "ofc": r["ofc"],
                    "pais": r.get("pais", "").upper() or None})
    _fallar(errores)
    return out


def interpretar(nombre: str, datos: bytes, pesos: dict | None = None) -> dict:
    """{"tipo", "resumen", ...}. Lanza ValueError con un mensaje para la persona si el archivo no sirve."""
    ext = nombre.lower().rsplit(".", 1)[-1]
    if ext == "json" and nombre.lower().startswith(facturas.PREFIJO):
        return facturas.interpretar(nombre, datos)
    if ext == "json" and nombre.lower().startswith(booking.PREFIJO):
        return booking.interpretar(datos, pesos)
    if ext in salidas.EXTENSIONES:
        r = salidas.de_estatus(nombre, datos)
        return {"tipo": "estatus", **r}
    if ext not in ("xlsx", "csv"):
        raise ValueError("Solo se leen archivos .xlsx o .csv, y los correos de estatus (.msg, .eml, .htm o .mht)."
                         + (" Ábralo en Excel y guárdelo como .xlsx." if ext == "xls" else ""))
    p = plano(nombre)
    tabla = None
    if ext == "xlsx" and not datos.startswith(b"PK"):
        raise ValueError("El archivo no es un Excel .xlsx válido.")
    if ext == "xlsx":
        if re.match(r"^\d{1,2}\s+[A-Z]", p):
            r = correo.de_armado(nombre, datos)
            a = r["armado"]
            return {"tipo": "armado", "pesos": r["pesos"], "documentos": r["documentos"], "armado": a,
                    "avisos": [] if a["con_factura"] == a["camiones"] else
                              [f"{a['camiones'] - a['con_factura']} de {a['camiones']} camiones sin factura: cargue la versión facturada del armado"],
                    "resumen": f"{len(r['pesos'])} SKU con peso real, OV y OFC de {len(r['documentos'])} repedido/marca, "
                               f"{a['con_factura']} de {a['camiones']} camiones con factura"}
        tabla = _tabla(nombre, datos)
        if re.match(r"^RE-?\s?PEDIDO", p) or any(plano(c) == "CODIGO ARTICULO" for f in tabla[:15] for c in f):
            r = correo.de_repedido(nombre, datos, pesos)
            return {"tipo": "repedido", "tarimas": r["tarimas"], "fuente": r["fuente"], "semana": semana_de(r["disponible"]),
                    "avisos": r["avisos"] + ([f"{r['tarimas_sin_peso_real']} tarimas usan el peso del repedido, sin confirmar con un armado"] if r["sin_peso_real"] else []),
                    "resumen": f"{len(r['tarimas'])} tarimas {r['destino']}, corte {r['corte'][8:]}/{r['corte'][5:7]}, {r['urgentes']} urgentes"}
    tabla = tabla or _tabla(nombre, datos)
    if len(tabla) < 2:
        raise ValueError("El archivo no tiene filas de datos.")
    enc = [plano(h).lower().replace(" ", "_") if not fecha(h) else h for h in tabla[0]]
    filas = [f + [""] * (len(enc) - len(f)) for f in tabla[1:]]
    if backlog.COLUMNAS <= set(enc):
        r = backlog.leer([dict(zip(enc, f)) for f in filas], pesos)
        ts = [t for c in r["cargas"] for t in c["tarimas"]]
        return {"tipo": "backlog", **r, "resumen": f"órdenes abiertas del BI, corte {r['corte'][8:]}/{r['corte'][5:7]}: {len(ts)} tarimas en {len(r['cargas'])} repedidos, "
                                                   f"{sum(t['urgente'] for t in ts)} urgentes, y OV y OFC de {len(r['documentos'])} repedido/marca"}
    if "tarima_id" in enc:
        ts = _tarimas([dict(zip(enc, f)) for f in filas])
        base = re.sub(r"\.\w+$", "", nombre)
        return {"tipo": "tarimas", "tarimas": ts, "fuente": f"archivo {base}", "semana": semana_de(max(t["disponible"] for t in ts)),
                "avisos": [], "resumen": f"{len(ts)} tarimas"}
    fl = _flota(enc, filas)
    if fl is not None:
        if not fl:
            raise ValueError("La tabla de flota no tiene unidades.")
        return {"tipo": "flota", "filas": fl, "resumen": f"flota: {len(fl)} dato(s) de {len({x['transportista'] for x in fl})} transportista(s)"}
    if {"fecha", "plataformas"} <= set(enc):
        return {"tipo": "cupos", "filas": _cupos(enc, filas), "resumen": f"cupo de {len(filas)} día(s)"}
    if {"referencia", "ov", "ofc"} <= set(enc):
        return {"tipo": "documentos", "filas": _documentos(enc, filas), "resumen": f"OV y OFC de {len(filas)} repedido/marca"}
    if ext == "xlsx" and unidades.leer_excel(datos):
        raise ValueError("Trae pilotos y placas: súbalo en la pestaña Pedido de flota, dentro del pedido de ese transportista.")
    raise ValueError("No se reconoce el archivo. Vea los formatos en la carpeta _plantillas.")
