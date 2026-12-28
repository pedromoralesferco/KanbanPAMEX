"""Con la semana empezada, el motor solo planifica los días que todavía se pueden mover (datos inventados)."""
import pytest

from motor import escenarios, servicio
from tests.test_escenarios import SEM, datos, tarimas

LUN, MAR, MIE, JUE, VIE, SAB = DIAS = escenarios.dias_de(SEM)


def corre(ahora, previos=(), ts=None, **k):
    r = servicio.planificar({"dias": DIAS, "tarimas": ts or tarimas(), "parametros": {"plataformas_default": 3, "tope_semanal": 18},
                             "ahora": ahora, "planes_previos": list(previos), **k})
    return sorted({c["fecha_plan"] for c in r["camiones"]}), r


def test_no_pone_camiones_en_dias_que_ya_pasaron():
    completa, _ = corre(None)
    assert completa[:2] == [LUN, MAR]                                    # sin la hora, como siempre
    dias, r = corre(f"{JUE}T12:50")
    assert dias == [VIE, SAB] and len(r["plan"]) == 60                   # el jueves se cerró el miércoles a las 4 pm; no se pierde nada
    assert r["log"][0] == "Se planifica desde el viernes 18: los días anteriores ya están cerrados"
    assert set(r["cupos"]["total"]) == set(DIAS)


def test_el_dia_se_cierra_a_las_4_del_anterior():
    assert corre(f"{MIE}T15:59")[0][0] == JUE
    assert corre(f"{MIE}T16:00")[0][0] == VIE


def test_hoy_conserva_su_lugar_si_ya_tenia_camiones():
    antes = {"en": f"{MIE}T10:00", "dias": [JUE, VIE]}
    assert corre(f"{JUE}T09:00", [antes])[0][0] == JUE
    tarde = {"en": f"{JUE}T08:00", "dias": [JUE]}                        # hecho cuando el jueves ya estaba cerrado: no cuenta
    assert corre(f"{JUE}T09:00", [tarde])[0][0] == VIE
    assert corre(f"{JUE}T09:00", [{"en": f"{LUN}T08:00", "dias": [LUN, MAR]}])[0][0] == VIE


def test_la_segunda_corrida_del_dia_tampoco_le_quita_camiones_a_hoy():
    d = datos(ahora=f"{JUE}T09:00", planes=[{"creado_en": "2026-12-16T10:00:00-06:00", "kpis": {"por_dia": {JUE: {"prioridad": 3, "mudanza": 0}}}}])
    uno = escenarios.correr(SEM, d)[0][0]
    assert uno["kpis"]["conserva"] == [JUE]                              # la corrida automática borra el plan de ayer: solo queda este
    dos = escenarios.correr(SEM, {**d, "ahora": f"{JUE}T11:00", "planes": [{"creado_en": "2026-12-17T09:00:00-06:00", "kpis": uno["kpis"]}]})[0][0]
    assert min(t["fecha_plan"] for t in dos["filas"]) == JUE and dos["kpis"]["conserva"] == [JUE]


def test_semana_por_empezar_o_terminada_va_completa():
    completa = corre(None)[0]
    assert corre("2026-12-10T09:00")[0] == completa and corre("2026-12-28T09:00")[0] == completa


def test_sin_dias_abiertos_lo_dice():
    with pytest.raises(servicio.ErrorEntrada, match="Ya no quedan días abiertos"):
        corre(f"{VIE}T17:00")
    for mala in ("ayer", "2026-12-17T10:00Z"):
        with pytest.raises(servicio.ErrorEntrada, match="no es válida"):
            corre(mala)


def test_entrega_directa_atrasada_pasa_al_primer_dia_abierto():
    d = lambda i, f: {**tarimas(1)[0], "tarima_id": f"D{i}", "tipo": "DIRECTA", "destino": "OBRA", "fecha_compromiso": f}
    _, r = corre(f"{JUE}T09:00", ts=tarimas(6) + [d(1, MAR), d(2, JUE), d(3, SAB)])
    assert {t["tarima_id"]: t["fecha_plan"] for t in r["plan"] if t["tipo"] == "DIRECTA"} == {"D1": VIE, "D2": JUE, "D3": SAB}
    assert "1 tarima/s de entrega directa atrasada pasan al viernes 18" in r["log"]


def test_la_corrida_automatica_usa_la_misma_regla_y_la_hora_no_la_repite():
    plan = {"creado_en": "2026-12-16T10:00:00-06:00", "kpis": {"por_dia": {JUE: {"prioridad": 3, "mudanza": 0}, VIE: {"prioridad": 0, "mudanza": 0}}}}
    d = datos(ahora=f"{JUE}T09:00", planes=[plan])
    assert escenarios.entrada_base(SEM, d)["planes_previos"] == [{"en": "2026-12-16T10:00:00", "dias": [JUE], "conserva": []}]
    assert min(t["fecha_plan"] for t in escenarios.correr(SEM, d)[0][0]["filas"]) == JUE
    assert escenarios.huella(SEM, d) == escenarios.huella(SEM, datos()) == escenarios.huella(SEM, {**d, "ahora": f"{VIE}T09:00", "planes": []})
