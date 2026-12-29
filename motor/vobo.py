"""Pedir el VOBO para facturación desde el plan: el armado en el formato de Importaciones y el texto del correo.

Importaciones manda un correo por transportista, destino y día («5 LOPEZ HUB LUNES 21-12»), con el armado en Excel:
un bloque por camión con sus tarimas. Aquí se arma ese mismo archivo con los cuadros del plan confirmado, para que
motor.armados lo lea igual que uno hecho a mano (y cuando vuelva del buzón con la factura, reemplace a este).

Nada de esto envía correos: la página enseña cómo queda, abre el correo ya escrito (api/vobo.py) o el borrador en Outlook
(tools/local/outlook.ps1), y una persona lo revisa y lo envía.
"""
from __future__ import annotations

import html
import io
import re
from datetime import date, timedelta

DIAS = ["LUNES", "MARTES", "MIERCOLES", "JUEVES", "VIERNES", "SABADO", "DOMINGO"]
NOMBRE_DESTINO = {"HUB": "FERCO HUB ESCUINTLA", "TOTO": "FERCO TOTONICAPAN"}
HOJA = "REPEDIDO "
ENCABEZADOS = {1: "Facts.", 2: "Tarimas", 3: "Cajas", 5: "MT2", 7: "Descripccion", 9: "Peso Bruto", 10: "Peso Neto",
               11: "Proveedor", 12: "OFERTA ", 13: "OV", 14: "CODIGO", 16: "COMENTARIOS POR CAMBIOS"}
NETO = 0.95                                   # como en los armados de Importaciones (y en v_desp_lote)


def llegada(fecha: date) -> date:
    """GT: el día siguiente a la salida; si sale sábado, el lunes."""
    return fecha + timedelta(days=2 if fecha.weekday() == 5 else 1)


def nombre(camiones: int, transportista: str, destino: str, fecha: date) -> str:
    """«5 LOPEZ HUB LUNES 21-12»: el asunto del correo y el nombre del archivo."""
    return f"{camiones} {transportista.upper()} {destino.upper()} {DIAS[fecha.weekday()]} {fecha:%d-%m}"


def grupos(tarimas: list[dict], docs: dict | None = None) -> list[dict]:
    """Hojas de ruta del plan: una por día, destino y transportista, con sus cuadros.

    tarimas: filas de desp_plan_tarima (fecha_plan, destino, camion, datos). docs: (fecha, destino, camion, codigo) →
    (ov, ofc), de v_desp_lote, para lo que el repedido no trae."""
    docs = docs or {}
    g = {}
    for t in tarimas:
        d = t.get("datos") or {}
        if t.get("camion") is None or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(t.get("fecha_plan") or "")):
            continue
        tr = (d.get("transportista") or "").strip().upper() or None
        k = (t["fecha_plan"], t["destino"], tr)
        ov, ofc = docs.get((t["fecha_plan"], t["destino"], int(t["camion"]), d.get("codigo")), (None, None))
        g.setdefault(k, {}).setdefault(int(t["camion"]), []).append({
            "tarima_id": t["tarima_id"], "cajas": float(d.get("cajas") or 0), "m2": float(d.get("m2") or 0),
            "peso_bruto": float(d.get("peso_bruto") or 0), "descripcion": d.get("descripcion") or "",
            "proveedor": (d.get("proveedor") or "").upper(), "codigo": d.get("codigo") or "",
            "referencia": d.get("referencia") or ("MUDANZA" if t.get("clase") == "MUDANZA" else ""),
            "ov": ov or (d.get("ov") or "").strip() or None, "ofc": ofc or (str(d.get("ofc") or "").strip() or None)})
    out = []
    for (f, dest, tr), cams in sorted(g.items(), key=lambda x: (x[0][0], x[0][1], x[0][2] or "")):
        fecha = date.fromisoformat(f)
        cs = [{"camion": c, "tarimas": sorted(ts, key=lambda x: (x["proveedor"], x["codigo"], x["tarima_id"]))} for c, ts in sorted(cams.items())]
        falta = sorted({x for c in cs for t in c["tarimas"] for x, v in (("OV", t["ov"]), ("OFC", t["ofc"])) if not v})
        out.append({"fecha": f, "destino": dest, "transportista": tr, "camiones": cs, "nombre": nombre(len(cs), tr or "POR ASIGNAR", dest, fecha),
                    "tarimas": sum(len(c["tarimas"]) for c in cs), "falta": falta})
    return out


def hoja(b, plan_id: int, fecha: str, destino: str, transportista: str) -> dict:
    """La hoja de ruta de un plan confirmado, o ValueError con el motivo. b: Base con la sesión de quien pide (así se respetan los permisos)."""
    filtro = {"plan_id": f"eq.{int(plan_id)}", "fecha_plan": f"eq.{fecha}", "destino": f"eq.{destino}"}
    plan = b.leer("desp_plan", id=f"eq.{int(plan_id)}")
    if not plan:
        raise ValueError("No existe el plan.")
    if plan[0].get("estado") != "confirmado":
        raise ValueError("Primero confirme el plan: el VOBO se pide con el plan que se va a despachar.")
    lineas = b.leer("v_desp_lote", plan_id=f"eq.{int(plan_id)}", fecha=f"eq.{fecha}", destino=f"eq.{destino}")
    docs = {(l["fecha"], l["destino"], int(l["camion"]), l["itemcode"]): (l["ov_gb"], l["ofc_destino"]) for l in lineas}
    g = next((x for x in grupos(b.leer("desp_plan_tarima", **filtro), docs) if (x["transportista"] or "") == transportista.upper()), None)
    if not g:
        raise ValueError("Esa hoja de ruta ya no está en el plan.")
    if not g["transportista"] or g["transportista"] == "POR ASIGNAR":
        raise ValueError("La hoja de ruta no tiene transportista.")
    return g


def resumen(g: dict) -> list[dict]:
    """Lo que se ve antes de pedirlo: por camión, una línea por producto y documento."""
    out = []
    for i, c in enumerate(g["camiones"], 1):
        m = {}
        for t in c["tarimas"]:
            k = (t["proveedor"], t["codigo"], t["ov"], t["ofc"], t["referencia"])
            x = m.setdefault(k, {"marca": k[0], "codigo": k[1], "ov": k[2], "ofc": k[3], "referencia": k[4], "descripcion": t["descripcion"],
                                 "tarimas": 0, "cajas": 0.0, "kg": 0.0})
            x["tarimas"] += 1
            x["cajas"] += t["cajas"]
            x["kg"] += t["peso_bruto"]
        ls = [{**x, "cajas": round(x["cajas"], 2), "kg": round(x["kg"], 1)} for x in m.values()]
        out.append({"camion": i, "cuadro": c["camion"], "tarimas": len(c["tarimas"]), "kg": round(sum(x["kg"] for x in ls), 1), "lineas": ls})
    return out


def referencia(correos: list[dict], buzon: str, transportista: str, destino: str) -> dict | None:
    """El último VOBO de ese transportista y destino, para copiar a quién va. Si el original no está, la respuesta de su hilo que va a más gente."""
    de = buzon.lower()
    mios = [m for m in correos if m["remitente"] == de and (de_asunto(m["asunto"]) or ())[:2] == (transportista.upper(), destino.upper())]
    if mios:
        return max(mios, key=lambda m: m["recibido"])
    resp = [m for m in correos if (de_asunto(m["asunto"], True) or ())[:2] == (transportista.upper(), destino.upper())]
    return max(resp, key=lambda m: (len(m["para"]) + len(m["cc"]), m["recibido"])) if resp else None


def a_quien(m: dict, buzon: str) -> tuple[list[str], list[str]]:
    """(para, cc) sin repetir y sin el propio buzón. En una respuesta, quien la escribió va en Para."""
    vistos, out = {buzon.lower(), ""}, ([], [])
    for i, cs in ((0, ([m["remitente"]] if m["remitente"] != buzon.lower() else []) + m["para"]), (1, m["cc"])):
        for c in cs:
            if c.lower() not in vistos:
                vistos.add(c.lower())
                out[i].append(c)
    return out


def _n(s):
    return int(s) if isinstance(s, str) and re.fullmatch(r"\d{1,15}", s) else (s or None)


def excel(g: dict) -> bytes:
    """El armado de una hoja de ruta, con el formato de Importaciones (lo lee motor.armados.leer_armado)."""
    from openpyxl import Workbook
    from openpyxl.styles import Font
    wb = Workbook()
    ws = wb.active
    ws.title = HOJA
    fecha = date.fromisoformat(g["fecha"])
    b = Font(bold=True)
    for col, v in ((8, f"{len(g['camiones'])} {g['transportista']} "), (10, "MX:"), (13, "GT:")):
        ws.cell(1, col, v).font = b
    lle = llegada(fecha)
    for col, v in ((8, g["destino"]), (10, f"{DIAS[fecha.weekday()]} {fecha:%d-%m}"), (12, f"{DIAS[lle.weekday()]} {lle:%d-%m}")):
        ws.cell(2, col, v).font = b
    fila, total = 3, [0, 0.0, 0.0, 0.0]
    for i, c in enumerate(g["camiones"], 1):
        ws.cell(fila, 2, f"CAMION No.  {i}").font = b
        ws.cell(fila, 8, "FACTURA No. ").font = b
        fila += 1
        for col, v in ENCABEZADOS.items():
            ws.cell(fila, col + 1, v).font = b
        fila += 1
        sub = [0, 0.0, 0.0, 0.0]
        for t in c["tarimas"]:
            neto = round(t["peso_bruto"] * NETO, 2)
            m2c = round(t["m2"] / t["cajas"], 4) if t["cajas"] else None
            for col, v in ((1, t["tarima_id"]), (2, 1), (3, t["cajas"]), (4, t["cajas"]), (5, round(t["m2"], 2)), (6, m2c), (7, t["descripcion"]),
                           (8, round(t["peso_bruto"], 2)), (9, round(t["peso_bruto"], 2)), (10, neto), (11, t["proveedor"]), (12, _n(t["ofc"])),
                           (13, _n(t["ov"])), (14, _n(t["codigo"])), (15, t["referencia"])):
                ws.cell(fila, col + 1, v)
            sub = [sub[0] + 1, sub[1] + t["cajas"], sub[2] + t["peso_bruto"], sub[3] + neto]
            fila += 1
        for col, v in ((2, sub[0]), (3, sub[1]), (9, round(sub[2], 2)), (10, round(sub[3], 2))):
            ws.cell(fila, col + 1, v).font = b
        total = [a + x for a, x in zip(total, sub)]
        fila += 2
    for col, v in ((2, total[0]), (3, total[1]), (9, round(total[2], 2)), (10, round(total[3], 2))):
        ws.cell(fila, col + 1, v).font = b
    for col, ancho in ((2, 16), (8, 44), (12, 14), (16, 12)):
        ws.column_dimensions[chr(64 + col)].width = ancho
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _lineas(g: dict, seguridad: str) -> list[tuple[str, str]]:
    fecha = date.fromisoformat(g["fecha"])
    return [("Seguridad:", seguridad), ("Transportista:", f"{len(g['camiones'])} {g['transportista'] or ''}"),
            ("Fecha de carga y despacho bodega CD:", f"{fecha:%d/%m/%Y}"), ("Fecha pago impuestos:", f"{fecha:%d/%m/%Y}"),
            ("FECHA DE ENTREGA:", f"{llegada(fecha):%d/%m/%Y}")]


def texto(g: dict, anterior: str = "", hora: int = 9) -> str:
    """El correo como texto, para abrirlo ya escrito. anterior: el texto del último VOBO, de donde salen el saludo y la seguridad."""
    s = re.search(r"BUEN[OA]S?\s+\S+\s*,\s*([^\r\n,]{1,30}?)\s*\n(?:[^\n]*\n){0,6}?\s*Favor enviar VOBO", anterior, re.I)
    seg = re.search(r"Seguridad:[ \t]*([^\r\n]+)", anterior, re.I)
    saludo = ("BUENOS DIAS," if hora < 12 else "BUENAS TARDES,") + (" " + s.group(1).strip() if s else "")
    return "\n\n".join([saludo, f"Favor enviar VOBO para proceder con facturacion, {NOMBRE_DESTINO.get(g['destino'], g['destino'])}",
                        "\n".join(f"{a} {b}" for a, b in _lineas(g, seg.group(1).strip() if seg else "(completar)")), "¡Gracias!", "Saludos"])


def cuerpo(g: dict) -> str:
    """HTML del correo. {SALUDO} y {SEGURIDAD} los llena outlook.ps1 con el último VOBO de ese transportista y destino."""
    e = html.escape
    lineas = [(a, e(b)) for a, b in _lineas(g, "{SEGURIDAD}")]
    return ('<div style="font-family:Aptos,Calibri,sans-serif;font-size:12pt"><p>{SALUDO}</p>'
            f'<p>Favor enviar VOBO para proceder con facturacion, <b>{e(NOMBRE_DESTINO.get(g["destino"], g["destino"]))}</b></p>'
            + "".join(f"<p><b>{a}</b> <b>{b}</b></p>" for a, b in lineas)
            + "<p><b>¡Gracias!</b></p><p><b>Saludos</b></p></div>")


def de_asunto(asunto: str, respuestas: bool = False) -> tuple[str, str, str] | None:
    """(transportista, destino, dd-mm) de un asunto de VOBO original («5 LOPEZ HUB LUNES 21-12 REVISION URGENTE»); None si es
    respuesta o reenvío, salvo con respuestas=True («RE: 5 LOPEZ HUB LUNES 21-12»)."""
    pre = r"(?:(?:RE|RV|FW|FWD)\s*:\s*)+" if respuestas else ""
    m = re.match(r"^\s*" + pre + r"\d{1,2}\s+([A-Z]+)\s+(HUB|TOTO|TOTONICAPAN)\s+(?:" + "|".join(DIAS) + r"|MIÉRCOLES|SÁBADO)\s+(\d{1,2})-(\d{1,2})\b",
                 (asunto or "").upper())
    if not m:
        return None
    return m.group(1), "TOTO" if m.group(2).startswith("TOTO") else "HUB", f"{int(m.group(3)):02d}-{int(m.group(4)):02d}"
