"""Qué camiones ya salieron. Lee el correo «Estatus de unidades» del predio guardado como archivo, y arma las filas del armado
que se guardan con su factura. No guarda nada: eso lo hace tools/local (pamex.desp_guardar_estatus y desp_guardar_armado).

Formatos del correo de estatus:
  .eml / .mht   el correo completo (Outlook en la web: Descargar; o «Guardar como» MHT)
  .htm / .html  Outlook: Archivo › Guardar como › HTML. La hora sale del encabezado («Enviado el: martes, 16 de diciembre…»)
  .msg          arrastrar el correo de Outlook a la carpeta. Necesita la librería extract-msg (requirements-local.txt)
  .json         el mensaje tal como lo da Microsoft Graph (receivedDateTime, subject, body)
"""
from __future__ import annotations

import email
import email.policy
import email.utils
import json
import re
from datetime import datetime, timedelta, timezone

from .correo import html_a_texto, leer_estatus
from .unidades import plano

GT = timezone(timedelta(hours=-6))
MESES = {m: i for i, m in enumerate(["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE",
                                     "NOVIEMBRE", "DICIEMBRE"], 1)} | {"SETIEMBRE": 9}
MONTHS = {m: i for i, m in enumerate(["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER",
                                      "NOVEMBER", "DECEMBER"], 1)}
EXTENSIONES = ("eml", "mht", "mhtml", "htm", "html", "json", "msg")
_ENVIADO = re.compile(r"^\s*(?:ENVIADO EL|ENVIADO|FECHA|SENT|DATE)\s*:\s*(.+)$", re.M)
_ASUNTO = re.compile(r"^\s*(?:ASUNTO|SUBJECT)\s*:\s*(.+)$", re.M | re.I)


def facturas(texto) -> list[str]:
    """'10003, 10004' → ['10003', '10004']. Igual que la vista v_desp_factura: números de 3 a 12 dígitos."""
    return list(dict.fromkeys(re.findall(r"\d{3,12}", str(texto or ""))))


def _hora_texto(s: str) -> datetime | None:
    """'martes, 16 de diciembre de 2026 18:05' · 'Tuesday, December 16, 2026 6:05 PM' · '16/12/2026 18:05' → hora de Guatemala."""
    t = plano(s)
    h = re.search(r"(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]\.?\s?M\.?)?", t)
    hh, mm = (int(h[1]), int(h[2])) if h else (0, 0)
    if h and h[3]:
        hh = hh % 12 + (12 if h[3].startswith("P") else 0)
    if m := re.search(r"(\d{1,2}) DE ([A-Z]+) DE (\d{4})", t):
        d, mes, a = int(m[1]), MESES.get(m[2]), int(m[3])
    elif m := re.search(r"([A-Z]+) (\d{1,2}),? (\d{4})", t):
        d, mes, a = int(m[2]), MONTHS.get(m[1]), int(m[3])
    elif m := re.search(r"(\d{1,2})/(\d{1,2})/(\d{4})", t):
        d, mes, a = int(m[1]), int(m[2]), int(m[3])
    else:
        return None
    try:
        return datetime(a, mes, d, hh, mm, tzinfo=GT) if mes else None
    except ValueError:
        return None


def _decodificar(datos: bytes) -> str:
    m = re.search(rb"charset=[\"']?([\w-]+)", datos[:3000], re.I)
    for cod in ([m[1].decode("ascii", "ignore")] if m else []) + ["utf-8", "cp1252"]:
        try:
            return datos.decode(cod)
        except (UnicodeDecodeError, LookupError):
            continue
    return datos.decode("utf-8", "replace")


def leer_correo(nombre: str, datos: bytes) -> dict:
    """{"recibido": ISO con zona, "asunto", "html"}. ValueError con un mensaje para la persona si no se puede."""
    ext = nombre.lower().rsplit(".", 1)[-1]
    if ext == "json":
        try:
            m = json.loads(datos.decode("utf-8-sig"))
            cuando = datetime.fromisoformat(m["receivedDateTime"].replace("Z", "+00:00"))
            return {"recibido": cuando.astimezone(GT).isoformat(), "asunto": m.get("subject") or "", "html": (m.get("body") or {}).get("content") or ""}
        except (ValueError, KeyError, TypeError, AttributeError):
            raise ValueError("El .json no es un correo de Microsoft Graph (receivedDateTime, subject, body).") from None
    if ext == "msg":
        return _leer_msg(datos)
    if ext in ("eml", "mht", "mhtml"):
        m = email.message_from_bytes(datos, policy=email.policy.default)
        parte = m.get_body(preferencelist=("html", "plain"))
        html = parte.get_content() if parte else ""
        cuando = None
        if m["date"]:
            try:
                cuando = email.utils.parsedate_to_datetime(str(m["date"]))
            except (TypeError, ValueError):
                cuando = None
        if cuando is None:
            v = _ENVIADO.search("\n".join(plano(x) for x in html_a_texto(html).splitlines())) if html else None
            cuando = _hora_texto(v[1]) if v else None
        if cuando is None:
            raise ValueError("El correo no trae su fecha (encabezado Date).")
        if cuando.tzinfo is None:
            cuando = cuando.replace(tzinfo=GT)
        return {"recibido": cuando.astimezone(GT).isoformat(), "asunto": str(m["subject"] or ""), "html": html}
    html = _decodificar(datos)
    texto = html_a_texto(html)
    v = _ENVIADO.search("\n".join(plano(x) for x in texto.splitlines()))       # el primero es el del correo; los demás, del hilo citado
    cuando = _hora_texto(v[1]) if v else None
    if cuando is None:
        raise ValueError("No se encuentra cuándo llegó el correo. En Outlook use Archivo › Guardar como › HTML, que guarda el encabezado "
                         "(«Enviado el: …»), o descárguelo como .eml.")
    a = _ASUNTO.search("\n".join(x.strip() for x in texto.splitlines()))
    titulo = re.search(r"<title>(.*?)</title>", html, re.I | re.S)
    return {"recibido": cuando.isoformat(), "asunto": (a[1] if a else titulo[1] if titulo else "").strip(), "html": html}


def _leer_msg(datos: bytes) -> dict:
    try:
        import extract_msg
    except ImportError:
        raise ValueError("Para leer correos .msg falta instalar extract-msg (pip install -r requirements-local.txt). "
                         "Mientras, en Outlook use Archivo › Guardar como › HTML.") from None
    try:
        m = extract_msg.openMsg(datos)
    except Exception:  # noqa: BLE001 — cualquier archivo que no sea un .msg de Outlook
        raise ValueError("El archivo .msg no es un correo de Outlook que se pueda leer.") from None
    try:
        html = m.htmlBody or b""
        html = html.decode("utf-8", "replace") if isinstance(html, bytes) else str(html)
        if not html.strip():
            html = "<pre>" + (m.body or "") + "</pre>"
        cuando = m.receivedTime or m.date
        if cuando is None:
            raise ValueError("El correo .msg no trae su fecha.")
        if cuando.tzinfo is None:
            cuando = cuando.replace(tzinfo=GT)
        return {"recibido": cuando.astimezone(GT).isoformat(), "asunto": str(m.subject or ""), "html": html}
    finally:
        m.close()


def de_estatus(nombre: str, datos: bytes) -> dict:
    """Correo de estatus del predio → filas por camión, con la factura como lista."""
    c = leer_correo(nombre, datos)
    filas = leer_estatus(c["html"])
    if not filas:
        raise ValueError("El correo no trae la tabla de estatus del predio (columnas CABEZAL, FACTURA GB, UBICACIÓN…).")
    fs = {f for r in filas for f in facturas(r.get("factura"))}
    desp = sum(1 for r in filas if "DESPACHADO" in plano(r.get("ubicacion")))
    return {"recibido": c["recibido"], "asunto": c["asunto"], "filas": filas, "facturas": len(fs),
            "resumen": f"estatus del {c['recibido'][8:10]}/{c['recibido'][5:7]} {c['recibido'][11:16]}: {len(filas)} camiones, "
                       f"{len(fs)} facturas, {desp} despachados"}


def filas_armado(df) -> list[dict]:
    """Una fila por tarima, en el orden del archivo, para pamex.desp_guardar_armado."""
    def v(x):
        return None if x is None or (isinstance(x, float) and x != x) else x
    return [{"camion": int(r.camion), "factura": v(r.factura), "tarima_id": r.tarima_id, "referencia": v(r.referencia), "proveedor": v(r.proveedor),
             "codigo": v(r.codigo), "ov": v(r.ov), "ofc": v(r.oferta), "cajas": round(float(r.cajas), 3), "peso_bruto": round(float(r.peso_bruto), 3)}
            for r in df.itertuples(index=False)]
