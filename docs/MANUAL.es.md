# Manual de usuario

[English](MANUAL.md) · **Español**

Para la versión 0.8.0 beta. ¿Primera vez? Empieza por la [guía de 5 minutos](GUIA.md).

Las capturas son de la misma interfaz abierta en un navegador; la ventana instalada puede verse un poco distinta.

## Contenido

1. [Abrir archivos](#1-abrir-archivos) · 2. [La ventana](#2-la-ventana) · 3. [La vista 3D](#3-la-vista-3d) · 4. [Figuras](#4-figuras) · 5. [Medir](#5-medir) · 6. [Editar](#6-editar) · 7. [Guardar y exportar](#7-guardar-y-exportar) · 8. [Otras herramientas](#8-otras-herramientas) · 9. [Límites](#9-límites)

## 1. Abrir archivos

![Pantalla inicial](images/es/01-start.png)

Pulsa **Abrir estructura** y elige un archivo: CIF, XYZ, extended XYZ, POSCAR/CONTCAR, PDB, MOL/SDF V2000, una salida de ORCA o Gaussian (`.out`, `.log`; cada geometría de una optimización es un cuadro), un proyecto guardado (`.avlattice.json`) o un ZIP RO-Crate de Averyn Lattice. Los botones de ejemplo cargan una estructura sin usar archivos tuyos. **ES / EN** cambia el idioma.

Tus archivos no salen del equipo. Un archivo que no se puede leer se rechaza con un mensaje que dice por qué. Lo que conserva y pierde cada formato está en [FORMATS.md](FORMATS.md) (en inglés).

## 2. La ventana

![Ventana principal](images/es/02-window.png)

Arriba: deshacer y rehacer, **Guardar proyecto** y **Exportar fuente original**. Debajo, el número de átomos, la composición y la celda. A la izquierda está la vista 3D con la lista de sitios atómicos debajo; a la derecha, cuatro pestañas: **Inspeccionar**, **Editar**, **Medir** y **Exportar**.

Selecciona un átomo en la vista o en la lista. **Inspeccionar** muestra sus coordenadas (cartesianas y fraccionarias), permite cambiar su elemento o posición y administra las conexiones explícitas.

## 3. La vista 3D

- **Rotar:** arrastra, o usa los botones ↶ ↷ de la vista.
- **Mover:** activa **Mover vista** y arrastra.
- **Acercar:** la barra **Zoom**.
- **Ajustar:** vuelve al encuadre inicial.
- **Mirar por:** x, y, z, o los ejes de celda a, b, c.
- **Representación:** esferas, bolas y varillas, o alambre.
- **Renderizador:** *3D instanciado (WebGL)* es el normal. *SVG compatible* es una alternativa más simple; los enlaces, poliedros, etiquetas y la imagen PNG necesitan WebGL.

Los colores de los elementos son los tradicionales CPK/Jmol.

Un archivo con varios cuadros (por ejemplo, una optimización) se abre en el último; los controles encima de la vista permiten cambiar de cuadro. Las medidas y exportaciones usan el cuadro que ves.

En una salida de ORCA o Gaussian, una gráfica bajo la vista muestra la energía de cada geometría, en kcal/mol sobre la más baja. Pulsa un punto para ver esa geometría; **Descargar datos (CSV)** guarda los números. En ORCA es la energía final *single point*; en Gaussian es la energía SCF, que no es la que se optimiza en cálculos post-HF.

## 4. Figuras

Cambian solo el dibujo y la imagen PNG. No se guardan ni se exportan con la estructura.

![Poliedros de coordinación](images/es/03-polyhedra.png)

- **Enlaces por distancia** une los átomos separados menos que la suma de sus radios covalentes más 0.4 Å, también a través de los bordes periódicos. Es una ayuda para dibujar, no un cálculo de enlaces químicos.
- **Poliedros** dibuja el poliedro de coordinación alrededor de cada metal (también Si, y P, S, As o Se rodeados de O o F) con 4 a 16 vecinos no metálicos, sin contar hidrógenos. Un sitio cuadrado plano aparece como un cuadrado. Revisa que los vecinos sean los que esperas.
- **Ocultar hidrógenos** los quita solo del dibujo. **Átomos visibles** hace lo mismo con cada uno de los demás elementos; los poliedros se conservan aunque ocultes los átomos de sus vértices.
- **Poliedros de** (cuando hay varios tipos) elige qué metales llevan poliedro.

![Etiquetas sobre la imagen](images/es/05-labels.png)

- **Distancias y ángulos sobre la imagen:** mide y pulsa **Anotar en la imagen**. El ángulo se dibuja con sus dos lados y un arco.
- **Nombrar átomo** escribe el nombre del átomo seleccionado; el botón de al lado quita todos.
- **Guardar ángulo** y **Usar ángulo guardado** repiten la misma vista en otra figura o estructura.
- **Guardar imagen PNG** crea la imagen de la vista actual, recortada a lo dibujado. **Tamaño** fija su lado largo (1000, 2000 o 4000 px) y **Fondo** puede ser blanco o transparente.

## 5. Medir

![Medir una distancia](images/es/04-measure.png)

En **Medir**, pulsa **Medir distancia** y elige dos átomos, o **Medir ángulo** y elige tres (el segundo es el vértice). Las distancias van en Å y los ángulos en grados.

Por defecto la medida es directa, entre las posiciones que se ven. **Usar imágenes periódicas** toma la distancia más corta a través de los bordes periódicos.

## 6. Editar

![Pestaña Editar](images/es/06-edit.png)

- **Añadir átomo** con su elemento y posición cartesiana; en **Inspeccionar** se cambia o elimina el seleccionado.
- **Supercelda:** repite una celda totalmente periódica en a, b y c, o con una matriz entera 3×3.
- **Superficies:** construye una lámina (slab) a partir de índices de Miller, con número de capas y vacío por lado. Si hay más de un corte posible, **Terminación** permite elegirlo: cada opción indica los planos de átomos de abajo y de arriba. Algunas opciones pueden ser equivalentes por simetría y no se evalúa su estabilidad.
- **Grupos:** marca átomos en la lista para trasladarlos, rotarlos o duplicarlos juntos.

Las ediciones son geométricas: no se comprueban solapamientos, validez química, energía ni estabilidad. Se pueden deshacer y rehacer.

## 7. Guardar y exportar

![Pestaña Exportar](images/es/07-export.png)

- **Guardar proyecto** conserva la estructura, el archivo original y el historial de cambios en `.avlattice.json`. Úsalo para continuar después.
- **Exportar fuente original** devuelve el archivo que abriste, sin tus cambios.
- Pestaña **Exportar:** extXYZ, POSCAR, MOL/SDF o un paquete de intercambio con la estructura editada. Abre **Qué se conserva y qué se pierde** antes de elegir formato.

Si cierras sin guardar, al volver puede ofrecer **Restaurar borrador**. No lo uses como copia de seguridad.

## 8. Otras herramientas

- **Comparar proteínas:** carga dos archivos CIF o PDB y muestra el alineamiento, la superposición y las diferencias por residuo.
- **Espacio científico:** registra materiales, cálculos, informes y evidencia.
- **Cálculos ASE/EMT:** experimentales. Necesitan un entorno de cálculo que descarga paquetes de terceros, y EMT solo tiene sentido para unos pocos metales.

## 9. Límites

- Archivos de hasta 4 MiB y estructuras de hasta 5,000 átomos.
- No se manejan las conformaciones alternativas en PDBx/mmCIF; esos archivos se rechazan.
- Es una beta sin validación científica independiente. Lo comparado contra ASE está en [validation/RESULTS.md](../validation/RESULTS.md) (en inglés).
