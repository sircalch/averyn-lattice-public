#!/usr/bin/env python3
"""Contrasta el SBOM con un ejecutable ya compilado.

El binario conserva rutas de fuente de los crates (`.../registry/src/<indice>/<nombre>-<version>/...`)
en sus mensajes de panic y de depuracion. Este script las extrae y comprueba que:

  - todo crate observado en el binario esta en el SBOM con scope `required`;
  - ningun crate observado figura en el SBOM como `excluded`.

La comprobacion es unilateral: un crate enlazado sin ninguna cadena de ruta no se ve. Sirve para
detectar que el SBOM se QUEDE CORTO, no para demostrar que esta completo.

Uso: python verify_binary_crates.py <ejecutable.exe> [--sbom docs/sbom/averyn-lattice.cdx.json]
Codigo de salida 1 si hay discrepancias.
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PATH_RE = re.compile(rb"registry[/\\]src[/\\][^/\\\x00]+[/\\]([A-Za-z0-9_.\-]+?)-(\d+\.\d+\.\d+[A-Za-z0-9.+\-]*)[/\\]")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("exe")
    ap.add_argument("--sbom", default=str(ROOT / "docs" / "sbom" / "averyn-lattice.cdx.json"))
    args = ap.parse_args()
    data = Path(args.exe).read_bytes()
    seen = {(m.group(1).decode(), m.group(2).decode()) for m in PATH_RE.finditer(data)}
    bom = json.loads(Path(args.sbom).read_text(encoding="utf-8"))
    scopes = {}
    for c in bom["components"]:
        if c["purl"].startswith("pkg:cargo/"):
            scopes[(c["name"], c["version"])] = c["scope"]
    not_required = sorted((k, scopes.get(k, "ausente")) for k in seen if scopes.get(k) != "required")
    required_seen = sum(1 for k in seen if scopes.get(k) == "required")
    required_total = sum(1 for v in scopes.values() if v == "required")
    print(f"crates observados en el binario: {len(seen)}; con scope required: {required_seen} de {required_total} del SBOM")
    for (name, ver), scope in not_required:
        print(f"FALLO: {name} {ver} esta en el binario y en el SBOM figura como {scope}")
    sys.exit(1 if not_required else 0)


if __name__ == "__main__":
    main()
