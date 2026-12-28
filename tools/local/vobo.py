"""Botón «Pedir VOBO para facturación» (solo en esta computadora): arma el Excel de la hoja de ruta y abre el borrador en Outlook.

El borrador no se envía solo: una persona lo revisa y lo envía. El lector del buzón ve después el correo en los enviados
y marca la hoja de ruta como «VOBO pedido» (marcar_enviados).
"""
from __future__ import annotations

import json
import os
import re
import tempfile

from motor import vobo
from tools.local import outlook


def pedir(b, plan_id: int, fecha: str, destino: str, transportista: str, buzon: str, carpeta: str, correr=outlook._powershell) -> dict:
    """b: corredor.Base con la sesión de quien pide (así se respetan los permisos)."""
    filtro = {"plan_id": f"eq.{int(plan_id)}", "fecha_plan": f"eq.{fecha}", "destino": f"eq.{destino}"}
    plan = b.leer("desp_plan", id=f"eq.{int(plan_id)}")
    if not plan:
        raise ValueError("No existe el plan.")
    if plan[0].get("estado") != "confirmado":
        raise ValueError("Primero confirme el plan: el VOBO se pide con el plan que se va a despachar.")
    lineas = b.leer("v_desp_lote", plan_id=f"eq.{int(plan_id)}", fecha=f"eq.{fecha}", destino=f"eq.{destino}")
    docs = {(l["fecha"], l["destino"], int(l["camion"]), l["itemcode"]): (l["ov_gb"], l["ofc_destino"]) for l in lineas}
    g = next((x for x in vobo.grupos(b.leer("desp_plan_tarima", **filtro), docs) if (x["transportista"] or "") == transportista.upper()), None)
    if not g:
        raise ValueError("Esa hoja de ruta ya no está en el plan.")
    if not g["transportista"] or g["transportista"] == "POR ASIGNAR":
        raise ValueError("La hoja de ruta no tiene transportista.")
    os.makedirs(carpeta, exist_ok=True)
    archivo = os.path.join(carpeta, g["nombre"] + ".xlsx")
    with open(archivo, "wb") as f:
        f.write(vobo.excel(g))
    with tempfile.TemporaryDirectory(prefix="pamex_vobo_") as tmp:
        pedido, salida = os.path.join(tmp, "pedido.json"), os.path.join(tmp, "salida.json")
        with open(pedido, "w", encoding="utf-8") as f:
            json.dump({"asunto": g["nombre"], "html": vobo.cuerpo(g), "adjunto": archivo,
                       "patron": rf"^\s*\d{{1,2}}\s+{re.escape(g['transportista'])}\s+{re.escape(g['destino'])}\b"}, f, ensure_ascii=False)
        correr(["-Modo", "borrador", "-Buzon", buzon, "-Pedido", pedido, "-Salida", salida])
        with open(salida, encoding="utf-8-sig") as f:
            r = json.load(f)
    b.rpc("desp_vobo_borrador", p_fecha=fecha, p_transportista=g["transportista"], p_destino=destino, p_plan_id=int(plan_id),
          p_camiones=[c["camion"] for c in g["camiones"]], p_tarimas=g["tarimas"], p_asunto=g["nombre"], p_archivo=os.path.basename(archivo))
    avisos = []
    if not r.get("referencia"):
        avisos.append(f"No encontré un VOBO anterior de {g['transportista']} a {destino}: agregue los destinatarios y la seguridad.")
    if g["falta"]:
        avisos.append("Faltan " + " y ".join(g["falta"]) + " en algunas tarimas: complételas en el Excel o en «OV y OFC por repedido».")
    return {"asunto": g["nombre"], "destinatarios": r.get("destinatarios", 0), "copiado_de": r.get("referencia"), "avisos": avisos}


def marcar_enviados(b, buzon: str, correos: list[dict]) -> int:
    """Marca «VOBO pedido» con los correos originales que salieron del buzón («5 LOPEZ HUB LUNES 21-12»). Si el original no
    está a la vista (Outlook todavía no baja los enviados), basta una respuesta del hilo: con la hora de la primera."""
    originales, respuestas = {}, {}
    for m in correos:
        asunto = (m.get("asunto") or "").strip()
        k = vobo.de_asunto(asunto) if (m.get("remitente") or "").lower() == buzon.lower() else None
        if k:
            originales[k] = max(originales.get(k, ("", "")), (m["recibido"], asunto))
            continue
        k = vobo.de_asunto(asunto, respuestas=True)
        if k:
            respuestas[k] = min(respuestas.get(k, ("9", "")), (m["recibido"], asunto))
    for k, (cuando, asunto) in {**respuestas, **originales}.items():
        b.rpc("desp_vobo_enviado", p_transportista=k[0], p_destino=k[1], p_dia=k[2], p_enviado=cuando, p_asunto=asunto)
    return len({**respuestas, **originales})
