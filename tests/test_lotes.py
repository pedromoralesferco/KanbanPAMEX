"""Meta del 17/12 (20 cuadros: 12 a 15 de prioridades y el resto de mudanza) y el cuadro como lote. Datos inventados."""
import pandas as pd
import pytest

from motor import correo, entradas, repedido, servicio
from motor import motor as M

DIAS = ["2026-12-14", "2026-12-15"]


def tar(n, tipo="REPEDIDO", pre="T", **k):      # 11 tarimas de 2,000 kg por camión
    return [{"tarima_id": f"{pre}{i}", "codigo": "000001", "proveedor": "M", "peso_bruto": 2000, "cajas": 40, "destino": "HUB", "tipo": tipo,
             "disponible": "2026-12-01", **k} for i in range(n)]


def plan(tarimas, parametros=None, **k):         # con la mudanza encendida
    return servicio.planificar({"dias": DIAS, "tarimas": tarimas, "parametros": {"mudanza_activa": True, **(parametros or {})}, **k})


def test_apagada_el_plan_es_el_mismo_que_sin_mudanza():
    sin = servicio.planificar({"dias": DIAS, "tarimas": tar(400)})
    con = servicio.planificar({"dias": DIAS, "tarimas": tar(400) + tar(400, "MUDANZA", "D")})
    assert con == sin and sin["kpis"]["por_dia"]["2026-12-14"] == {"prioridad": 15, "mudanza": 0, "cupo": 15}
    assert sin["cupos"]["total"] == {d: 15 for d in DIAS} and "libres" not in sin["log"][0]
    with pytest.raises(servicio.ErrorEntrada, match="apagada"):
        servicio.planificar({"dias": DIAS, "tarimas": tar(4, "MUDANZA")})
    with pytest.raises(servicio.ErrorEntrada, match="apagada"):
        servicio.imprevisto({"plan": sin["plan"], "dias": DIAS, "dia": DIAS[0], "nuevas": tar(1, "MUDANZA", "N")})


def test_segundo_operador_suma_solo_para_mudanza():
    r = plan(tar(400) + tar(400, "MUDANZA", "D"), {"cupo_mudanza_operador2": 4, "tope_semanal": 20})
    assert r["kpis"]["por_dia"] == {DIAS[0]: {"prioridad": 15, "mudanza": 9, "cupo": 24}, DIAS[1]: {"prioridad": 0, "mudanza": 4, "cupo": 24}}
    assert plan(tar(400), {"cupo_mudanza_operador2": 4})["kpis"]["por_dia"][DIAS[0]]["prioridad"] == 15
    assert plan(tar(22, "MUDANZA"), {"cupo_mudanza_operador2": 4}, cupo_total={d: 0 for d in DIAS})["kpis"]["plataformas"] == 0      # día sin despacho


def test_la_mudanza_se_ordena_por_antiguedad():
    v = tar(1, "MUDANZA", "V", disponible="2026-01-05", familia="DESCONTINUADO") + tar(1, "MUDANZA", "N", disponible="2026-11-05", familia="LINEA", adu=50)
    o = M.ordenar(servicio._tarimas(list(reversed(v))), M.Parametros(), hoy="2026-12-14")
    assert list(o.tarima_id) == ["V0", "N0"] and not o.atrasado.any()


def test_la_meta_se_reparte_entre_prioridades_y_mudanza():
    k = plan(tar(400) + tar(400, "MUDANZA", "D"))["kpis"]
    assert k["por_dia"] == {d: {"prioridad": 15, "mudanza": 5, "cupo": 20} for d in DIAS}
    assert (k["cuadros_prioridad"], k["cuadros_mudanza"], k["plataformas"]) == (30, 10, 40)


def test_la_mudanza_usa_lo_que_dejan_las_prioridades_pero_no_al_reves():
    assert plan(tar(88) + tar(400, "MUDANZA", "D"))["kpis"]["por_dia"]["2026-12-14"] == {"prioridad": 8, "mudanza": 12, "cupo": 20}
    r = plan(tar(400))
    assert r["kpis"]["por_dia"]["2026-12-14"] == {"prioridad": 15, "mudanza": 0, "cupo": 20}
    assert "5 cuadro/s libres" in r["log"][0]
    assert plan(tar(400), {"prioridades_max": None})["kpis"]["por_dia"]["2026-12-14"]["prioridad"] == 20


def test_con_menos_cupo_primero_van_las_prioridades():
    k = plan(tar(400) + tar(400, "MUDANZA", "D"), cupo_total={"2026-12-14": 12, "2026-12-15": 17})["kpis"]["por_dia"]
    assert [(k[d]["prioridad"], k[d]["mudanza"]) for d in DIAS] == [(12, 0), (15, 2)]


def test_las_directas_cuentan_como_prioridad():
    k = plan(tar(400) + tar(400, "MUDANZA", "D") + tar(11, "DIRECTA", "E", destino="OBRA", fecha_compromiso="2026-12-14"))["kpis"]["por_dia"]
    assert k["2026-12-14"] == {"prioridad": 15, "mudanza": 5, "cupo": 20}


def test_la_mudanza_va_en_su_propio_cuadro():
    r = plan(tar(5) + tar(5, "MUDANZA", "D"))
    grupos = {}
    for t in r["plan"]:
        grupos.setdefault(t["camion_plan"], set()).add(t["tipo"])
    assert grupos == {1: {"REPEDIDO"}, M.MUDANZA_DESDE + 1: {"MUDANZA"}}


def test_imprevisto_no_toca_la_mudanza():
    r = plan(tar(165) + tar(55, "MUDANZA", "D"))                          # el lunes queda lleno: 15 + 5
    antes = {t["tarima_id"]: (t["fecha_plan"], t["camion_plan"]) for t in r["plan"] if t["tipo"] == "MUDANZA"}
    base = {"plan": r["plan"], "dias": DIAS, "dia": "2026-12-14", "parametros": {"mudanza_activa": True}}
    x = servicio.imprevisto({**base, "nuevas": tar(1, pre="N", urgente=1)})
    assert {t["tarima_id"]: (t["fecha_plan"], t["camion_plan"]) for t in x["plan"] if t["tipo"] == "MUDANZA"} == antes
    nueva = next(t for t in x["plan"] if t["tarima_id"] == "N0")
    assert nueva["fecha_plan"] == "2026-12-14" and nueva["camion_plan"] <= 15
    assert x["kpis"]["por_dia"]["2026-12-14"] == {"prioridad": 15, "mudanza": 5, "cupo": 20}
    m = servicio.imprevisto({**base, "dia": "2026-12-15", "nuevas": tar(1, "MUDANZA", "N")})
    assert next(t for t in m["plan"] if t["tarima_id"] == "N0")["camion_plan"] == M.MUDANZA_DESDE + 1
    with pytest.raises(servicio.ErrorEntrada, match="por separado"):
        servicio.imprevisto({**base, "nuevas": tar(1, pre="N") + tar(1, "MUDANZA", "O")})


def test_cajas_enteras_por_tarima():
    assert repedido._repartir(100, 3) == [34, 33, 33] and repedido._repartir(360, 9) == [40] * 9
    assert sum(repedido._repartir(10.5, 3)) == 10.5


def test_documentos_del_armado():
    f = lambda ref, prov, ov, of, dest="HUB": {"referencia": ref, "proveedor": prov, "ov": ov, "oferta": of, "destino": dest}
    df = pd.DataFrame([f("GT 01-12", "A", "2001", "7001"), f("GT 01-12", "A", "2001", "7001"), f("GT 01-12", "B", "2002", "7002"),
                       f("BOOK 01-12", "A", "4001", "701"), f("BOOK 01-12", "A", "4002", "702"),       # varias OV: se guardan por OV
                       f("OTRO", "A", "XX", "703"), f(None, "A", "4003", "704", "OBRA"), f(None, "A", "4005", "1", "OBRA"), f(None, "A", "4005", "2", "OBRA")])
    assert correo._documentos(df) == [{"referencia": "GT 01-12", "proveedor": "A", "ov": "2001", "ofc": "7001", "pais": "GT"},
                                      {"referencia": "GT 01-12", "proveedor": "B", "ov": "2002", "ofc": "7002", "pais": "GT"},
                                      {"referencia": "OV 4001", "proveedor": "*", "ov": "4001", "ofc": "701", "pais": "GT"},
                                      {"referencia": "OV 4002", "proveedor": "*", "ov": "4002", "ofc": "702", "pais": "GT"},
                                      {"referencia": "OV 4003", "proveedor": "*", "ov": "4003", "ofc": "704", "pais": None}]


def test_archivo_de_documentos():
    r = entradas.interpretar("documentos.csv", b"referencia;proveedor;ov;ofc\ngt 14-12;;2001;7001\n")
    assert r["tipo"] == "documentos" and r["filas"] == [{"referencia": "GT 14-12", "proveedor": "*", "ov": "2001", "ofc": "7001", "pais": None}]
    with pytest.raises(ValueError, match="deben ser n"):
        entradas.interpretar("documentos.csv", b"referencia;proveedor;ov;ofc\nGT 14-12;A;XX;7001\n")
