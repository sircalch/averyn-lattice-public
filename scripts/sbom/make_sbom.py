#!/usr/bin/env python3
"""Genera el SBOM (CycloneDX 1.5) y el aviso de terceros de Averyn Lattice.

Entradas (locales, sin red): `cargo tree -e normal` para el objetivo x86_64-pc-windows-msvc
(conjunto distribuido: `cargo metadata` unifica caracteristicas entre plataformas y
sobreestima), `cargo metadata` (licencias y rutas), `npm ls --omit=dev --all --json`, los package.json de
node_modules y docs/sbom/python-runtime-licenses.json (instantanea de PyPI).

Salidas en docs/sbom:
  averyn-lattice.cdx.json    SBOM. scope: required (se distribuye), optional (PyPI,
                             lo instala el usuario), excluded (herramientas de build/dev)
  THIRD_PARTY_NOTICES.txt    lista de componentes y textos de licencia deduplicados

Uso:
  python make_sbom.py --auto            ejecuta cargo metadata y npm ls y escribe docs/sbom
  python make_sbom.py --auto --check    regenera en memoria y falla si difiere de lo commiteado
  python make_sbom.py <cargo-metadata.json> <npm-prod.json> <cargo-tree.txt> [--out docs/sbom]

--check ademas comprueba: todo componente distribuido tiene licencia declarada y texto,
todo texto esta asociado a un componente, el aviso nombra a todos y no hay purl
duplicados. Codigo de salida 1 si algo falla.
"""
import argparse
import hashlib
import json
import re
import sys
import tempfile
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UPSTREAM = ROOT / "docs" / "sbom" / "upstream-licenses"
LICENSE_NAMES = re.compile(r"^(licen[cs]e|copying|notice|unlicense)", re.I)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def license_files(directory: Path, name=None, version=None):
    """Archivos de licencia del paquete; si no trae ninguno, los recuperados de la fuente original."""
    def scan(d):
        if not d.is_dir():
            return []
        return sorted(
            p for p in d.iterdir()
            if p.is_file() and LICENSE_NAMES.match(p.name) and p.stat().st_size < 200_000
        )
    found = scan(directory)
    if not found and name:
        found = [f for f in scan(UPSTREAM / f"{name}-{version}") if f.name != "PROVENANCE.txt"]
    return found


def read_text(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace").replace("\r\n", "\n").strip()


def parse_cargo_tree(tree_path: Path):
    """{(nombre, version): es_proc_macro} del arbol normal para Windows. Ignora la raiz."""
    found = {}
    for line in tree_path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^([A-Za-z0-9_.\-]+) v(\S+)(.*)$", line.strip())
        if not m:
            continue
        name, ver, rest = m.groups()
        if "(proc-macro)" in rest:
            found[(name, ver)] = True
        else:
            found.setdefault((name, ver), False)
    return found


def rust_components(meta_path: Path, tree_path: Path):
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    root_name = next(p["name"] for p in meta["packages"] if p["id"] == meta["resolve"]["root"])
    tree = parse_cargo_tree(tree_path)
    tree.pop(next((k for k in tree if k[0] == root_name), None), None)
    by_key = {(p["name"], p["version"]): p for p in meta["packages"] if p["source"]}

    def entry(p, proc_macro=False):
        return {
            "ecosystem": "cargo",
            "name": p["name"],
            "version": p["version"],
            "license": p.get("license") or ("(archivo: %s)" % p["license_file"] if p.get("license_file") else None),
            "source": p.get("source") or "path",
            "dir": Path(p["manifest_path"]).parent,
            "repository": p.get("repository"),
            "proc_macro": proc_macro,
        }

    missing = sorted(set(tree) - set(by_key))
    if missing:
        sys.exit(f"cargo tree nombra paquetes que cargo metadata no conoce: {missing[:5]}")
    shipped = [entry(by_key[k], tree[k]) for k in sorted(tree)]
    excluded = [entry(by_key[k]) for k in sorted(set(by_key) - set(tree))]
    return shipped, excluded


def npm_entry(name, ver, resolved):
    d = ROOT / "node_modules" / name
    pj = json.loads((d / "package.json").read_text(encoding="utf-8"))
    if pj.get("version") != ver:
        sys.exit(f"npm: {name} instalado {pj.get('version')} != esperado {ver}")
    lic = pj.get("license")
    if isinstance(lic, dict):
        lic = lic.get("type")
    repo = pj.get("repository")
    return {
        "ecosystem": "npm", "name": name, "version": ver, "license": lic,
        "source": resolved, "dir": d, "repository": repo.get("url") if isinstance(repo, dict) else repo,
    }


def npm_components(npm_path: Path):
    tree = json.loads(npm_path.read_text(encoding="utf-8"))
    found = {}

    def walk(deps):
        for name, info in (deps or {}).items():
            found[(name, info.get("version"))] = info.get("resolved")
            walk(info.get("dependencies"))

    walk(tree.get("dependencies"))
    shipped = [npm_entry(n, v, r) for (n, v), r in sorted(found.items())]
    # Herramientas de compilacion directas (devDependencies): no se distribuyen.
    pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    excluded = []
    for name in sorted(pkg.get("devDependencies", {})):
        pj = json.loads((ROOT / "node_modules" / name / "package.json").read_text(encoding="utf-8"))
        excluded.append(npm_entry(name, pj["version"], None))
    return shipped, excluded


def python_components(snapshot: Path):
    data = json.loads(snapshot.read_text(encoding="utf-8"))
    return [
        {"ecosystem": "pypi", "name": c["name"], "version": c["version"], "license": c["license"],
         "declared": c["declared"], "source": f"https://pypi.org/project/{c['name']}/{c['version']}/"}
        for c in data["packages"]
    ]


def purl(c):
    name = c["name"]
    if c["ecosystem"] == "npm" and name.startswith("@"):
        name = "%40" + name[1:]
    return f"pkg:{c['ecosystem']}/{name}@{c['version']}"


def is_mpl(c):
    return bool(c["license"]) and "MPL-2.0" in c["license"]


def build(cargo_meta: Path, npm_prod: Path, cargo_tree: Path, out: Path):
    """Devuelve ({nombre: texto}, resumen, problemas) sin escribir nada."""
    rs, rs_x = rust_components(cargo_meta, cargo_tree)
    ns, ns_x = npm_components(npm_prod)
    shipped, excluded = rs + ns, rs_x + ns_x
    optional = python_components(out / "python-runtime-licenses.json")
    problems = []

    texts = {}      # hash -> (texto, [componentes])
    recovered = []  # componentes cuyo texto viene de docs/sbom/upstream-licenses
    for c in shipped:
        files = license_files(c["dir"], c["name"], c["version"])
        if not files:
            problems.append(f"sin texto de licencia: {c['name']} {c['version']}")
        elif not license_files(c["dir"]):
            recovered.append(c)
        for f in files:
            t = read_text(f)
            texts.setdefault(sha256(t.encode("utf-8")), (t, []))[1].append(f"{c['name']} {c['version']}")
        if not c["license"]:
            problems.append(f"sin licencia declarada: {c['name']} {c['version']}")

    lines = [
        "AVISOS DE TERCEROS - Averyn Lattice", "",
        "Esta aplicacion incluye los componentes de terceros listados abajo. Los textos",
        "de licencia se reproducen tal como los publica cada componente. Generado por",
        "scripts/sbom/make_sbom.py; es una revision tecnica, no asesoramiento legal.",
        "Averyn Lattice se distribuye bajo Apache-2.0 (LICENSE.txt, instalado con el programa).", "",
        "=" * 78, "COMPONENTES", "=" * 78,
    ]
    for c in shipped:
        lines.append(f"{c['name']} {c['version']} [{c['ecosystem']}] - {c['license'] or 'SIN LICENCIA DECLARADA'}")
    if recovered:
        lines += ["", "=" * 78, "TEXTOS RECUPERADOS DE LA FUENTE ORIGINAL", "=" * 78,
                  "El paquete publicado de estos componentes no incluye archivo de licencia; el texto",
                  "se tomo del repositorio indicado, en el commit del paquete (docs/sbom/upstream-licenses)."]
        for c in recovered:
            lines.append(f"{c['name']} {c['version']} - {c['license']} - {c.get('repository') or 'sin repositorio'}")
    mpl = [c for c in shipped if is_mpl(c)]
    if mpl:
        lines += ["", "=" * 78, "MPL-2.0: CODIGO FUENTE CUBIERTO", "=" * 78,
                  "Estos componentes se distribuyen en forma binaria, sin modificar, dentro del",
                  "ejecutable. Su codigo fuente esta disponible en:"]
        for c in mpl:
            lines.append(f"{c['name']} {c['version']} - https://crates.io/crates/{c['name']}/{c['version']} - {c.get('repository') or ''}")
    nsis = UPSTREAM / "installer-nsis-3.13"
    if (nsis / "COPYING").is_file():
        lines += ["", "=" * 78, "COMPONENTES DEL INSTALADOR (NSIS)", "=" * 78,
                  "El instalador Averyn Lattice_*_x64-setup.exe incluye NSIS 3.13 (stub, plugin System y modulo",
                  "de compresion LZMA) y el plugin nsis_tauri_utils de Tauri (MIT o Apache-2.0). Codigo fuente de",
                  "NSIS: https://nsis.sourceforge.io/Download . Textos tal como los publica cada proyecto:", "",
                  "--- NSIS: COPYING ---", read_text(nsis / "COPYING"), "",
                  "--- nsis_tauri_utils: LICENSE_MIT ---", read_text(nsis / "nsis-tauri-utils-LICENSE_MIT")]
    lines += ["", "=" * 78, "TEXTOS DE LICENCIA", "=" * 78]
    for h, (t, comps) in sorted(texts.items(), key=lambda kv: (-len(kv[1][1]), kv[0])):
        lines += ["", "-" * 78, "Aplica a: " + ", ".join(sorted(set(comps))), "-" * 78, t]
    notices = "\n".join(lines) + "\n"

    assigned = {n for _, comps in texts.values() for n in comps}
    for c in shipped:
        if f"{c['name']} {c['version']} [{c['ecosystem']}]" not in notices:
            problems.append(f"el aviso no nombra a {c['name']} {c['version']}")
        if f"{c['name']} {c['version']}" not in assigned:
            problems.append(f"componente sin texto asociado: {c['name']} {c['version']}")

    def comp(c, scope):
        e = {"type": "library", "bom-ref": purl(c), "name": c["name"], "version": c["version"],
             "purl": purl(c), "scope": scope}
        lic = c["license"]
        if lic:
            if lic.startswith("(archivo") or "LicenseRef" in lic:
                e["licenses"] = [{"license": {"name": lic}}]
            else:
                # Cargo antiguo usa "A/B" para "A OR B".
                e["licenses"] = [{"expression": re.sub(r"\s*/\s*", " OR ", lic)}]
        props = []
        if c.get("declared"):
            props.append({"name": "averyn:declared-license-text", "value": c["declared"]})
        if c.get("proc_macro"):
            props.append({"name": "averyn:kind", "value": "proc-macro: se ejecuta al compilar; su salida queda en el binario"})
        if props:
            e["properties"] = props
        if c.get("source") and str(c["source"]).startswith("http"):
            e["externalReferences"] = [{"type": "distribution", "url": c["source"]}]
        return e

    bom = {
        "bomFormat": "CycloneDX", "specVersion": "1.5", "version": 1,
        "metadata": {
            "component": {"type": "application", "bom-ref": "averyn-lattice", "name": "Averyn Lattice", "version": "0.1.0"},
            "properties": [
                {"name": "averyn:scope", "value": "required = se distribuye (Rust: `cargo tree -e normal` para x86_64-pc-windows-msvc, incluye proc-macros cuya salida queda en el binario; npm: produccion). optional = PyPI, lo instala el usuario y no se distribuye. excluded = herramientas de compilacion y desarrollo (crates de build/dev y devDependencies directas de npm), no se distribuyen"},
                {"name": "averyn:not-covered", "value": "NSIS y plantilla del instalador de Tauri, runtime de MSVC, WebView2 (no se incluye), excepciones de licencia por fichero fuente"},
            ],
        },
        "components": [comp(c, "required") for c in shipped] + [comp(c, "optional") for c in optional] + [comp(c, "excluded") for c in excluded],
    }
    refs = [c["bom-ref"] for c in bom["components"]]
    dup = sorted({r for r in refs if refs.count(r) > 1})
    if dup:
        problems.append(f"bom-ref duplicado: {dup}")
    files = {
        "THIRD_PARTY_NOTICES.txt": notices,
        "averyn-lattice.cdx.json": json.dumps(bom, indent=2, ensure_ascii=False) + "\n",
    }
    summary = {
        "distribuidos": len(shipped), "cargo": len(rs), "proc_macro": sum(1 for c in rs if c["proc_macro"]), "npm": len(ns), "opcionales_pypi": len(optional),
        "excluidos": len(excluded), "textos_unicos": len(texts), "recuperados_de_upstream": len(recovered),
        "mpl": len(mpl),
    }
    return files, summary, problems


def run(cmd, cwd):
    import shutil
    import subprocess
    exe = shutil.which(cmd[0])
    if not exe:
        sys.exit(f"no encuentro {cmd[0]} en PATH")
    r = subprocess.run([exe] + cmd[1:], cwd=cwd, capture_output=True, check=False)
    if r.returncode != 0:
        sys.exit(f"{' '.join(cmd)} fallo: {r.stderr.decode('utf-8', 'replace')[:400]}")
    return r.stdout


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cargo_meta", nargs="?")
    ap.add_argument("npm_prod", nargs="?")
    ap.add_argument("cargo_tree", nargs="?")
    ap.add_argument("--out", default=str(ROOT / "docs" / "sbom"))
    ap.add_argument("--auto", action="store_true")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    out = Path(args.out)

    tmp = Path(tempfile.mkdtemp(prefix="sbom-"))
    if args.auto:
        cm, npm, ct = tmp / "cargo-meta.json", tmp / "npm-prod.json", tmp / "cargo-tree.txt"
        ct.write_bytes(run(["cargo", "tree", "-e", "normal", "--target", "x86_64-pc-windows-msvc", "--offline", "--locked",
                            "--prefix", "none", "--format", "{p}"], ROOT / "src-tauri"))
        cm.write_bytes(run(["cargo", "metadata", "--format-version", "1", "--locked", "--offline",
                            "--filter-platform", "x86_64-pc-windows-msvc"], ROOT / "src-tauri"))
        npm.write_bytes(run(["npm", "ls", "--omit=dev", "--all", "--json"], ROOT))
    elif args.cargo_meta and args.npm_prod and args.cargo_tree:
        cm, npm, ct = Path(args.cargo_meta), Path(args.npm_prod), Path(args.cargo_tree)
    else:
        ap.error("indica --auto o los tres archivos de entrada")

    files, summary, problems = build(cm, npm, ct, out)
    print(summary)
    if args.check:
        for name, text in files.items():
            path = out / name
            current = path.read_bytes().decode("utf-8") if path.exists() else None
            if current != text:
                problems.append(f"{name} no coincide con lo regenerado")
        for p in problems:
            print("FALLO:", p)
        print("comprobacion:", "OK" if not problems else f"{len(problems)} problema(s)")
        sys.exit(1 if problems else 0)
    out.mkdir(parents=True, exist_ok=True)
    for name, text in files.items():
        (out / name).write_text(text, encoding="utf-8", newline="\n")
    for p in problems:
        print("AVISO:", p)
    print(f"escrito en {out}")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
