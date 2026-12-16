"""Genera datos_privados/simulado.json para el modo simulado, desde los armados reales de la S49 (datos_privados/s49/).

  python tools/fixture_simulado.py

Contenido:
  * desp_tarima: tarimas de la S49 (semana 2026-S49).
  * desp_cupo: plataformas por día que usó Importaciones en la S49 (HUB + Toto + directas), como ajuste con causa sobre la meta;
    el sábado 05/12 en 0 porque no se despachó.
  * desp_transportista: los transportistas de los armados, con los destinos que sirvieron y su máximo de unidades en un día.
  * desp_peso: kg por caja de cada SKU según esos armados.
  * desp_tarifa: montos DE PRUEBA (no son las tarifas reales: esas se cargan en Supabase).

También escribe datos_privados/s49_tarimas.csv con el contrato de carga de la pantalla (para probar la carga por CSV).
"""
import json
import os
import sys

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, RAIZ)

from motor import semana  # noqa: E402

DIAS = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
COLS = ["tarima_id", "codigo", "descripcion", "proveedor", "ov", "cajas", "m2", "peso_bruto", "destino", "tipo", "referencia",
        "disponible", "fecha_compromiso", "familia", "adu", "meses", "disp", "crit", "urgente"]

arm = semana.armados_de_carpeta(os.path.join(RAIZ, "datos_privados", "s49"), 2026)
a = semana.entrada(arm, semana.prioridades({}), DIAS, {"BOOK 02-12": "2026-12-02 10:57"})
a = a[COLS].copy()
a["urgente"] = a.urgente.astype("Int64")
a.to_csv(os.path.join(RAIZ, "datos_privados", "s49_tarimas.csv"), sep=";", index=False, encoding="utf-8-sig")
tar = json.loads(a.assign(semana="2026-S49").to_json(orient="records"))

# cupo total por día = camiones reales de Importaciones (HUB + Toto + entregas directas)
cam = arm[["fecha", "archivo", "camion"]].drop_duplicates()
por_dia = cam.groupby("fecha").size().to_dict()
causa = "Validación: mismas plataformas que usó Importaciones en la S49"
cup = [{"fecha": f, "plataformas": int(por_dia.get(f, 0)), "causa": causa, "actualizado_email": "fixture"} for f in DIAS]
cup.append({"fecha": "2026-12-05", "plataformas": 0, "causa": "S49: no se despachó el sábado", "actualizado_email": "fixture"})

# transportistas: destinos que sirvieron y máximo de unidades en un día
trs = []
for nombre, g in arm.groupby("transportista"):
    destinos = sorted({"DIRECTA" if e else d for d, e in zip(g.destino, g.entrega.astype(bool))})
    tope = int(g[["fecha", "archivo", "camion"]].drop_duplicates().groupby("fecha").size().max())
    trs.append({"nombre": nombre, "destinos": destinos, "tope_dia": tope, "activo": True, "nota": "Máximo observado en un día de la S49"})

# tarifas DE PRUEBA (montos inventados, redondos): solo para ver el costeo y el reparto más barato primero
desde = "2026-01-01"
prueba = "monto de prueba"
trf = [{"concepto": "tipo_cambio", "monto": 7.75, "moneda": "GTQ", "vigente_desde": desde, "activo": True, "fuente": prueba},
       {"concepto": "custodio", "proveedor": "Custodio A", "monto": 100, "moneda": "GTQ", "vigente_desde": desde, "activo": True, "fuente": prueba},
       {"concepto": "declaracion", "monto": 100, "moneda": "GTQ", "vigente_desde": desde, "activo": True, "fuente": prueba},
       {"concepto": "despacho_primera", "monto": 100, "moneda": "USD", "vigente_desde": desde, "activo": True, "fuente": prueba},
       {"concepto": "despacho_adicional", "monto": 50, "moneda": "USD", "vigente_desde": desde, "activo": True, "fuente": prueba}]
for i, t in enumerate(trs):
    for d in t["destinos"]:
        if d in ("HUB", "TOTO"):
            trf.append({"concepto": "flete", "destino": d, "transportista": t["nombre"], "monto": (1000 if d == "HUB" else 800) - 10 * i,
                        "moneda": "GTQ", "vigente_desde": desde, "activo": True, "fuente": prueba})

# kg reales por caja de cada SKU, según los armados
d = arm[(arm.cajas > 0) & (arm.peso_bruto > 0) & arm.codigo.notna()]
kg = (d.peso_bruto / d.cajas).groupby(d.codigo).median().round(4)
pesos = [{"codigo": c, "kg_caja": float(v), "fuente": "armados S49"} for c, v in kg.items()]

json.dump({"desp_tarima": tar, "desp_cupo": cup, "desp_transportista": trs, "desp_tarifa": trf, "desp_peso": pesos},
          open(os.path.join(RAIZ, "datos_privados", "simulado.json"), "w", encoding="utf-8"), ensure_ascii=False)
print(len(tar), "tarimas ·", {c["fecha"]: c["plataformas"] for c in cup}, "·", [(t["nombre"], t["destinos"], t["tope_dia"]) for t in trs])
