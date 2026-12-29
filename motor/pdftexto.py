"""Texto de un PDF sencillo (los que genera SAP Business One), sin librerías: una línea por renglón de la página.

Alcanza para PDF con objetos sin cifrar, contenido comprimido con Flate y fuentes con tabla ToUnicode. Un PDF escaneado
(la carta porte, el manifiesto) no tiene texto: devuelve "".
"""
from __future__ import annotations

import re
import zlib

_OBJ = re.compile(rb"(\d+)\s+0\s+obj\b(.*?)endobj", re.S)
_TOKEN = re.compile(rb"\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|<[0-9A-Fa-f\s]*>|\[|\]|/[^\s/\[\]()<>]+|[-+]?\d*\.?\d+|[A-Za-z'\"*]+")
_ESC = {b"n": b"\n", b"r": b"\r", b"t": b"\t", b"b": b"\b", b"f": b"\f", b"(": b"(", b")": b")", b"\\": b"\\"}


def _flujo(cuerpo: bytes) -> bytes | None:
    m = re.search(rb"stream\r?\n", cuerpo)
    if not m:
        return None
    datos = cuerpo[m.end():cuerpo.rfind(b"endstream")]
    if b"/FlateDecode" in cuerpo[:m.start()]:
        try:
            return zlib.decompressobj().decompress(datos)
        except zlib.error:
            return None
    return None if b"/Filter" in cuerpo[:m.start()] else datos


def _cmap(datos: bytes) -> dict[int, str]:
    t = {}
    for bloque in re.findall(rb"beginbfchar(.*?)endbfchar", datos, re.S):
        for a, b in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", bloque):
            t[int(a, 16)] = bytes.fromhex(b.decode()).decode("utf-16-be", "replace")
    for bloque in re.findall(rb"beginbfrange(.*?)endbfrange", datos, re.S):
        for a, z, b in re.findall(rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", bloque):
            base = int(b, 16)
            for i, c in enumerate(range(int(a, 16), int(z, 16) + 1)):
                t[c] = chr(base + i)
    return t


def _literal(s: bytes) -> bytes:
    out, i = bytearray(), 1
    while i < len(s) - 1:
        c = s[i:i + 1]
        if c == b"\\":
            n = s[i + 1:i + 2]
            if n in _ESC:
                out += _ESC[n]; i += 2
            elif n.isdigit():
                m = re.match(rb"[0-7]{1,3}", s[i + 1:])
                out.append(int(m.group(0), 8) & 255); i += 1 + len(m.group(0))
            else:
                i += 2                                     # fin de línea escapado
        else:
            out += c; i += 1
    return bytes(out)


def _decodificar(crudo: bytes, tabla: dict[int, str] | None) -> str:
    if tabla is None:
        return crudo.decode("latin-1")
    dos = max(tabla, default=0) > 255 or len(crudo) % 2 == 0 and crudo[:1] == b"\x00"
    if dos:
        return "".join(tabla.get(int.from_bytes(crudo[i:i + 2], "big"), "") for i in range(0, len(crudo) - 1, 2))
    return "".join(tabla.get(b, "") for b in crudo)


def _objetos(datos: bytes) -> dict[int, bytes]:
    objs = {int(n): c for n, c in _OBJ.findall(datos)}
    for c in list(objs.values()):                          # objetos guardados dentro de otros (PDF 1.5 en adelante)
        if not re.search(rb"/Type\s*/ObjStm", c):
            continue
        flujo, primero = _flujo(c), re.search(rb"/First\s+(\d+)", c)
        if not flujo or not primero:
            continue
        ini = int(primero.group(1))
        nums = [int(x) for x in flujo[:ini].split()]
        pares = list(zip(nums[0::2], nums[1::2]))
        for i, (n, off) in enumerate(pares):
            fin = ini + pares[i + 1][1] if i + 1 < len(pares) else len(flujo)
            objs.setdefault(n, flujo[ini + off:fin])
    return objs


def texto(datos: bytes) -> str:
    objs = _objetos(datos)
    tablas = {}                                            # nombre de fuente → ToUnicode
    for c in objs.values():
        for nombre, num in re.findall(rb"/([^\s/<>\[\]()]+)\s+(\d+)\s+0\s+R", c):
            f = objs.get(int(num), b"")
            m = re.search(rb"/ToUnicode\s+(\d+)\s+0\s+R", f)
            if m and b"/Font" in f:
                flujo = _flujo(objs.get(int(m.group(1)), b""))
                if flujo:
                    tablas[nombre] = _cmap(flujo)
    pedazos = []                                           # (y, x, texto)
    for c in objs.values():
        if b"stream" not in c or b"/Length1" in c or b"/Subtype/Image" in c.replace(b" ", b""):
            continue
        flujo = _flujo(c)
        if not flujo or b"BT" not in flujo or b"beginbfchar" in flujo:
            continue
        pila, tabla, x, y, lx, ly, ld = [], None, 0.0, 0.0, 0.0, 0.0, 12.0
        for tok in _TOKEN.findall(flujo):
            if tok[:1] in b"(<[]/" or re.fullmatch(rb"[-+]?\d*\.?\d+", tok):
                pila.append(tok); continue
            op = tok
            num = lambda k: float(pila[k]) if len(pila) >= -k else 0.0
            if op == b"Tf" and len(pila) >= 2:
                tabla = tablas.get(pila[-2][1:])
            elif op == b"Tm" and len(pila) >= 6:
                x, y = lx, ly = num(-2), num(-1)
            elif op in (b"Td", b"TD") and len(pila) >= 2:
                lx, ly = lx + num(-2), ly + num(-1); x, y = lx, ly
                if op == b"TD":
                    ld = -num(-1)
            elif op == b"TL" and pila:
                ld = num(-1)
            elif op == b"T*":
                ly -= ld; x, y = lx, ly
            elif op in (b"Tj", b"TJ", b"'", b'"'):
                s = ""
                for p in pila:
                    if p[:1] == b"(":
                        s += _decodificar(_literal(p), tabla)
                    elif p[:1] == b"<":
                        s += _decodificar(bytes.fromhex(re.sub(rb"\s", b"", p[1:-1]).decode()), tabla)
                    elif re.fullmatch(rb"[-+]?\d*\.?\d+", p) and float(p) < -200:
                        s += " "
                if s.strip():
                    pedazos.append((round(y, 0), x, s))
            pila = []
    renglones: dict[float, list] = {}
    for y, x, s in pedazos:
        k = next((r for r in renglones if abs(r - y) <= 2), y)
        renglones.setdefault(k, []).append((x, s))
    # en estos PDF el eje y va hacia abajo (la página se voltea con cm): se ordena por y creciente
    return "\n".join("  ".join(s.strip() for _, s in sorted(v)) for _, v in sorted(renglones.items()))
