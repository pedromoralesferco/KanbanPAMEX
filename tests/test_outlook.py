"""Lector del buzón en Outlook clásico, con un Outlook falso (datos inventados)."""
import json
import os
from datetime import datetime, timezone

from tools.local import outlook

QUIEN = {"estatus": ["predio@ejemplo.com"], "repedido": ["resurtido@ejemplo.com"]}


class OutlookFalso:
    def __init__(self, correos, contenido):
        self.correos, self.contenido, self.llamadas = correos, contenido, []

    def __call__(self, args):
        a = dict(zip(args[::2], args[1::2]))
        self.llamadas.append(a)
        if a["-Modo"] == "listar":
            desde = a["-Desde"]
            with open(a["-Salida"], "w", encoding="utf-8") as f:
                json.dump([m for m in self.correos if m["recibido"] >= desde], f)
            return
        for p in json.load(open(a["-Pedido"], encoding="utf-8")):
            if p["cuerpo"]:
                with open(os.path.join(a["-Destino"], p["cuerpo"]), "w", encoding="utf-8") as f:
                    json.dump({"subject": "x", "body": {"content": self.contenido[p["id"]]}}, f)
            for x in p["adjuntos"]:
                with open(os.path.join(a["-Destino"], x["archivo"]), "wb") as f:
                    f.write(self.contenido[(p["id"], x["i"])])


def correo(id_, asunto, de, recibido, adjuntos=()):
    return {"id": id_, "almacen": "A", "carpeta": "Bandeja", "asunto": asunto, "remitente": de, "recibido": recibido,
            "adjuntos": [{"i": i + 1, "nombre": n, "tam": 10} for i, n in enumerate(adjuntos)]}


AHORA = datetime(2026, 12, 10, 18, tzinfo=timezone.utc)


def lector(tmp_path, falso):
    ent = tmp_path / "entradas"
    ent.mkdir(exist_ok=True)
    return outlook.LectorOutlook("buzon@ejemplo.com", str(ent), str(tmp_path / "estado.json"), QUIEN, falso), ent


def test_que_traer():
    assert outlook.que_traer(correo(1, "RE: ESTATUS DE UNIDADES 05/12/2026", "Predio@Ejemplo.com", "x"), QUIEN) == (True, [])
    assert outlook.que_traer(correo(1, "ESTATUS DE UNIDADES", "otro@ejemplo.com", "x"), QUIEN) == (False, [])
    _, adj = outlook.que_traer(correo(1, "RE: 3 ACME HUB LUNES 07-12", "quien@ejemplo.com", "x",
                                      ["3 ACME HUB LUNES 07-12.xlsx", "image.png", "3 ACME NEJAPA LUNES.xlsx", "10001 HUB.pdf"]), QUIEN)
    assert [a["nombre"] for a in adj] == ["3 ACME HUB LUNES 07-12.xlsx"]
    _, adj = outlook.que_traer(correo(1, "RE-PEDIDO HUB S50", "resurtido@ejemplo.com", "x", ["RE-PEDIDO HUB-20261207.xlsx"]), QUIEN)
    assert len(adj) == 1
    _, adj = outlook.que_traer(correo(1, "RE: RE-PEDIDO HUB S50", "resurtido@ejemplo.com", "x", ["RE-PEDIDO HUB-20261207.xlsx"]), QUIEN)
    assert adj == []                                       # solo el original


def test_trae_una_vez_y_en_orden(tmp_path):
    cs = [correo("e1", "ESTATUS DE UNIDADES 09/12", "predio@ejemplo.com", "2026-12-09T15:00:00Z"),
          correo("a1", "3 ACME HUB LUNES 07-12", "imp@ejemplo.com", "2026-12-08T15:00:00Z", ["3 ACME HUB LUNES 07-12.xlsx"]),
          correo("a2", "RE: 3 ACME HUB LUNES 07-12", "agente@ejemplo.com", "2026-12-08T17:00:00Z", ["3 ACME HUB LUNES 07-12.xlsx"]),
          correo("a3", "RE: RE: 3 ACME HUB LUNES 07-12", "imp@ejemplo.com", "2026-12-08T18:00:00Z", ["3 ACME HUB LUNES 07-12.xlsx"])]
    falso = OutlookFalso(cs, {"e1": "<table>estatus</table>", ("a1", 1): b"PK v1", ("a2", 1): b"PK v2 con factura", ("a3", 1): b"PK v2 con factura"})
    lec, ent = lector(tmp_path, falso)
    assert lec.vuelta(AHORA) == ["3 ACME HUB LUNES 07-12.xlsx", "estatus_20261209-150000.json"]
    assert (ent / "3 ACME HUB LUNES 07-12.xlsx").read_bytes() == b"PK v1"          # la versión con factura espera su turno
    assert json.loads((ent / "estatus_20261209-150000.json").read_text("utf-8"))["body"]["content"] == "<table>estatus</table>"
    assert falso.llamadas[0]["-Desde"] == "2026-11-19T18:00:00Z"                   # tres semanas
    assert lec.vuelta(AHORA) == []                                                  # el v1 sigue sin cargarse
    os.remove(ent / "3 ACME HUB LUNES 07-12.xlsx")                                  # el Corredor lo cargó
    os.remove(ent / "estatus_20261209-150000.json")
    assert lec.vuelta(AHORA) == ["3 ACME HUB LUNES 07-12.xlsx"]
    assert (ent / "3 ACME HUB LUNES 07-12.xlsx").read_bytes() == b"PK v2 con factura"
    os.remove(ent / "3 ACME HUB LUNES 07-12.xlsx")
    assert lec.vuelta(AHORA) == []                                                  # a3 trae el mismo contenido: no se repite
    lec2, _ = lector(tmp_path, falso)                                               # al volver a abrir recuerda lo traído
    assert lec2.vuelta(AHORA) == []
    assert falso.llamadas[-1]["-Modo"] == "listar"                                  # sin nada nuevo no abre correos


def test_outlook_no_responde(tmp_path):
    def falla(args):
        raise outlook.ErrorOutlook("Outlook no respondió.")
    lec, ent = lector(tmp_path, falla)
    try:
        lec.vuelta(AHORA)
        assert False
    except outlook.ErrorOutlook:
        pass
    assert not os.path.exists(tmp_path / "estado.json") and os.listdir(ent) == []


def test_sin_configuracion(tmp_path):
    assert outlook.desde_config(str(tmp_path), str(tmp_path), str(tmp_path)) is None
