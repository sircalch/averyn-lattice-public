# Guía de inicio (5 minutos)

[English](GUIDE.md) · **Español**

Usa el ejemplo [fcc-al.extxyz](ejemplo/fcc-al.extxyz): aluminio fcc, con un átomo en la celda primitiva. Ábrelo y pulsa el botón de descarga del archivo.

1. **Abrir.** Inicia Averyn Lattice desde el menú Inicio y pulsa **Abrir estructura**. Verás 1 átomo y una celda de 2.864 Å de lado.
2. **Ver.** Arrastra para rotar la vista. **Ajustar y centrar** la centra de nuevo.
3. **Supercelda.** En la pestaña **Editar**, apartado Supercelda, deja a = 2, b = 1, c = 1 y pulsa **Generar supercelda**. Ahora hay 2 átomos.
4. **Deshacer y rehacer.** Usa las flechas de la barra superior.
5. **Medir.** En la pestaña **Medir**, pulsa **Medir distancia** y elige los dos átomos. Deben estar a 2.864 Å.
6. **Guardar.** Pulsa **Guardar proyecto**. El archivo termina en `.avlattice.json`; para volver a abrirlo usa **Abrir estructura**.

Si cierras sin guardar, al volver a entrar la aplicación puede ofrecer **Restaurar borrador**. No lo uses como copia de seguridad.

## Trayectorias y enlaces

- Un XYZ con varios cuadros (por ejemplo, una optimización) se abre en el **último**. Encima de la vista puedes ir al primero, al último o a cualquiera. Las medidas y las exportaciones usan el cuadro que ves.
- La casilla **Enlaces por distancia** une los átomos separados menos que la suma de sus radios covalentes más 0.4 Å. Es una ayuda visual: aparece en la imagen PNG, pero no se guarda ni se exporta con la estructura. Al abrir un cristal se dibujan también las copias de los átomos que están en las caras de la celda (**Repetir átomos en las caras**); no cuentan como átomos.

- La casilla **Ocultar hidrógenos** los quita solo del dibujo y de la imagen PNG; las medidas y las exportaciones los conservan.

- Para escribir una distancia sobre la imagen: **Medir → Medir distancia**, elige dos átomos y pulsa **Anotar en la imagen**. Puedes añadir varias; salen en el PNG.

- **Nombrar átomo** escribe el nombre del átomo seleccionado sobre la imagen. Los botones **x y z a b c** ponen la vista a lo largo de un eje, y **Guardar ángulo** permite repetir la misma vista en otra figura.

- La casilla **Poliedros** dibuja el poliedro de coordinación alrededor de cada metal (también Si, y P o S rodeados de O o F) con 4 o más vecinos. Los vecinos se buscan por distancia; revisa que sean los que esperas.

## Desinstalar

**Configuración → Aplicaciones → Averyn Lattice → Desinstalar.** Tus proyectos guardados no se borran.
