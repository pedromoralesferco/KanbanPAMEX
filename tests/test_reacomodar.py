"""Al cambiar el cupo de un día, el motor vuelve a armar la semana sin tocar lo que ya no se puede mover (datos inventados)."""
import collections

import pytest

from motor import escenarios, servicio
from tests.test_escenarios import SEM, tarimas

LUN, MAR, MIE, JUE, VIE, SAB = DIAS = escenarios.dias_de(SEM)
BASE = {"dias": DIAS, "parametros": {"plataformas_default": 3, "tope_semanal": 18}}


def cams(plan):
    m = collections.defaultdict(set)
    for t in plan:
        if t["camion_plan"] is not None:
            m[(t["fecha_plan"], t["destino"], int(t["camion_plan"]))].add(t["tarima_id"])
    return dict(m)


def cambia(cupo, plan=None, **k):
    ts = k.pop("tarimas", None) or tarimas()
    plan = plan or servicio.planificar({**BASE, "tarimas": ts})["plan"]
    return cams(plan), servicio.reacomodar({**BASE, "tarimas": ts, "plan": plan, "cupo_total": cupo, "cambian": list(cupo), **k})


def test_un_feriado_pasa_sus_camiones_a_otro_dia_y_no_pierde_tarimas():
    antes, r = cambia({LUN: 0})
    ahora = cams(r["plan"])
    assert any(k[0] == LUN for k in antes) and not any(k[0] == LUN for k in ahora)
    assert len(r["plan"]) == 60 and len({t["tarima_id"] for t in r["plan"]}) == 60
    assert max(collections.Counter(k[0] for k in ahora).values()) <= 3
    assert r["cupos"]["total"][LUN] == 0 and r["cupos"]["total"][MAR] == 3 and r["fijos"] == []


def test_da_lo_mismo_que_correr_el_motor_si_no_hay_nada_fijo():
    _, r = cambia({MAR: 0})
    assert cams(r["plan"]) == cams(servicio.planificar({**BASE, "tarimas": tarimas(), "cupo_total": {MAR: 0}})["plan"])


def test_el_que_tiene_factura_no_se_mueve_ni_cambia_de_transportista():
    ts = tarimas()
    plan = servicio.planificar({**BASE, "tarimas": ts})["plan"]
    f = next(k for k in cams(plan) if k[0] == MAR)
    for t in plan:
        if (t["fecha_plan"], t["destino"], int(t["camion_plan"] or 0)) == f:
            t["transportista"] = "BETA"
    antes, r = cambia({LUN: 1}, plan=plan, tarimas=ts, cerrados=[{"fecha": f[0], "destino": f[1], "camion": f[2]}],
                      transportistas=[{"nombre": n, "destinos": ["HUB"], "tope_dia": None, "activo": True} for n in ("ALFA", "BETA")])
    ahora = cams(r["plan"])
    assert ahora[f] == antes[f] and r["fijos"] == ["|".join(map(str, f))]
    assert {t["transportista"] for t in r["plan"] if t["tarima_id"] in ahora[f]} == {"BETA"}
    por_dia = collections.Counter(k[0] for k in ahora)
    assert por_dia[LUN] <= 1 and max(por_dia.values()) <= 3              # el fijo cuenta dentro del cupo de su día
    assert len({t["tarima_id"] for t in r["plan"]}) == len(r["plan"]) == 60


def test_con_factura_en_el_dia_que_se_cierra_se_queda_ahi():
    ts = tarimas()
    plan = servicio.planificar({**BASE, "tarimas": ts})["plan"]
    f = next(k for k in cams(plan) if k[0] == LUN)
    _, r = cambia({LUN: 0}, plan=plan, tarimas=ts, cerrados=[{"fecha": f[0], "destino": f[1], "camion": f[2]}])
    assert [k for k in cams(r["plan"]) if k[0] == LUN] == [f]


def test_a_media_semana_no_toca_los_dias_ya_costeados():
    antes, r = cambia({VIE: 0}, ahora=f"{MAR}T17:00")                    # el miércoles se costeó a las 4 pm del martes
    ahora = cams(r["plan"])
    quietos = lambda m: {k: v for k, v in m.items() if k[0] <= MIE}
    assert quietos(antes) and quietos(ahora) == quietos(antes) and not any(k[0] == VIE for k in ahora)
    assert r["kpis"]["por_dia"][LUN]["prioridad"] == sum(k[0] == LUN for k in antes)


def test_un_dia_ya_costeado_si_se_puede_cerrar():
    antes, r = cambia({MAR: 0}, ahora=f"{LUN}T17:00")
    ahora = cams(r["plan"])
    assert any(k[0] == MAR for k in antes) and not any(k[0] == MAR for k in ahora)
    assert {k: v for k, v in ahora.items() if k[0] == LUN} == {k: v for k, v in antes.items() if k[0] == LUN}


def test_el_imprevisto_sigue_marcado_y_lo_nuevo_entra():
    ts = tarimas()
    plan = servicio.planificar({**BASE, "tarimas": ts})["plan"]
    plan[0]["movido"] = "IMPREVISTO"
    otra = {**ts[0], "tarima_id": "RECIEN"}
    _, r = cambia({LUN: 0}, plan=plan, tarimas=ts + [otra])
    assert [t["tarima_id"] for t in r["plan"] if t.get("movido") == "IMPREVISTO"] == [plan[0]["tarima_id"]]
    assert "RECIEN" in {t["tarima_id"] for t in r["plan"]}


def test_sin_plan_lo_dice():
    with pytest.raises(servicio.ErrorEntrada, match="No hay plan"):
        servicio.reacomodar({**BASE, "tarimas": tarimas(), "plan": []})
