"""VOBO para facturación: armado desde el plan, borrador en Outlook (falso) y estado de la hoja de ruta. Datos inventados."""
import base64
import io
import json
import urllib.parse
from datetime import date, datetime, timezone

import pytest

from api import vobo as api_vobo
from motor import armados, correo, vobo
from tests.test_escenarios import URL_BASE, local  # noqa: F401 — fixture de la base local
from tools.local import vobo as vobo_local
from tools.local.corredor import Base, ErrorBase


def tarima(i, camion, codigo="000123", transportista="ACME", fecha="2026-12-21", destino="HUB", **d):
    return {"tarima_id": f"HUB GT 14-12 {codigo}-{i}", "fecha_plan": fecha, "destino": destino, "camion": camion, "clase": "URGENTE",
            "datos": {"codigo": codigo, "cajas": 40, "m2": 57.6, "peso_bruto": 1400.0, "descripcion": f"PISO PRUEBA {codigo}",
                      "proveedor": "MARCA", "referencia": "GT 14-12", "transportista": transportista, **d}}


PLAN = [tarima(1, 1), tarima(2, 1), tarima(3, 1, "000456"), tarima(4, 2), tarima(5, 3, transportista="OTRO"),
        tarima(6, 4, transportista=None, fecha="2026-12-22"), {"tarima_id": "X", "fecha_plan": "sin fecha", "destino": "HUB", "camion": 9, "datos": {}}]
DOCS = {("2026-12-21", "HUB", 1, "000123"): ("2001234", "7001234"), ("2026-12-21", "HUB", 1, "000456"): ("2001235", "7001235"),
        ("2026-12-21", "HUB", 2, "000123"): ("2001234", "7001234")}


def test_nombre_y_llegada():
    assert vobo.nombre(5, "lopez", "HUB", date(2026, 12, 21)) == "5 LOPEZ HUB LUNES 21-12"
    assert vobo.llegada(date(2026, 12, 19)) == date(2026, 12, 21)              # sábado → lunes
    assert vobo.llegada(date(2026, 12, 23)) == date(2026, 12, 24)


def test_grupos():
    gs = vobo.grupos(PLAN, DOCS)
    assert [(g["fecha"], g["transportista"], g["nombre"], g["tarimas"]) for g in gs] == [
        ("2026-12-21", "ACME", "2 ACME HUB LUNES 21-12", 4), ("2026-12-21", "OTRO", "1 OTRO HUB LUNES 21-12", 1),
        ("2026-12-22", None, "1 POR ASIGNAR HUB MARTES 22-12", 1)]
    assert gs[0]["falta"] == [] and gs[1]["falta"] == ["OFC", "OV"]


def test_el_armado_se_lee_como_uno_de_importaciones():
    g = vobo.grupos(PLAN, DOCS)[0]
    datos = vobo.excel(g)
    df = armados.leer_armado(io.BytesIO(datos), 2026, nombre=g["nombre"])
    assert len(df) == 4 and set(df.camion) == {1, 2} and df.factura.isna().all()
    assert (df.transportista.iloc[0], df.destino.iloc[0], df.fecha.iloc[0]) == ("ACME", "HUB", "2026-12-21")
    assert sorted(df.tarima_id) == sorted(t["tarima_id"] for t in PLAN[:4])
    assert set(zip(df.codigo, df.ov, df.oferta)) == {("000123", "2001234", "7001234"), ("000456", "2001235", "7001235")}
    assert df.peso_bruto.sum() == pytest.approx(5600) and df.referencia.iloc[0] == "GT 14-12"
    r = correo.de_armado(g["nombre"] + ".xlsx", datos)
    assert r["armado"]["camiones"] == 2 and r["armado"]["con_factura"] == 0


def test_cuerpo_y_asunto():
    c = vobo.cuerpo(vobo.grupos(PLAN, DOCS)[0])
    assert "{SALUDO}" in c and "{SEGURIDAD}" in c and "FERCO HUB ESCUINTLA" in c and "22/12/2026" in c
    assert vobo.de_asunto("5 LOPEZ HUB LUNES 21-12") == ("LOPEZ", "HUB", "21-12")
    assert vobo.de_asunto("2 REYES HUB VIERNES 18-12 REVISION URGENTE ") == ("REYES", "HUB", "18-12")
    assert vobo.de_asunto("4 TATSA TOTO VIERNES 4-12") == ("TATSA", "TOTO", "04-12")
    assert vobo.de_asunto("RE: 5 LOPEZ HUB LUNES 21-12") is None
    assert vobo.de_asunto("RE: RV: 5 LOPEZ HUB LUNES 21-12", respuestas=True) == ("LOPEZ", "HUB", "21-12")
    assert vobo.de_asunto("4 REYES NEJAPA 19-12-2026") is None


class BaseFalsa:
    def __init__(self, estado="confirmado"):
        self.estado, self.llamadas = estado, []

    def leer(self, tabla, **q):
        if tabla == "desp_plan":
            return [{"id": 7, "estado": self.estado}]
        if tabla == "v_desp_lote":
            return [{"fecha": f, "destino": d, "camion": c, "itemcode": k, "ov_gb": v[0], "ofc_destino": v[1]} for (f, d, c, k), v in DOCS.items()]
        return [t for t in PLAN if t["fecha_plan"] == q["fecha_plan"][3:]]

    def rpc(self, nombre, **a):
        self.llamadas.append((nombre, a))


def test_pedir_abre_el_borrador(tmp_path):
    vistos = []

    def outlook(args):
        a = dict(zip(args[::2], args[1::2]))
        p = json.load(open(a["-Pedido"], encoding="utf-8"))
        vistos.append(p)
        with open(a["-Salida"], "w", encoding="utf-8") as f:
            json.dump({"referencia": "3 ACME HUB VIERNES 18-12", "destinatarios": 9, "seguridad": "CUSTODIA X"}, f)
    b = BaseFalsa()
    r = vobo_local.pedir(b, 7, "2026-12-21", "HUB", "acme", "buzon@ejemplo.com", str(tmp_path), outlook)
    assert r == {"asunto": "2 ACME HUB LUNES 21-12", "destinatarios": 9, "copiado_de": "3 ACME HUB VIERNES 18-12", "avisos": []}
    assert vistos[0]["asunto"] == "2 ACME HUB LUNES 21-12" and vistos[0]["adjunto"].endswith("2 ACME HUB LUNES 21-12.xlsx")
    assert (tmp_path / "2 ACME HUB LUNES 21-12.xlsx").exists()
    assert b.llamadas == [("desp_vobo_borrador", {"p_fecha": "2026-12-21", "p_transportista": "ACME", "p_destino": "HUB", "p_plan_id": 7,
                           "p_camiones": [1, 2], "p_tarimas": 4, "p_asunto": "2 ACME HUB LUNES 21-12", "p_archivo": "2 ACME HUB LUNES 21-12.xlsx"})]
    with pytest.raises(ValueError, match="confirme el plan"):
        vobo_local.pedir(BaseFalsa("borrador"), 7, "2026-12-21", "HUB", "ACME", "b", str(tmp_path), outlook)
    with pytest.raises(ValueError, match="ya no está"):
        vobo_local.pedir(b, 7, "2026-12-21", "HUB", "NADIE", "b", str(tmp_path), outlook)
    with pytest.raises(ValueError, match="no tiene transportista"):
        vobo_local.pedir(b, 7, "2026-12-22", "HUB", "", "b", str(tmp_path), outlook)


def test_enviados(local):  # noqa: F811
    b, _ = local
    b.rpc("desp_vobo_borrador", p_fecha="2026-12-21", p_transportista="acme", p_destino="hub", p_plan_id=7, p_camiones=[1, 2],
          p_tarimas=4, p_asunto="2 ACME HUB LUNES 21-12", p_archivo="2 ACME HUB LUNES 21-12.xlsx")
    v = b.leer("desp_vobo", transportista="eq.ACME")
    assert len(v) == 1 and v[0]["borrador_en"] and not v[0]["enviado_en"]
    correos = [{"remitente": "Buzon@Ejemplo.com", "asunto": "2 ACME HUB LUNES 21-12 ", "recibido": "2026-12-18T16:00:00Z"},
               {"remitente": "buzon@ejemplo.com", "asunto": "RE: 2 ACME HUB LUNES 21-12", "recibido": "2026-12-18T17:00:00Z"},
               {"remitente": "otro@ejemplo.com", "asunto": "3 BETA HUB LUNES 21-12", "recibido": "2026-12-18T17:00:00Z"},
               {"remitente": "buzon@ejemplo.com", "asunto": "3 BETA TOTO MARTES 05-01", "recibido": "2026-12-30T17:00:00Z"},
               {"remitente": "agente@ejemplo.com", "asunto": "RE: 4 GAMA HUB MARTES 22-12", "recibido": "2026-12-19T18:00:00Z"},
               {"remitente": "agente@ejemplo.com", "asunto": "RE: 4 GAMA HUB MARTES 22-12", "recibido": "2026-12-19T15:00:00Z"}]
    assert vobo_local.marcar_enviados(b, "buzon@ejemplo.com", correos) == 3
    assert vobo_local.marcar_enviados(b, "buzon@ejemplo.com", correos) == 3           # se puede repetir
    v = {(x["transportista"], x["fecha"]): x for x in b.leer("desp_vobo")}
    assert v[("ACME", "2026-12-21")]["enviado_en"].startswith("2026-12-18") and v[("ACME", "2026-12-21")]["plan_id"] == 7
    assert ("BETA", "2027-01-05") in v                                                 # enviado a mano, sin el botón; enero del año siguiente
    assert v[("GAMA", "2026-12-22")]["enviado_en"].replace(" ", "T") == "2026-12-19T09:00:00-06:00"        # sin el original: la primera respuesta
    assert v[("ACME", "2026-12-21")]["enviado_asunto"] == "2 ACME HUB LUNES 21-12"    # el original manda sobre la respuesta
    assert len(b.leer("desp_evento", tipo="eq.vobo")) == 4                            # un borrador y tres envíos, sin repetir
    # las primeras respuestas ya no están a la vista: una más nueva del mismo hilo no cambia la hora ni repite el aviso
    vobo_local.marcar_enviados(b, "buzon@ejemplo.com", [{"remitente": "agente@ejemplo.com", "asunto": "RE: 4 GAMA HUB MARTES 22-12", "recibido": "2026-12-28T15:00:00Z"}])
    assert len(b.leer("desp_evento", tipo="eq.vobo")) == 4
    lector = Base(URL_BASE, "local-lector")
    with pytest.raises(ErrorBase):
        lector.rpc("desp_vobo_borrador", p_fecha="2026-12-21", p_transportista="X", p_destino="HUB", p_plan_id=1, p_camiones=[1],
                   p_tarimas=1, p_asunto="x", p_archivo="x")
    with pytest.raises(ErrorBase, match="transportista"):
        b.rpc("desp_vobo_borrador", p_fecha="2026-12-21", p_transportista="por asignar", p_destino="HUB", p_plan_id=1, p_camiones=[1],
              p_tarimas=1, p_asunto="x", p_archivo="x")


# ---------------------------------------------------------------- en la nube: api/vobo.py
def _m(asunto, de="buzon@ejemplo.com", recibido="2026-12-18T10:00:00Z", para=("agente@ejemplo.com",), cc=(), id_="m1"):
    return {"id": id_, "asunto": asunto, "remitente": de, "recibido": recibido, "para": list(para), "cc": list(cc)}


class BuzonFalso:
    buzon = "Buzon@Ejemplo.com"

    def __init__(self, correos=(), falla=False):
        self.correos, self.falla = list(correos), falla

    def por_asunto(self, palabras):
        if self.falla:
            raise api_vobo.graph.ErrorGraph("No se pudo buscar el VOBO anterior: Microsoft no respondió.")
        return self.correos

    def completo(self, id_):
        return {"body": {"content": "<p>BUENOS DIAS, ANA</p><p>Favor enviar VOBO para proceder con facturacion</p><p><b>Seguridad:</b> <b>CUSTODIA X</b></p><p>Transportista: 1</p>"}}


PIDE = {"plan_id": 7, "fecha": "2026-12-21", "destino": "HUB", "transportista": "acme"}


def test_nube_prepara_el_correo_y_el_excel():
    b = BaseFalsa()
    correos = [_m("3 ACME HUB VIERNES 11-12", recibido="2026-12-10T10:00:00Z", para=["viejo@ejemplo.com"]),
               _m("3 ACME HUB VIERNES 18-12", para=["agente@ejemplo.com", "AGENTE@ejemplo.com"], cc=["bodega@ejemplo.com", "buzon@ejemplo.com"]),
               _m("RE: 3 ACME HUB VIERNES 18-12", de="agente@ejemplo.com", recibido="2026-12-19T10:00:00Z"), _m("4 ACME TOTO LUNES 21-12", recibido="2026-12-19T10:00:00Z")]
    r = api_vobo.preparar(b, PIDE, BuzonFalso(correos), datetime(2026, 12, 19, 21, tzinfo=timezone.utc))
    assert (r["asunto"], r["copiado_de"], r["para"], r["cc"], r["avisos"]) == ("2 ACME HUB LUNES 21-12", "3 ACME HUB VIERNES 18-12", ["agente@ejemplo.com"], ["bodega@ejemplo.com"], [])
    assert r["texto"].startswith("BUENAS TARDES, ANA\n\nFavor enviar VOBO") and "Seguridad: CUSTODIA X\n" in r["texto"] and "FECHA DE ENTREGA: 22/12/2026" in r["texto"]
    df = armados.leer_armado(io.BytesIO(base64.b64decode(r["excel"])), 2026, nombre=r["archivo"])
    assert len(df) == r["tarimas"] == 4 and [(c["camion"], c["cuadro"], c["tarimas"]) for c in r["camiones"]] == [(1, 1, 3), (2, 2, 1)]
    assert [(x["codigo"], x["tarimas"], x["cajas"], x["ov"]) for x in r["camiones"][0]["lineas"]] == [("000123", 2, 80, "2001234"), ("000456", 1, 40, "2001235")]
    assert b.llamadas == []                                                            # solo prepara: no guarda ni envía


def test_nube_sin_buzon_igual_se_puede():
    for buzon in (None, BuzonFalso(), BuzonFalso(falla=True)):
        r = api_vobo.preparar(BaseFalsa(), PIDE, buzon)
        assert r["para"] == r["cc"] == [] and "Seguridad: (completar)" in r["texto"] and r["excel"]
        assert bool(r["avisos"]) == bool(buzon and buzon.falla)
    # sin el original a la vista: la respuesta del hilo que va a más gente, con quien la escribió en Para
    r = api_vobo.preparar(BaseFalsa(), PIDE, BuzonFalso([_m("RE: 3 ACME HUB VIERNES 18-12", de="agente@ejemplo.com", para=["buzon@ejemplo.com", "a@ejemplo.com"], cc=["c@ejemplo.com"]),
                                                         _m("RE: 3 ACME HUB VIERNES 18-12", de="otro@ejemplo.com", para=["buzon@ejemplo.com"])]))
    assert (r["para"], r["cc"]) == (["agente@ejemplo.com", "a@ejemplo.com"], ["c@ejemplo.com"])
    assert api_vobo.preparar(BaseFalsa(), {**PIDE, "transportista": "OTRO"})["avisos"] == ["Faltan OFC y OV en algunas tarimas."]


def test_nube_rechaza():
    for p, msj in (({}, "qué hoja"), ({**PIDE, "fecha": "ayer"}, "qué hoja"), ({**PIDE, "destino": "LUNA"}, "Destino"), ({**PIDE, "transportista": "NADIE"}, "ya no está")):
        with pytest.raises(ValueError, match=msj):
            api_vobo.preparar(BaseFalsa(), p)
    with pytest.raises(ValueError, match="confirme el plan"):
        api_vobo.preparar(BaseFalsa("borrador"), PIDE)


def test_graph_busca_por_asunto():
    pedidos = []

    def http(req):
        pedidos.append((req.get_method(), urllib.parse.unquote_plus(req.full_url)))
        if "login" in req.full_url:
            return b'{"access_token": "t"}'
        d = lambda x: {"emailAddress": {"address": x}}  # noqa: E731
        return json.dumps({"value": [{"id": "1", "subject": "3 ACME HUB VIERNES 18-12", "from": d("Buzon@Ejemplo.com"), "receivedDateTime": "2026-12-18T10:00:00Z", "toRecipients": [d("a@ejemplo.com")], "ccRecipients": []},
                                     {"id": "2", "subject": "borrador", "receivedDateTime": "2026-12-18T10:00:00Z", "isDraft": True}]}).encode()
    r = api_vobo.graph.Buzon("i", "a", "s", "buzon@ejemplo.com", http=http).por_asunto('ACME" HUB')
    assert r == [{"id": "1", "asunto": "3 ACME HUB VIERNES 18-12", "recibido": "2026-12-18T10:00:00Z", "remitente": "buzon@ejemplo.com", "para": ["a@ejemplo.com"], "cc": []}]
    assert '$search="subject:ACME AND subject:HUB"' in pedidos[1][1] and pedidos[1][0] == "GET"
