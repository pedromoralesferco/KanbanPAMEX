"""Facturas de GB en PDF: lectura, camión del armado, lector del buzón y base (datos inventados)."""
import json
import zlib

import pytest

from motor import entradas, facturas
from motor.pdftexto import texto
from tests.test_escenarios import URL_BASE, local  # noqa: F401 — fixture de la base local
from tests.test_outlook import AHORA, OutlookFalso, correo, lector
from tools.local.corredor import Base, Corredor, ErrorBase

FACTURA = ["Cliente  Factura No.  Cliente No.  Fecha",
           "EMPRESA DEMO, S.A.  12345  C1  16/12/2026",
           "100001  699.840  432  PISO DEMO 30 X 60  USD$.1.0000  USD$.1.00",
           "100002  100.000  50  MURO (DEMO)  USD$.1.0000  USD$.1.00",
           "Special Terms  TARIMAS: 9",
           "PESO BRUTO: 1,234.50 KG",
           "PESO NETO: 1,172.78 KG"]


def _esc(b: bytes) -> bytes:
    return b.replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)").replace(b"\n", b"\\n").replace(b"\r", b"\\r")


def hacer_pdf(lineas, en_bloque=False) -> bytes:
    """Un PDF como los de SAP: fuente con códigos de 2 bytes y tabla ToUnicode; y hacia abajo (la página volteada)."""
    letras = sorted({c for l in lineas for c in l})
    cod = {c: i + 1 for i, c in enumerate(letras)}
    cmap = b"begincmap\n%d beginbfchar\n" % len(letras) + b"".join(
        b"<%04X><%04X>\n" % (cod[c], ord(c)) for c in letras) + b"endbfchar\nendcmap\n"
    cont = b"q\n1 0 0 -1 0 800 cm\n" + b"".join(
        b"BT\n/FDemo 10 Tf\n1 0 0 -1 %d %d Tm\n[(" % (10 + 5 * (i % 2), 80 + 12 * i) +
        _esc(b"".join(cod[c].to_bytes(2, "big") for c in l)) + b")]TJ\nET\n" for i, l in enumerate(lineas)) + b"Q\n"

    def flujo(datos):
        z = zlib.compress(datos)
        return b"<</Filter/FlateDecode/Length %d>>stream\n" % len(z) + z + b"\nendstream"
    fuente = b"<</Type/Font/Subtype/Type0/BaseFont/Demo/Encoding/Identity-H/ToUnicode 6 0 R>>"
    objs = {1: b"<</Type/Catalog/Pages 2 0 R>>", 2: b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
            3: b"<</Type/Page/Parent 2 0 R/Resources<</Font<</FDemo 5 0 R>>>>/Contents 4 0 R>>", 4: flujo(cont), 6: flujo(cmap)}
    if en_bloque:                                          # la fuente dentro de un objeto comprimido (PDF 1.5)
        cab = b"5 0 "
        z = zlib.compress(cab + fuente)
        objs[7] = b"<</Type/ObjStm/N 1/First %d/Filter/FlateDecode/Length %d>>stream\n" % (len(cab), len(z)) + z + b"\nendstream"
    else:
        objs[5] = fuente
    return b"%PDF-1.5\n" + b"".join(b"%d 0 obj\n" % n + c + b"\nendobj\n" for n, c in sorted(objs.items())) + b"%%EOF\n"


@pytest.mark.parametrize("en_bloque", [False, True])
def test_texto_del_pdf(en_bloque):
    t = texto(hacer_pdf(FACTURA, en_bloque)).splitlines()
    assert t == FACTURA
    assert texto(b"%PDF-1.4\nnada\n") == ""                       # escaneado o vacío: sin texto


def test_lee_la_factura():
    f = facturas.leer("12345 HUB.pdf", hacer_pdf(FACTURA))
    assert f["factura"] == "12345" and f["destino"] == "HUB" and f["fecha_factura"] == "2026-12-16"
    assert f["lineas"] == [{"codigo": "100001", "m2": 699.84, "cajas": 432}, {"codigo": "100002", "m2": 100.0, "cajas": 50}]
    assert (f["cajas"], f["tarimas"], f["peso_bruto"], f["peso_neto"]) == (482, 9, 1234.5, 1172.78)
    with pytest.raises(ValueError, match="no dice la factura 99999"):
        facturas.leer("99999 HUB.pdf", hacer_pdf(FACTURA))
    with pytest.raises(ValueError, match="nombre de una factura"):
        facturas.leer("CP 3123-26.pdf", hacer_pdf(FACTURA))


def test_documentos_y_fechas():
    d = facturas.documentos(["CP 3302-26.pdf", "CP3288-26.pdf", "CP 03284-26.pdf", "MF3288-26.pdf", "MN 3302-26.pdf", "CP MASTER.pdf",
                             "MF MASTER 3269-26 3270-26.pdf", "12345 HUB.pdf", "CP 0001-27.pdf"])
    assert d == {"CP": ["3284-26", "3288-26", "3302-26", "1-27"], "MN": ["3288-26", "3302-26"]}
    fs = [{"factura": "20"}, {"factura": "10"}]
    facturas.emparejar(fs, {"CP": ["5-26", "6-26"], "MN": ["5-26"]})
    assert fs == [{"factura": "20", "cp": "6-26"}, {"factura": "10", "cp": "5-26"}]        # sin manifiesto para todas: no se adivina
    assert facturas.fecha_de("17-12", "2026-12-16T18:00:00Z") == "2026-12-17"
    assert facturas.fecha_de("02-01", "2026-12-30T18:00:00Z") == "2027-01-02"
    assert facturas.fecha_de("30-12", "2027-01-02T18:00:00Z") == "2026-12-30"
    assert facturas.fecha_de("10-11", "2026-12-10T00:12:00Z", "RE: 10 ACME HUB JUEVES 10-11 PARTE 1") == "2026-12-10"   # mes mal escrito
    assert facturas.fecha_de("10-11", "2026-12-10T00:12:00Z", "RE: 10 ACME HUB MARTES 10-11") == "2026-11-10"           # cuadra: se respeta


def test_asignar_por_codigos_y_cajas():
    fs = [{"factura": "1", "lineas": [{"codigo": "A", "cajas": 10}, {"codigo": "B", "cajas": 5}]},
          {"factura": "2", "lineas": [{"codigo": "A", "cajas": 99}]},
          {"factura": "3", "lineas": [{"codigo": "C", "cajas": 100}]},
          {"factura": "4", "lineas": [{"codigo": "Z", "cajas": 1}]}]
    facturas.asignar(fs, {1: {"A": 99}, 2: {"A": 10, "B": 5}, 3: {"C": 95}})
    assert [(f["camion"], f["cuadra"]) for f in fs] == [(2, "exacto"), (1, "exacto"), (3, "parecido"), (None, "sin camión")]
    lin = lambda **c: [{"codigo": k, "cajas": v} for k, v in c.items()]  # noqa: E731
    fs = [{"factura": "5", "lineas": lin(A=80, B=36)}, {"factura": "6", "lineas": lin(C=80, D=96)},          # un camión, dos facturas
          {"factura": "7", "lineas": lin(E=48, F=64)}, {"factura": "8", "lineas": lin(G=192)},                # la segunda completa el camión 3
          {"factura": "9", "lineas": lin(H=80, J=36)},                                                       # el camión 4 trae además un código de más
          {"factura": "10", "lineas": lin(K=144, L=216, M=324)}]                                            # el armado cambió después
    facturas.asignar(fs, {1: {"A": 80, "B": 36, "C": 80, "D": 96}, 2: {"G": 384}, 3: {"E": 48, "F": 64, "G": 192},
                          4: {"H": 80, "J": 36, "XXXX": 192}, 5: {"K": 144, "L": 216, "M": 144}})
    assert [(f["factura"], f["camion"], f["cuadra"]) for f in fs] == [("5", 1, "exacto"), ("6", 1, "exacto"), ("7", 3, "exacto"),
                                                                        ("8", 3, "exacto"), ("9", 4, "parecido"), ("10", 5, "parecido")]
    fs = [{"factura": "1", "lineas": [{"codigo": "A", "cajas": 10}]}]
    facturas.asignar(fs, {})
    assert fs[0]["cuadra"] == "sin armado"


def test_correo_y_entradas():
    r = facturas.de_correo("RE: RV: 2 ACME HUB LUNES 21-12", "2026-12-19T18:00:00Z",
                           {"12345 HUB.pdf": hacer_pdf(FACTURA), "777 HUB.pdf": b"%PDF-1.4\n"}, ["12345 HUB.pdf", "CP 10-26.pdf", "MN 10-26.pdf"])
    assert (r["transportista"], r["destino"], r["fecha"]) == ("ACME", "HUB", "2026-12-21")
    assert [f["factura"] for f in r["facturas"]] == ["12345"] and r["facturas"][0]["cp"] == "10-26" and len(r["errores"]) == 1
    e = entradas.interpretar("facturas_RE_ 2 ACME_20261219.json", json.dumps(r).encode())
    assert e["tipo"] == "facturas" and "1 factura(s) de ACME HUB del 2026-12-21" in e["resumen"] and e["avisos"]
    with pytest.raises(ValueError, match="no es un hilo de VOBO"):
        facturas.de_correo("FACTURAS VARIAS", "2026-12-19T18:00:00Z", {}, [])


def test_anuladas_del_correo():
    a = facturas.anuladas
    assert a("<p>Buenos d&iacute;as</p><p>Anular factura&nbsp;500</p>") == []
    assert a("<div>favor corregir la cp 3346</div><div>Anular factura&nbsp;10001</div><div>Correcta 10002</div><div>Saludos</div>") == [{"factura": "10001", "correcta": "10002"}]
    assert a("ADJUNTO ACTUALIZADA<br>ANULAR 10001<br>CORRECTA 10002<br>ANULAR 10003<br>CORRECTA: 10004<br>De: x<br>ANULAR 10001<br>CORRECTA 10002") == [
        {"factura": "10001", "correcta": "10002"}, {"factura": "10003", "correcta": "10004"}]
    for no in ("favor de corregir la factura GB 10001 ya que el Excel venía mal, la cantidad correcta de cajas es de 7200", "Comparto facturas correctas 10002",
               "ANULAR 10001", "ANULAR 10001 CORRECTA 10001", None):
        assert a(no) == [], no


def test_el_lector_trae_las_facturas(tmp_path):
    cs = [correo("r1", "RE: 2 ACME HUB LUNES 21-12", "agente@ejemplo.com", "2026-12-09T15:00:00Z",
                 ["image.png", "12345 HUB.pdf", "CP 10-26.pdf", "MN 10-26.pdf"]),
          correo("r2", "PAGO DE IMPUESTOS", "agente@ejemplo.com", "2026-12-09T16:00:00Z", ["12346 HUB.pdf"])]
    falso = OutlookFalso(cs, {("r1", 2): hacer_pdf(FACTURA), ("r2", 1): hacer_pdf(FACTURA), "r1": "ANULAR 12340<br>CORRECTA 12345"})
    lec, ent = lector(tmp_path, falso)
    dejados = lec.vuelta(AHORA)
    assert len(dejados) == 1 and dejados[0].startswith("facturas_") and dejados[0].endswith(".json")
    r = json.loads((ent / dejados[0]).read_text(encoding="utf-8"))
    assert r["fecha"] == "2026-12-21" and r["facturas"][0]["factura"] == "12345" and r["facturas"][0]["mn"] == "10-26"
    assert r["anuladas"] == [{"factura": "12340", "correcta": "12345"}] and r["remitente"] == "agente@ejemplo.com"
    (ent / dejados[0]).unlink()
    assert lec.vuelta(AHORA) == []                                # no se repite


def test_en_la_base(local, tmp_path):  # noqa: F811
    b, _ = local
    filas = [{"camion": c, "factura": None, "tarima_id": f"T{c}{i}", "codigo": cod, "cajas": cj, "peso_bruto": 100}
             for c, lineas in ((1, [("100009", 20)]), (2, [("100001", 400), ("100001", 32), ("100002", 50)])) for i, (cod, cj) in enumerate(lineas)]
    r = facturas.de_correo("RE: 2 ACME HUB LUNES 21-12", "2026-12-19T18:00:00Z", {"12345 HUB.pdf": hacer_pdf(FACTURA)}, ["12345 HUB.pdf"])
    cor = Corredor(b, str(tmp_path))
    txt = cor._guardar({**facturas.interpretar("f.json", json.dumps(r).encode()), "nombre": "f.json"}, None)
    assert "todavía sin armado" in txt                           # la factura llegó antes que el armado
    assert b.leer("desp_factura_gb", factura="eq.12345")[0]["cuadra"] == "sin armado"
    v = b.leer("v_desp_factura", factura="eq.12345")[0]                  # sin armado, la hoja de ruta ya la ve
    assert (v["fecha_armado"], v["transportista"], v["destino"], v["estado"]) == ("2026-12-21", "ACME", "HUB", "SIN ESTATUS")
    b.rpc("desp_guardar_estatus", p_recibido="2026-12-01T15:00:00Z", p_asunto="ESTATUS DE UNIDADES",
          p_filas=[{"factura": "12345", "estatus": "EN PREDIO", "ubicacion": "PREDIO"}])
    assert b.leer("v_desp_factura", factura="eq.12345")[0]["estado"] == "EN PREDIO"
    cor._guardar({"tipo": "armado", "nombre": "2 ACME HUB LUNES 21-12.xlsx", "pesos": [], "documentos": [], "resumen": "",
                  "armado": {"fecha": "2026-12-21", "transportista": "ACME", "destino": "HUB", "entrega": False, "filas": filas}}, None)
    g = b.leer("desp_factura_gb", factura="eq.12345")[0]
    assert (g["camion"], g["cuadra"], g["tarimas"], g["transportista"]) == (2, "exacto", 9, "ACME")
    arm = {(a["camion"], a["factura"]) for a in b.leer("desp_armado", transportista="eq.ACME")}
    assert arm == {(1, None), (2, "12345")}                       # el armado recibe el número de factura de su camión
    assert b.leer("v_desp_factura", factura="eq.12345")[0]["camion"] == 2
    dos = [{"factura": "501", "camion": 1, "cuadra": "exacto", "lineas": [{"codigo": "100009", "cajas": 10}]},
           {"factura": "502", "camion": 1, "cuadra": "exacto", "lineas": [{"codigo": "100008", "cajas": 10}]}]
    b.rpc("desp_guardar_armado", p_fecha="2026-12-22", p_transportista="ACME", p_destino="HUB", p_entrega=False,
          p_filas=[{"camion": 1, "tarima_id": "U1", "codigo": "100009", "cajas": 10}, {"camion": 1, "tarima_id": "U2", "codigo": "100008", "cajas": 10}])
    b.rpc("desp_guardar_facturas", p_fecha="2026-12-22", p_transportista="acme", p_destino="hub", p_filas=dos)
    assert {(a["tarima_id"], a["factura"]) for a in b.leer("desp_armado", fecha="eq.2026-12-22")} == {("U1", "501"), ("U2", "502")}


def test_factura_anulada_en_la_base(local, tmp_path):  # noqa: F811
    b, _ = local
    cor = Corredor(b, str(tmp_path))
    def llega(num, recibido, cuerpo=""):  # noqa: E306
        r = facturas.de_correo("RE: 1 ACME HUB MARTES 15-12", recibido, {f"{num} HUB.pdf": hacer_pdf([x.replace("12345", num) for x in FACTURA])}, [f"{num} HUB.pdf"], cuerpo)
        r["remitente"] = "importaciones@ejemplo.com"
        return cor._guardar({**facturas.interpretar("f.json", json.dumps(r).encode()), "nombre": "f.json"}, None)
    b.rpc("desp_guardar_armado", p_fecha="2026-12-15", p_transportista="ACME", p_destino="HUB", p_entrega=False,
          p_filas=[{"camion": 1, "tarima_id": "AN1", "codigo": "100001", "cajas": 432}, {"camion": 1, "tarima_id": "AN2", "codigo": "100002", "cajas": 50}])
    llega("61001", "2026-12-14T18:00:00Z")
    b.rpc("desp_guardar_estatus", p_recibido="2026-12-15T14:00:00Z", p_asunto="ESTATUS", p_filas=[{"factura": "61001", "estatus": "CARGADO", "ubicacion": "PREDIO"}])
    txt = llega("61002", "2026-12-15T16:00:00Z", "Anular factura 61001<br>Correcta 61002")
    assert "anulada(s): 61001 (correcta 61002)" in txt
    g = b.leer("desp_factura_gb", factura="eq.61001")[0]
    assert g["anulada_por"] == "61002" and g["camion"] == 1 and g["tarimas"]          # no se borra: queda el rastro
    assert {a["factura"] for a in b.leer("desp_armado", fecha="eq.2026-12-15", transportista="eq.ACME")} == {"61002"}
    v = {x["factura"]: x["estado"] for x in b.leer("v_desp_factura", fecha_armado="eq.2026-12-15", transportista="eq.ACME")}
    assert v["61001"] == "ANULADA" and v["61002"] == "SIN ESTATUS"
    b.rpc("desp_guardar_estatus", p_recibido="2026-12-15T22:00:00Z", p_asunto="ESTATUS", p_filas=[{"factura": "61002", "estatus": "CARGADO", "ubicacion": "DESPACHADO DE MX"}])
    assert b.leer("v_desp_factura", factura="eq.61002")[0]["estado"] == "DESPACHADO" and b.leer("v_desp_factura", factura="eq.61001")[0]["estado"] == "ANULADA"
    anular = lambda **c: b.rpc("desp_anular_facturas", **{**dict(p_fecha="2026-12-15", p_transportista="acme", p_destino="hub", p_filas=[{"factura": "61001", "correcta": "61002"}]), **c})  # noqa: E731
    def rastro():
        return [e for e in b.leer("desp_evento", tipo="eq.anulacion") if e["detalle"]["anulada"] == "61001"]
    e = rastro()
    assert len(e) == 1
    d = e[0]["detalle"]
    assert (d["correcta"], d["fecha"], d["transportista"], d["correo_de"], d["correo_en"][:10]) == ("61002", "2026-12-15", "ACME", "importaciones@ejemplo.com", "2026-12-15")
    assert d["asunto"] == "RE: 1 ACME HUB MARTES 15-12" and g["anulada_de"] == "importaciones@ejemplo.com"
    assert anular(p_de="otro@ejemplo.com") == 0 and rastro() == e                     # el mismo correo reenviado no hace nada
    assert anular(p_transportista="OTRA", p_filas=[{"factura": "61002", "correcta": "9"}]) == 0      # una factura de otra hoja no se toca
    assert b.leer("desp_factura_gb", factura="eq.61002")[0]["anulada_por"] is None
    with pytest.raises(ErrorBase, match="dos números distintos"):
        anular(p_filas=[{"factura": "61002", "correcta": "61002"}])
    with pytest.raises(ErrorBase):
        Base(URL_BASE, "local-lector").rpc("desp_anular_facturas", p_fecha="2026-12-15", p_transportista="ACME", p_destino="HUB", p_filas=[])
