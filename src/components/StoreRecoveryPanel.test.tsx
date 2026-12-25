import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StoreRecoveryPanel } from "./StoreRecoveryPanel";
import { LISTING_SCHEMA, parseStoreListing, type StoreListing } from "../core/storeListing";

afterEach(() => cleanup());

const asRecord = <T,>(value: unknown) => value as T;

function listing<T extends { id: string }>(records: T[], rejected: Array<{ file: string; category: string }> = []): StoreListing<T> {
  return parseStoreListing(
    {
      schema: LISTING_SCHEMA,
      status: rejected.length === 0 ? "complete" : "partial",
      counts: { valid: records.length, rejected: rejected.length },
      records,
      rejected: rejected.map((r) => ({ ...r, reason: "fixed backend reason" })),
    },
    asRecord<T>,
  );
}

const none = { listing: null, error: null };

function renderPanel(props: Partial<React.ComponentProps<typeof StoreRecoveryPanel>> = {}) {
  return render(
    <StoreRecoveryPanel
      language="es"
      materials={none}
      plans={none}
      performance={none}
      {...props}
    />,
  );
}

describe("StoreRecoveryPanel", () => {
  it("renders nothing when every store is complete and there is no unresolved reference", () => {
    const { container } = renderPanel({ materials: { listing: listing([{ id: "mat-1" }]), error: null } });
    expect(container.innerHTML).toBe("");
    expect(screen.queryByTestId("store-recovery-panel")).toBeNull();
  });

  it("shows a partial listing with the exact sentence, the category of each rejected record, and the safe file name", () => {
    const materials = listing(
      Array.from({ length: 14 }, (_, i) => ({ id: `mat-${i}` })),
      [{ file: "mat-broken", category: "invalid_json" }],
    );
    renderPanel({ materials: { listing: materials, error: null } });
    const block = screen.getByTestId("store-recovery-partial");
    expect(within(block).getByText("Se cargaron 14 de 15 registros. Un archivo no pudo validarse y permanece sin modificaciones.")).toBeTruthy();
    const entry = block.querySelector('li[data-category="invalid_json"]');
    expect(entry?.textContent).toBe("mat-broken: JSON no válido (posiblemente truncado o dañado)");
    expect(within(block).getByText("mat-broken")).toBeTruthy();
  });

  it("never claims that everything loaded when records were rejected", () => {
    const materials = listing([{ id: "mat-1" }], [{ file: "mat-2", category: "unknown_schema" }]);
    renderPanel({ materials: { listing: materials, error: null } });
    const text = screen.getByTestId("store-recovery-panel").textContent ?? "";
    expect(text).not.toMatch(/correctamente|todo cargado|successfully/i);
  });

  it("shows a listing with rejected records and no valid records as a partial state, not as an empty store", () => {
    const materials = listing([], [{ file: "mat-only", category: "structurally_invalid" }]);
    renderPanel({ materials: { listing: materials, error: null } });
    expect(screen.getByTestId("store-recovery-partial").textContent).toContain("Se cargaron 0 de 1 registros.");
  });

  it("shows a global failure as a failure of the whole store, with no record shown as valid", () => {
    renderPanel({ materials: { listing: null, error: "The local material store could not be inspected." } });
    const block = screen.getByTestId("store-recovery-global-error");
    expect(block.textContent).toContain("No se pudo leer este almacén. Ninguno de sus registros se muestra como válido.");
    expect(block.textContent).toContain("The local material store could not be inspected.");
    expect(screen.queryByTestId("store-recovery-partial")).toBeNull();
  });

  it("reports a plan whose material is absent, as an unresolved reference with its exact certainty", () => {
    const plans = listing([{ id: "plan-x", plan_id: "plan-x", material_id: "mat-missing" } as never]);
    renderPanel({
      materials: { listing: listing([{ id: "mat-1" }]), error: null },
      plans: { listing: plans as never, error: null },
    });
    const unresolved = screen.getByTestId("store-recovery-unresolved");
    expect(unresolved.textContent).toContain("El plan plan-x apunta al material mat-missing, que no figura entre los materiales guardados. El plan no se modifica.");
  });

  it("qualifies a missing material as possibly rejected when the material list is partial", () => {
    const materials = listing([{ id: "mat-1" }], [{ file: "mat-2", category: "invalid_json" }]);
    const plans = listing([{ plan_id: "plan-y", material_id: "mat-2" } as never]);
    renderPanel({ materials: { listing: materials, error: null }, plans: { listing: plans as never, error: null } });
    expect(screen.getByTestId("store-recovery-unresolved").textContent).toContain("Puede ser uno de los registros rechazados");
  });

  it("does not check references when the material list is unavailable", () => {
    const plans = listing([{ plan_id: "plan-z", material_id: "mat-q" } as never]);
    renderPanel({ materials: { listing: null, error: "failed" }, plans: { listing: plans as never, error: null } });
    expect(screen.queryByTestId("store-recovery-unresolved")).toBeNull();
  });

  it("offers no repair, delete, discard or quarantine action", () => {
    const materials = listing([{ id: "mat-1" }], [{ file: "mat-2", category: "invalid_json" }]);
    const plans = listing([{ plan_id: "plan-y", material_id: "mat-9" } as never]);
    const { container } = renderPanel({
      materials: { listing: materials, error: null },
      plans: { listing: plans as never, error: null },
      performance: { listing: null, error: "x" },
    });
    expect(container.querySelectorAll("button, input[type=button], input[type=submit]").length).toBe(0);
    expect(container.textContent).not.toMatch(/eliminar|descartar|reparar|mover|cuarentena|delete|discard|repair|quarantine/i);
  });

  it("is an announced region with a heading, so the notice is not only visual", () => {
    const materials = listing([{ id: "mat-1" }], [{ file: "mat-2", category: "invalid_json" }]);
    renderPanel({ materials: { listing: materials, error: null } });
    expect(screen.getByRole("region", { name: "Estado de los almacenes locales" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Se cargaron 1 de 2 registros");
  });
});
