"""Pruebas del motor con datos inventados (no dependen de archivos reales)."""
import pandas as pd
import pytest

from motor import motor as M
from motor import servicio as S

DIAS = ["2026-12-07", "2026-12-08", "2026-12-09"]


def tarima(i, prov="LAMOSA", kg=1500.0, destino="HUB", dia="2026-12-07", **kw):
    return {"tarima_id": f"T{i}", "codigo": f"{100000 + i % 7}", "proveedor": prov, "peso_bruto": kg,
            "destino": destino, "disponible": dia, "ov": "OV1", "cajas": 50, "referencia": "GT 05-12", **kw}


def payload(tarimas, cupos=None, **kw):
    return {"dias": DIAS, "cupos": cupos or {"HUB": {d: 2 for d in DIAS}, "TOTO": {d: 1 for d in DIAS}},
            "tarimas": tarimas, **kw}


def test_peso_y_tarimas_por_camion():
    r = S.planificar(payload([tarima(i) for i in range(40)]))
    for c in r["camiones"]:
        assert c["kg"] <= 23_500
        assert c["n"] <= 21


def test_respeta_cupo_y_deja_sin_cupo():
    # 3 días x 1 camión x ~15 tarimas de 1,500 kg: no caben 60 tarimas
    r = S.planificar(payload([tarima(i) for i in range(60)], cupos={"HUB": {d: 1 for d in DIAS}}))
    por_dia = pd.DataFrame(r["camiones"]).groupby("fecha_plan").size()
    assert (por_dia <= 1).all()
    assert r["kpis"]["sin_cupo"] > 0


def test_nunca_mezcla_destinos():
    ts = [tarima(i) for i in range(10)] + [tarima(100 + i, destino="TOTO") for i in range(10)]
    plan = pd.DataFrame(S.planificar(payload(ts))["plan"])
    assert (plan.groupby(["fecha_plan", "destino", "camion_plan"]).destino.nunique() == 1).all()
    assert set(plan[plan.tarima_id.str.startswith("T10")].destino) == {"TOTO"}


def test_urgente_sale_antes_que_repedido():
    rep = [tarima(i, urgente=0) for i in range(30)]
    urg = [tarima(100 + i, urgente=1, crit=1) for i in range(5)]
    plan = pd.DataFrame(S.planificar(payload(rep + urg, cupos={"HUB": {d: 1 for d in DIAS}}))["plan"])
    assert (plan[plan.tarima_id.isin([t["tarima_id"] for t in urg])].fecha_plan == DIAS[0]).all()


def test_sin_dato_de_repedido_no_es_urgente():
    p = M.Parametros()
    assert M.clase_tarima(pd.Series({"urgente": float("nan")}), p) == "REPEDIDO"
    assert M.clase_tarima(pd.Series({"urgente": None}), p) == "REPEDIDO"
    assert M.clase_tarima(pd.Series({"urgente": 1}), p) == "URGENTE"
    assert M.clase_tarima(pd.Series({"urgente": 1, "familia": "DESCONTINUADO"}), p) == "URGENTE"   # regla 13
    viejo = M.Parametros(excluir_descontinuado_de_urgente=True)                                    # validación 08/12
    assert M.clase_tarima(pd.Series({"urgente": 1, "familia": "DESCONTINUADO"}), viejo) == "REPEDIDO"
    assert M.clase_tarima(pd.Series({"tipo": "BOOKING", "urgente": 0}), p) == "BOOKING"


def test_directa_sale_en_su_fecha_y_no_usa_cupo():
    ts = [tarima(i) for i in range(5)] + [tarima(50 + i, destino="CLIENTE1", tipo="DIRECTA",
                                                  fecha_compromiso="2026-12-08") for i in range(3)]
    r = S.planificar(payload(ts, cupos={"HUB": {d: 1 for d in DIAS}}))
    plan = pd.DataFrame(r["plan"])
    d = plan[plan.clase == "DIRECTA"]
    assert len(d) == 3 and (d.fecha_plan == "2026-12-08").all()
    assert r["kpis"]["directas_tarimas"] == 3


def test_max_marcas_uno_no_mezcla():
    ts = [tarima(i, prov="LAMOSA", kg=900) for i in range(6)] + [tarima(50 + i, prov="DALTILE", kg=900) for i in range(6)]
    r = S.planificar(payload(ts, parametros={"max_marcas": 1}))
    assert all(c["pv"] == 1 for c in r["camiones"])


def test_imprevisto_entra_con_holgura():
    base = S.planificar(payload([tarima(i) for i in range(10)]))
    r = S.imprevisto({"plan": base["plan"], "dias": DIAS, "dia": DIAS[0],
                      "nuevas": [tarima(900, urgente=1, crit=1)], "cupos": payload([])["cupos"]})
    plan = pd.DataFrame(r["plan"])
    fila = plan[plan.tarima_id == "T900"].iloc[0]
    assert fila.fecha_plan == DIAS[0] and fila.movido == "IMPREVISTO"
    assert any("holgura" in l for l in r["log"])


def test_imprevisto_baja_lo_menos_importante():
    # un camión lleno con repedido: el urgente que llega desplaza repedido al día siguiente
    lleno = [tarima(i, kg=1500, urgente=0) for i in range(15)]                 # 22,500 kg
    base = S.planificar(payload(lleno, cupos={"HUB": {d: 1 for d in DIAS}}))
    r = S.imprevisto({"plan": base["plan"], "dias": DIAS, "dia": DIAS[0], "cupos": {"HUB": {d: 1 for d in DIAS}},
                      "nuevas": [tarima(900, kg=1500, urgente=1, crit=1)]})
    plan = pd.DataFrame(r["plan"])
    assert plan[plan.tarima_id == "T900"].fecha_plan.iloc[0] == DIAS[0]
    assert (plan.movido == "DESPLAZADO").sum() >= 1
    assert plan[plan.fecha_plan == DIAS[0]].peso_bruto.sum() <= 23_500


def test_imprevisto_respeta_dia_congelado():
    base = S.planificar(payload([tarima(i) for i in range(5)]))
    # 07/12 a las 17:00: el 08/12 ya se costeó (corte 07/12 16:00), entra al 09/12
    r = S.imprevisto({"plan": base["plan"], "dias": DIAS, "ahora": "2026-12-07T17:00",
                      "nuevas": [tarima(900)], "cupos": payload([])["cupos"]})
    assert r["dia"] == "2026-12-09"


@pytest.mark.parametrize("cambio,mensaje", [
    (lambda t: t.pop("peso_bruto"), "Faltan columnas"),
    (lambda t: t.update(peso_bruto=0), "peso_bruto"),
    (lambda t: t.update(tipo="OTRO"), "Tipo de tarima"),
    (lambda t: t.update(destino="SV"), "Falta el cupo"),
])
def test_validacion_de_entrada(cambio, mensaje):
    t = tarima(1)
    cambio(t)
    with pytest.raises(S.ErrorEntrada, match=mensaje):
        S.planificar(payload([t]))


def test_tarima_repetida():
    with pytest.raises(S.ErrorEntrada, match="repetido"):
        S.planificar(payload([tarima(1), tarima(1)]))


def test_parametro_desconocido():
    with pytest.raises(S.ErrorEntrada, match="desconocidos"):
        S.planificar(payload([tarima(1)], parametros={"peso": 1}))
