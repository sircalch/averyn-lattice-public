# Protein comparison validation inputs

These public PDBx/mmCIF files were obtained from the RCSB PDB download service
on 2026-10-21. PDB archive data files are distributed under the CC0 1.0
Universal Public Domain Dedication ([RCSB usage policy](https://www.rcsb.org/pages/usage-policy)).
The recorded SHA-256 values identify the exact downloaded bytes.

| File | Entry and purpose | SHA-256 |
|---|---|---|
| `1HHO.cif` | Human oxyhemoglobin, beta chain B; X-ray, 2.10 Å; comparison reference. [RCSB entry](https://www.rcsb.org/structure/1HHO) | `4D7B3FF09044C5D0A55F7ADBFCFAC71B0E33CBEDD6C63896ECAC5D865A05C434` |
| `2HHB.cif` | Human deoxyhemoglobin, beta chain B; X-ray, 1.74 Å; comparison state. [RCSB entry](https://www.rcsb.org/structure/2HHB) | `D41EC279C2FB8E9B53E6AB4C1E6ECCA52E20346A3F3808A6D31D9E8307DD3810` |
| `3WTG.cif` | Emu hemoglobin, beta chain B; X-ray, 2.30 Å; human/emu homolog comparison. The checked-in bytes equal the user's copy and the current RCSB download. [RCSB entry](https://www.rcsb.org/structure/3WTG) | `3C9D562CB0ECC3F1769B18C2F59360F64350555F4608DF22B973DE4452DC3F63` |
| `1MBN.cif` | Sperm-whale myoglobin, chain A; X-ray, 2.00 Å; distant globin-fold comparison with multiple internal and terminal alignment gaps. [RCSB entry](https://www.rcsb.org/structure/1MBN) | `91C8A5754C748C7CC1C1508EE92BC1DF4C332BE2383C8AE93FD084292EC8722E` |
| `1A3N.cif` | Human deoxyhemoglobin with alternate atom conformations; negative parser-coverage input (the current CIF reader intentionally rejects it). [RCSB entry](https://www.rcsb.org/structure/1A3N) | `7CD2EB16D3469A3EF32864F33EE2CA09258B1B1FFF2C1C83214B9AF3087F93DD` |

The 1HHO↔2HHB beta-chain comparison is an illustrative structural comparison,
not a controlled experiment isolating oxygen binding: the structures were
measured and refined under different crystallographic conditions and methods.
The 1HHO↔3WTG pair compares different species, not experimental conditions on
the same protein. Neither RMSD nor local displacement establishes functional
or causal significance.
