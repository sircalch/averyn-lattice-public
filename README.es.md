# Averyn Lattice (beta)

[![tests](https://github.com/sircalch/averyn-lattice-public/actions/workflows/tests.yml/badge.svg)](https://github.com/sircalch/averyn-lattice-public/actions/workflows/tests.yml)

[English](README.md) · **Español**

Programa de escritorio para Windows que sirve para abrir, ver, editar y convertir estructuras atómicas en tu propio equipo. Tus archivos no se suben a ningún servidor.

Código abierto bajo [Apache-2.0](LICENSE).

> Es una versión beta, sin firma digital y sin validación científica independiente. Conserva copias de tus archivos y comprueba los resultados antes de usarlos.

## Descargar

1. Abre la sección **Releases** de este repositorio y descarga `Averyn.Lattice_0.16.0_x64-setup.exe` (unos 3 MB).
2. Comprueba el archivo antes de abrirlo. En PowerShell, dentro de la carpeta de descargas:

   ```powershell
   Get-FileHash .\Averyn*setup.exe -Algorithm SHA256
   ```

   El resultado debe coincidir con el de [SHA256SUMS.txt](docs/SHA256SUMS.txt), sin distinguir mayúsculas. Si no coincide, no lo ejecutes.
3. Ejecútalo. Como el instalador no está firmado, Windows mostrará **«Windows protegió su PC»** con «Editor desconocido». Si el hash coincide, pulsa **Más información** y después **Ejecutar de todas formas**.

Sigue la [guía de inicio](docs/GUIA.md). Todo lo demás está en el [manual](docs/MANUAL.es.md).

## Qué hace

- Abre CIF, XYZ, extended XYZ, POSCAR, PDB, MOL/SDF, salidas de ORCA y Gaussian (geometrías y sus energías), densidades y orbitales (`.cube`, `CHGCAR`) y paquetes RO-Crate ZIP v1.
- Muestra la estructura en 3D, con inspector de celda y átomos, y dibuja densidades y orbitales como superficies.
- Edita átomos, genera superceldas, deshace y rehace.
- Mide distancias, ángulos y diedros, y describe el entorno de cada átomo: número de coordinación, τ₄, τ₅, distorsión y tablas en CSV. En cristales, con las incertidumbres del CIF.
- Superpone dos moléculas, como la de un cristal y la optimizada: RMSD y diferencias de distancias, ángulos y diedros.
- Encuentra los puentes de hidrógeno, los dibuja y escribe su tabla.
- Encuentra anillos apilados y contactos X–H···π, con sus distancias, desplazamientos y ángulos.
- Reúne los datos del cristal en la tabla que piden los artículos, lista para pegar en Word, y avisa si la masa, la densidad o los átomos no cuadran.
- Copia las tablas de distancias, ángulos, puentes de hidrógeno y contactos con formato de artículo y códigos de simetría.
- Ajusta planos por átomos: si un grupo es plano y qué ángulo forman dos, con incertidumbres.
- Dibuja planos cristalinos (hkl), con su separación y sus ángulos, también desde un pico del difractograma.
- Busca los huecos de un cristal: volumen, cavidades y canales, y las esferas que caben y que pueden atravesarlo.
- Dibuja elipsoides térmicos con la probabilidad que elijas, y moléculas enteras aunque la celda las corte. En cristales desordenados puede dejar solo la posición principal, también como estructura ordenada para calcular.
- Prepara archivos de entrada para ORCA, Gaussian, Quantum ESPRESSO y VASP.
- Averigua el grupo espacial de un cristal y exporta el CIF con su simetría o su celda primitiva.
- Anima las vibraciones y dibuja el espectro IR de una salida de ORCA o Gaussian.
- Simula el difractograma de polvo (rayos X) y lo compara con uno medido.
- Guarda proyectos y exporta a CIF, extended XYZ, POSCAR y MOL/SDF. Algunos formatos pierden información al convertir.
- Cálculos ASE/EMT: **experimentales** y opcionales. Requieren crear un entorno de cálculo que descarga paquetes de terceros.

## Requisitos

- Windows de 64 bits. Probado en Windows 11; no se ha probado en Windows 10.
- Microsoft Edge WebView2 (incluido en Windows 11). Si falta, el instalador lo descarga y necesita internet.
- No pide permisos de administrador.

El instalador y el desinstalador están en inglés. La aplicación está en español y en inglés.

## Informar de un error

Abre una incidencia en la pestaña **Issues**. Las incidencias son públicas: no adjuntes datos confidenciales ni sin publicar.

## Compilar desde el código

Requiere Node 22 o 24, Rust y las herramientas de compilación de C++ de Microsoft.

```powershell
npm ci
npm test
npm run tauri build -- --bundles nsis
```

Algunas pruebas se omiten porque necesitan datos de investigación que no se publican.

## Cómo citar

Si usas Averyn Lattice en un trabajo, cítalo con los datos de [CITATION.cff](CITATION.cff) e indica la versión.

DOI de la versión 0.16.0 beta: [10.5281/zenodo.25878661](https://doi.org/10.5281/zenodo.25878661). DOI que siempre apunta a la última versión: [10.5281/zenodo.25650402](https://doi.org/10.5281/zenodo.25650402).

## Apoyar el proyecto

Averyn Lattice es gratuito. Si te sirve, puedes apoyar su mantenimiento con un donativo en [Ko-fi](https://ko-fi.com/andresmonreal). Donar es voluntario y no desbloquea funciones.

## Licencia

[Apache-2.0](LICENSE): uso, modificación y redistribución libres, conservando los avisos. No incluye derechos sobre el nombre ni el logotipo. Los datos de ejemplo conservan sus propias condiciones. Los avisos de terceros se instalan con el programa (`THIRD_PARTY_NOTICES.txt`).
