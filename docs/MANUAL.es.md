# Manual de usuario

[English](MANUAL.md) · **Español**

Para la versión 0.16.0 beta. ¿Primera vez? Empieza por la [guía de 5 minutos](GUIA.md).

Las capturas son de la misma interfaz abierta en un navegador; la ventana instalada puede verse un poco distinta.

## Contenido

1. [Abrir archivos](#1-abrir-archivos) · 2. [La ventana](#2-la-ventana) · 3. [La vista 3D](#3-la-vista-3d) · 4. [Figuras](#4-figuras) · 5. [Medir](#5-medir) · 6. [Editar](#6-editar) · 7. [Guardar y exportar](#7-guardar-y-exportar) · 8. [Otras herramientas](#8-otras-herramientas) · 9. [Límites](#9-límites)

## 1. Abrir archivos

![Pantalla inicial](images/es/01-start.png)

Pulsa **Abrir estructura** y elige un archivo: CIF, XYZ, extended XYZ, POSCAR/CONTCAR, PDB, MOL/SDF, una salida de ORCA o Gaussian (`.out`, `.log`; cada geometría de una optimización es un cuadro), una rejilla de densidad u orbital (`.cube`, o `CHGCAR`, `LOCPOT` y similares de VASP), un proyecto guardado (`.avlattice.json`) o un ZIP RO-Crate de Averyn Lattice. Los botones de ejemplo cargan una estructura sin usar archivos tuyos. El botón **English**, arriba a la derecha, cambia el idioma.

También se abren los archivos de estructura comprimidos con gzip (`.gz`). Si un SDF tiene varias moléculas, o un CIF varias estructuras, elige cuál ver en la lista que aparece encima de la vista.

![Selector de moléculas de un SDF](images/es/13-records.png)

Tus archivos no salen del equipo. Un archivo que no se puede leer se rechaza con un mensaje que dice por qué. Lo que conserva y pierde cada formato está en [FORMATS.md](FORMATS.md) (en inglés).

Si un CIF dice su grupo espacial pero no trae las operaciones de simetría, la celda se completa a partir del nombre. Cuando el nombre no basta para hacerlo con seguridad, solo se muestran los átomos escritos. **Notas del lector** dice qué se hizo en cada caso.

Si dos átomos están a menos de 0.5 Å, un aviso sobre la vista dice cuáles son. Suele ser un átomo repetido o un error del archivo. Las especies que comparten un sitio con ocupación parcial no cuentan.

## 2. La ventana

![Ventana principal](images/es/02-window.png)

- **Menú y barra de herramientas:** abrir, guardar el proyecto, descargar el archivo original, deshacer y rehacer. Atajos: Ctrl+O, Ctrl+S, Ctrl+Z y Ctrl+Y.
- **Izquierda:** las opciones de la vista y la lista de átomos.
- **Centro:** la vista 3D con su propia barra. Deja el puntero sobre un icono para ver su nombre.
- **Derecha:** cuatro pestañas, **Inspeccionar**, **Editar**, **Medir** y **Exportar**.
- **Abajo:** el número de átomos, la composición, la celda y el átomo seleccionado.

Selecciona un átomo en la vista o en la lista. **Inspeccionar** muestra sus coordenadas (cartesianas y fraccionarias), permite cambiar su elemento o posición y administra las conexiones explícitas.

## 3. La vista 3D

- **Rotar:** arrastra, o usa los botones de giro.
- **Mover:** arrastra con el botón derecho o con Mayús, o activa **Mover vista**.
- **Acercar:** la rueda del ratón o la barra de zoom.
- **Ajustar y centrar:** vuelve al encuadre inicial.
- **Mirar por un eje:** los botones x, y, z y, si hay celda, a, b, c. La esquina inferior izquierda muestra hacia dónde apunta cada eje.
- **Representación:** esferas (radios de van der Waals de Alvarez, 2013), bolas y varillas (tamaños proporcionales al radio covalente), alambre o, si el archivo trae los datos, elipsoides térmicos (ver [Figuras](#4-figuras)).
- **Mostrar** (con celda): *Celda* deja los átomos donde están en el archivo. *Moléculas enteras* junta las que corta el borde de la celda, moviendo átomos celdas completas. *Una molécula* deja solo la del átomo seleccionado, sin la celda; para ver otra, selecciona uno de sus átomos en la lista. Solo cambia el dibujo: las coordenadas y exportaciones son las mismas. Si los enlaces siguen de una celda a otra, como en NaCl, no hay moléculas y los átomos no se mueven.
- **Repetir átomos en las caras:** dibuja también las copias periódicas de los átomos que están en una cara, arista o vértice de la celda. Son solo dibujo: no cuentan como átomos ni se exportan, y al pulsar una se selecciona el átomo original.
- **Profundidad:** aclara lo que está más lejos.
- **Renderizador** (en **Imagen y renderizador**): *3D instanciado (WebGL)* es el normal. *SVG compatible* es una alternativa más simple; los enlaces, poliedros, superficies, etiquetas, copias en las caras y la imagen PNG necesitan WebGL.

Los colores de los elementos son los tradicionales CPK/Jmol.

Un archivo con varios cuadros (por ejemplo, una optimización) se abre en el último; los controles encima de la vista permiten cambiar de cuadro. Las medidas y exportaciones usan el cuadro que ves.

En una salida de ORCA o Gaussian, una gráfica bajo la vista muestra la energía de cada geometría, en kcal/mol sobre la más baja. Pulsa un punto para ver esa geometría; **Descargar datos (CSV)** guarda los números. En ORCA es la energía final *single point*; en Gaussian es la energía SCF, que no es la que se optimiza en cálculos post-HF.

### Preparar un cálculo

![Entrada de ORCA para el agua](images/es/12-input.png)

En **Exportar**, **Preparar un cálculo** escribe la entrada para el programa que elijas con la estructura que ves. Lattice no lanza el cálculo: descarga el archivo y ejecútalo donde siempre.

- **ORCA y Gaussian:** elige el cálculo, el método, la base, la carga, la multiplicidad, el disolvente, los procesos y la memoria. El método y la base admiten cualquier palabra clave del programa. Si la multiplicidad no es posible con ese número de electrones, te avisa.
- **Quantum ESPRESSO y VASP:** solo para cristales. La malla de puntos k se calcula a partir de la distancia que indiques; si hay un hueco de 7 Å o más, como en una lámina, se usa un solo punto en esa dirección. Para VASP se escriben INCAR, KPOINTS y POSCAR.
- No se incluyen pseudopotenciales ni POTCAR. Tampoco se escriben restricciones, magnetismo átomo a átomo ni correcciones como DFT+U: añádelos a mano.
- Los valores que aparecen son un punto de partida, no una recomendación para tu sistema.
- No se puede preparar un cálculo con átomos encimados o con ocupación parcial.

**Una sola molécula de un cristal.** ORCA y Gaussian calculan moléculas sueltas, no cristales. Con un cristal abierto, **Átomos** escribe solo la molécula del átomo seleccionado, en una pieza aunque la celda la corte. Selecciona otro átomo para cambiar de molécula, o elige **Toda la celda**.

![Entrada de ORCA para una molécula de un cristal](images/es/18-one-molecule.png)

- Las moléculas se separan por distancia, como en la vista. En redes, capas y cadenas sin fin solo se ofrece toda la celda.
- Si la molécula es un ion, escribe su carga. Un aviso sale si el número de electrones es impar, pero no puede reconocer todos los iones.
- Basta con que la molécula no tenga átomos parciales, aunque el disolvente sí los tenga.
- Si el archivo trae menos átomos que su fórmula, un aviso dice cuáles faltan. Suelen ser hidrógenos, y sin ellos el cálculo no es válido.

**Cristales desordenados.** Si el CIF declara posiciones alternativas, encima aparece **Cristal desordenado**. El botón **Dejar solo la posición principal** convierte la alternativa más ocupada en una estructura con átomos completos, con la que ya se puede calcular, medir y exportar.

![Panel para ordenar un cristal desordenado](images/es/17-ordering.png)

- Hazlo antes de cualquier otro cambio. Se puede deshacer y se guarda en el proyecto; ese proyecto no se abre con la versión 0.12.0 ni anteriores.
- Antes de aceptar, mira si cambia la composición de la celda. Cambia si las alternativas tienen átomos distintos, si comparten sitio dos elementos o si un disolvente no está en todas las celdas.
- El resultado es una de las disposiciones posibles, igual en todas las celdas, no el promedio del cristal. Dilo al publicar.
- Los átomos parciales que el archivo no asigna a ninguna alternativa se quedan como están: decídelos a mano.
- Revisa los hidrógenos cercanos entre moléculas y optimiza la geometría antes de usar la energía.

### Grupo espacial

![Simetría encontrada en el rutilo](images/es/11-symmetry.png)

En **Inspeccionar**, **Buscar simetría** averigua el grupo espacial a partir de las posiciones de los átomos, aunque el archivo no lo diga. Muestra también la celda convencional, los átomos no equivalentes y los de la celda primitiva.

- **Tolerancia** es cuánto puede apartarse un átomo de su posición simétrica. Usa 0.01 Å para datos experimentales o cálculos bien optimizados y súbela si la geometría tiene ruido. Un valor grande puede dar más simetría de la real.
- Dos átomos solo se consideran equivalentes si tienen el mismo elemento, isótopo y ocupancia. No se tiene en cuenta el magnetismo.
- **CIF con simetría** guarda la celda convencional con su grupo, las operaciones y un átomo de cada conjunto equivalente, colocado exactamente en su posición simétrica. **Celda primitiva (CIF)** guarda la celda más pequeña, útil para calcular más rápido.
- Funciona con cristales periódicos en los tres ejes, de hasta 2000 átomos por celda.

### Datos del cristal

![Tabla de datos del cristal (COD 2208076)](images/es/26-crystal-data.png)

En **Inspeccionar**, **Datos del cristal** reúne los datos que un artículo o una tesis pone en su tabla cristalográfica: fórmula, celda, grupo espacial, densidad, medida y refinamiento.

- **Copiar tabla** la deja lista para pegar en Word, con subíndices y cursivas. **Tabla (CSV)** la guarda, e indica qué valores son del archivo y cuáles calculados.
- Los valores se escriben como están en el archivo, con sus incertidumbres. Los textos libres, como el color, no se traducen.
- Los marcados con † no están en el archivo y se calculan con la fórmula y la celda. Si no hay fórmula, se usan los átomos de la celda.
- Un aviso señala lo que no cuadra: la masa, la densidad, el volumen, el sistema cristalino o los átomos de la celda frente a los de la fórmula. Muchas veces son hidrógenos o disolvente que no se localizaron; compruébalo antes de calcular o publicar.
- *μ* y *F*(000) se copian del archivo; no se calculan ni se comprueban.
- Después de editar la estructura solo se muestran valores calculados, porque los del archivo describen la original.

### Vibraciones y espectro IR

![Vibración del agua](images/es/10-vibrations.png)

Si la salida de ORCA o Gaussian trae un cálculo de frecuencias, se abre este panel (también en **Herramientas**). Al cerrarlo vuelve la gráfica de energía.

- Elige una vibración en la lista, con **‹** y **›**, o pulsando una banda del espectro. Los átomos se mueven en la vista 3D y las **Flechas** muestran la dirección de cada uno. La **Amplitud** es solo para verlo bien: no es la amplitud real.
- **Pausar** deja la molécula en reposo con las flechas, útil para guardar una imagen.
- Las frecuencias imaginarias se escriben con una **i**. **Geometría desplazada (XYZ)** guarda la estructura movida a lo largo de la vibración elegida, para reoptimizar desde ahí.
- El espectro usa las intensidades IR del archivo y bandas lorentzianas con la **Anchura** que elijas. **Escala** multiplica las frecuencias; el valor adecuado depende del método y la base. La altura es relativa.
- Se usa el último cálculo de frecuencias del archivo. Las vibraciones no se guardan en el proyecto.

## 4. Figuras

Cambian solo el dibujo y la imagen PNG. No se guardan ni se exportan con la estructura.

![Poliedros de coordinación](images/es/03-polyhedra.png)

- **Enlaces por distancia** une los átomos separados menos que la suma de sus radios covalentes más 0.4 Å, y se activa solo al abrir estructuras de hasta 2000 átomos. En un compuesto no se dibujan los contactos entre metales, salvo que marques **También entre metales**. Si quitas **Repetir átomos en las caras**, los enlaces que cruzan el borde se dibujan como medias varillas. Es una ayuda para dibujar, no un cálculo de enlaces químicos.
- **Poliedros** dibuja el poliedro de coordinación alrededor de cada metal (también Si, y P, S, As o Se rodeados de O o F) con 4 a 16 vecinos no metálicos, sin contar hidrógenos. Un sitio cuadrado plano aparece como un cuadrado. Revisa que los vecinos sean los que esperas.
- **Ocultar hidrógenos** los quita solo del dibujo. **Átomos visibles** hace lo mismo con cada uno de los demás elementos; los poliedros se conservan aunque ocultes los átomos de sus vértices.
- **Poliedros de** (cuando hay varios tipos) elige qué metales llevan poliedro.

![Elipsoides térmicos de una molécula](images/es/15-ellipsoids.png)

- **Elipsoides térmicos** (en **Representación**) dibuja cuánto y hacia dónde vibra cada átomo, como ORTEP. Aparece si el CIF, mmCIF o PDB trae desplazamientos anisótropos. **Probabilidad** es la de encontrar el átomo dentro de su elipsoide; lo habitual es 50 %, y debe decirse en el pie de figura. Las líneas negras son las tres elipses principales.
- Los hidrógenos se dibujan como esferas pequeñas de tamaño fijo, salvo que lo desmarques. Un átomo sin datos, o con datos que no dan un elipsoide, también, y se avisa cuáles son.
- Al seleccionar un átomo se ven su U<sub>eq</sub> y la longitud de sus tres ejes. Si editas la estructura los elipsoides dejan de estar disponibles, porque describen los átomos medidos.

![Cristal desordenado con solo la posición principal](images/es/16-disorder.png)

- **Desorden: solo la posición principal** aparece si el CIF declara posiciones alternativas (grupos de desorden). Deja en cada lugar la alternativa más ocupada, dibujada con átomos completos; si dos tienen la misma ocupación, la de número de grupo menor. Dilo en el pie de figura. Con la opción apagada se ven todas, sin enlaces entre una alternativa y otra. Si editas la estructura, estas reglas dejan de aplicarse.

![Orbital dibujado como superficie](images/es/08-surface.png)

- **Superficie de la rejilla** (al abrir un archivo `.cube` o de VASP) dibuja los puntos donde la densidad o el orbital vale el **Isovalor**. Escríbelo o usa la barra. El valor inicial es solo un punto de partida: indica en tu figura el que uses. Si hay valores negativos, su parte se dibuja con otro color. **Opacidad** y los dos colores se pueden cambiar.
- **Datos** elige entre varios orbitales, o entre la densidad total y la de espín.
- Debajo aparecen el tamaño de la rejilla, sus valores extremos y la integral. En una densidad electrónica, la integral debe acercarse al número de electrones del cálculo; en un orbital, la del cuadrado debe acercarse a 1.
- **La rejilla es la celda de un cristal** añade la celda a un `.cube`, porque el formato no dice si es periódico.
- La superficie se oculta si cambias la estructura, porque la rejilla corresponde a los átomos originales. La rejilla no se guarda en el proyecto: para volver a verla, abre de nuevo el archivo.

![Etiquetas sobre la imagen](images/es/05-labels.png)

- **Distancias y ángulos sobre la imagen:** mide y pulsa **Anotar en la imagen**. El ángulo se dibuja con sus dos lados y un arco.
- **Nombrar átomo** escribe el nombre del átomo seleccionado; **Quitar nombres** los borra todos.
- **Guardar ángulo** y **Usar ángulo guardado** repiten la misma vista en otra figura o estructura.
- **Guardar imagen PNG** crea la imagen de la vista actual, recortada a lo dibujado. En **Imagen y renderizador**, **Tamaño** fija su lado largo (1000, 2000 o 4000 px) y **Fondo** puede ser blanco o transparente.

## 5. Medir

La pestaña tiene una sección para cada tipo de medida. Pulsa su título para abrirla o cerrarla; la app recuerda cómo la dejaste. El número de la derecha dice cuántos resultados hay.

![Medir una distancia](images/es/04-measure.png)

En **Medir**, pulsa **Medir distancia** y elige dos átomos, **Medir ángulo** y elige tres (el segundo es el vértice), o **Medir diedro** y elige cuatro seguidos. Las distancias van en Å y los ángulos en grados; el diedro va de −180° a 180°.

Por defecto la medida es directa, entre las posiciones que se ven. **Usar imágenes periódicas** toma la distancia más corta a través de los bordes periódicos.

**Incertidumbre.** Si el CIF da las incertidumbres de las coordenadas, la medida lleva la suya entre paréntesis, en las últimas cifras: 1.2049(16) Å es 1.2049 ± 0.0016 Å. También sale en las anotaciones de la imagen.

![Distancia y ángulo con su incertidumbre](images/es/19-uncertainty.png)

- Se calcula con las incertidumbres de los átomos y de la celda, y tiene en cuenta la simetría. El CIF no da las correlaciones entre átomos, así que puede diferir algo de la que calculó el programa de refinamiento. Si el CIF trae su propia tabla de distancias, publica esa.
- No aparece si la simetría fija el valor, si un átomo se colocó por geometría (la mayoría de los hidrógenos), si tres átomos están casi en línea al medir un diedro, o si editaste la estructura.

**Entorno del átomo** muestra los vecinos del átomo seleccionado, también los de las celdas vecinas:

![Entorno de un átomo de zinc](images/es/14-environment.png)

- El **número de coordinación**, cada distancia y cada ángulo. Los vecinos se eligen por distancia (suma de radios covalentes + 0.4 Å); si no te convence el criterio, escribe tu **distancia máxima**.
- **Distorsión de distancias**: media de |l − l̄| / l̄. Es 0 si todas son iguales.
- **τ₄**, con cuatro vecinos: 1 es un tetraedro y 0 un plano cuadrado. **τ₅**, con cinco: 1 es una bipirámide trigonal y 0 una pirámide cuadrada.
- **Varianza angular**, en un octaedro: desviación de sus 12 ángulos respecto a 90°.
- **Distancias (CSV)** y **Ángulos (CSV)** guardan las tablas para Excel u otro programa; con **Todos los átomos**, las de la estructura completa. Si el CIF tiene incertidumbres, una columna las da: vacía si no se puede calcular y 0 si la simetría fija el valor.

**Copiar tabla** deja cada tabla de esta pestaña lista para pegar en un artículo: distancias y ángulos, puentes de hidrógeno, contactos entre anillos y planos por átomos.

![Tablas copiadas, abiertas en Word (COD 2208076)](images/es/27-article-tables.png)

- En un cristal sin editar, los átomos llevan la etiqueta del archivo y un número romano si son una copia por simetría; la operación de cada uno está al pie.
- Con **Todos los átomos**, cada distancia independiente sale una vez, sin los hidrógenos. Para incluirlos, usa el CSV o copia la tabla de un solo átomo.
- En un cristal desordenado no salen los enlaces entre alternativas que nunca están juntas; el CSV sí los tiene.
- Una tabla de más de 2000 filas solo se guarda en CSV.

**Puentes de hidrógeno**, más abajo, los encuentra y da su tabla D–H···A: distancias, ángulo y, si el CIF las permite, incertidumbres.

![Puentes de hidrógeno entre moléculas](images/es/20-hydrogen-bonds.png)

- **Dibujar** los marca en la vista con líneas de puntos. Con **Mostrar: Una molécula** aparecen también las moléculas que unen. Si ocultas los hidrógenos, la línea va del donador al aceptor.
- Se cuentan si H···A es menor que la suma de radios de van der Waals (Alvarez, 2013) y el ángulo es de 110° o más. Los donadores son N, O y F; **También C–H···A** añade los contactos débiles del carbono.
- Aceptores: N, O, F, S, Cl, Se, Br y I. No se cuenta un nitrógeno sin par libre, como el de un amonio o una amida.
- En un cristal tal como viene en su CIF, cada hidrógeno del archivo sale una vez, con la operación de simetría del aceptor. En cualquier otra estructura salen todos.
- Hacen falta los hidrógenos en el archivo, y es un criterio geométrico: no dice nada de la energía. Pulsa una fila para seleccionar su hidrógeno.

**Contactos entre anillos** busca anillos apilados (π···π) y grupos X–H que apuntan a un anillo (X–H···π).

![Moléculas apiladas por sus anillos](images/es/22-ring-contacts.png)

- **Cg** es el centro de un anillo plano de 5 o 6 átomos. Debajo de las tablas se dice qué átomos forman cada uno. Se incluyen los aromáticos y otros insaturados; ningún átomo del anillo puede tener más de tres vecinos, sin contar metales.
- **Apilados**: distancia entre centros (hasta 4.5 Å), distancia del centro del segundo al plano del primero, desplazamiento lateral y ángulo entre planos (hasta 20°). La línea entre centros se aparta 45° o menos de la perpendicular. El CSV da la separación y el desplazamiento vistos desde los dos anillos.
- **X–H···π**, con X = C, N u O: H···Cg de hasta 3 Å, a 30° o menos de la perpendicular, y ángulo en el hidrógeno de 110° o más.
- Pulsa una fila para seleccionar su átomo y marca **Dibujar**. Con **Mostrar: Una molécula** aparecen las moléculas vecinas.
- En un cristal tal como viene en su CIF, cada contacto sale una vez, con la operación de simetría del segundo anillo y las incertidumbres que el archivo permita.
- No se cuentan los dos anillos unidos a un mismo metal, como en el ferroceno, ni los contactos entre alternativas distintas de un cristal desordenado. El criterio es geométrico: no dice nada de la energía.

**Planos por átomos** dice si un grupo de átomos es plano y qué ángulo forman dos grupos.

![Ángulo entre los planos de dos anillos (COD 7049458)](images/es/25-mean-planes.png)

- Pulsa **Elegir átomos**, selecciona tres o más en la vista o en la lista y pulsa **Crear plano**. También sirven los átomos marcados en la lista. Caben cuatro planos.
- De cada plano se da la distancia de cada átomo (el signo es el lado), la distancia media cuadrática (rms) y el ángulo con el primero. Si seleccionas otro átomo, sale también su distancia al plano, medida desde su imagen más cercana.
- Con las incertidumbres del CIF, se dan las de las distancias y los ángulos.
- Es el plano de mínimos cuadrados con todos los átomos igual de importantes. Un programa que los pese, como SHELXL, puede dar cifras algo distintas.
- Si los átomos están en línea, o repartidos por igual como en un tetraedro, no hay un plano único y la app no lo crea.

**Planos (hkl)** dibuja hasta cuatro familias de planos cristalinos sobre la celda.

![Planos (1 1 1) y (2 0 0) de la halita](images/es/23-lattice-planes.png)

- Escribe h, k y l y pulsa **Dibujar**. También puedes pulsar un pico del difractograma; si reúne varias familias, se dibuja la primera.
- De cada familia se da la separación d, el ángulo 2θ para Cu Kα₁, el ángulo con la primera y la distancia del átomo seleccionado al plano más cercano.
- **De frente** y **De canto** giran la vista. **Solo por** (átomo) deja un único plano, el que pasa por el átomo seleccionado; **Todos** vuelve a la familia.
- Los índices son los de la celda actual: si creas una supercelda, los planos se quitan. Los que solo tocan una arista o una esquina de la celda no se dibujan.

**Huecos** busca el espacio libre de un cristal: hace rodar una esfera (la sonda) entre los átomos.

![Canales de un cristal (COD 7049458) a lo largo de c](images/es/24-voids.png)

- Escribe el radio de la sonda y pulsa **Calcular**. 1.2 Å es lo usual en cristalografía; para un gas concreto, usa el suyo.
- Se da el volumen que la sonda llena por celda, en Å³ y en tanto por ciento, y cada hueco por separado: cavidad cerrada, canal (con su dirección), capa o red en las tres direcciones. Los huecos iguales van juntos, con «× 2», por ejemplo.
- **Esfera** es el diámetro de la mayor que cabe en ese hueco. Debajo están la mayor que cabe en todo el cristal y la mayor que puede atravesarlo sin fin.
- **Calcular sin** deja fuera las moléculas sueltas que marques, como el disolvente, y así mide el sitio que ocupan. Solo afecta a este cálculo.
- Los átomos son esferas con el radio de van der Waals de Alvarez (2013). Otros programas usan otros radios, sobre todo en los metales, y dan otros volúmenes: compara solo resultados con los mismos radios.
- Donde dos huecos se solapan sin que la sonda pueda pasar, cada punto cuenta para el más cercano. Por eso puede haber huecos con menos volumen que la propia sonda.
- Los átomos con ocupación parcial cuentan como enteros. Si faltan los hidrógenos, los huecos salen mayores. Al cambiar la estructura hay que volver a calcular.

**Herramientas → Comparar moléculas** superpone otra molécula sobre la del átomo seleccionado: por ejemplo, la optimizada sobre la del cristal.

![Molécula de un cristal y la misma optimizada](images/es/21-compare-molecules.png)

- **Con un archivo…** abre la otra: CIF, XYZ, PDB, MOL/SDF, POSCAR o una salida de ORCA o Gaussian (su última geometría). **Con otra de este cristal** usa otra molécula independiente del mismo archivo.
- Los átomos se emparejan por elemento y enlaces, sin importar su orden. Si hay varias formas equivalentes, se elige la de menor RMSD; si son miles, se busca entre las más prometedoras y se avisa.
- El **RMSD** cuenta los átomos que no son hidrógeno, todos con el mismo peso. Aparte se da con hidrógenos, si son los mismos.
- La otra molécula se dibuja en magenta. Debajo salen las mayores diferencias; Δ es la otra menos la abierta. **Tabla completa (CSV)** las tiene todas, con las incertidumbres del CIF si las hay.
- Un cristal con centro de inversión contiene las dos manos de una molécula quiral. Si encaja mejor la otra, se avisa: marca **Su imagen especular**.
- En un cristal desordenado se compara la posición principal. Las cadenas, capas y redes no se pueden comparar.
- Si los enlaces por distancia no son los mismos, los átomos se emparejan por su orden en los archivos, y se avisa.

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
- Pestaña **Exportar:** CIF, extXYZ, POSCAR, MOL/SDF o un paquete de intercambio con la estructura editada. Abre **Qué se conserva y qué se pierde** antes de elegir formato.

Si cierras sin guardar, al volver puede ofrecer **Restaurar borrador**. No lo uses como copia de seguridad.

## 8. Otras herramientas

![Difractograma de polvo](images/es/09-powder.png)

- **Difractograma de polvo** (menú **Herramientas**, con un cristal abierto): simula el difractograma de rayos X y se actualiza al editar la estructura.
  - Elige la radiación, el intervalo de 2θ, la anchura de los picos y el parámetro de desplazamiento atómico **B**, igual para todos los átomos. Con B = 0 los átomos no vibran y los picos de ángulo alto salen más intensos que en la realidad.
  - Pasa el puntero sobre un pico para ver sus índices, 2θ, *d*, intensidad y multiplicidad. Si coinciden varias reflexiones, se nombra una de ellas; en una celda cúbica, una de cada familia.
  - **Superponer medido…** dibuja encima tu difractograma: un archivo de texto con dos columnas, 2θ e intensidad. Cada curva se escala a su máximo; no se ajusta ni se resta el fondo.
  - Puedes descargar la lista de picos, la curva y la gráfica (SVG).
  - Es un polvo ideal: no incluye orientación preferente, absorción, dispersión anómala ni Kα₂. Sirve para identificar fases y comparar, no sustituye un refinamiento Rietveld.

- **Comparar proteínas:** carga dos archivos CIF o PDB y muestra el alineamiento, la superposición y las diferencias por residuo.
- **Espacio científico:** registra materiales, cálculos, informes y evidencia.
- **Cálculos ASE/EMT:** experimentales. Necesitan un entorno de cálculo que descarga paquetes de terceros, y EMT solo tiene sentido para unos pocos metales.

## 9. Límites

- Archivos de hasta 4 MiB (64 MiB las salidas de ORCA y Gaussian; 128 MiB y 12 millones de valores las rejillas) y estructuras de hasta 5,000 átomos.
- Si una proteína tiene posiciones alternativas, solo se muestra la conformación más ocupada de cada residuo.
- En un cristal desordenado, el número de coordinación y las tablas de **Entorno del átomo** cuentan todas las posiciones, y las exportaciones las incluyen todas, salvo que la conviertas en una estructura ordenada. Si el archivo no declara los grupos de desorden, tampoco se puede dejar solo la posición principal.
- La estereoquímica de un MOL/SDF (cuñas) no se muestra ni se exporta; los radicales y los metalocenos con enlace a todo el anillo se rechazan.
- Es una beta sin validación científica independiente. Lo comparado contra ASE está en [validation/RESULTS.md](../validation/RESULTS.md) (en inglés).
