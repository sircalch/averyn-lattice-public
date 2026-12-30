import { useEffect, useRef, useState, type KeyboardEvent } from "react";

export interface MenuItem {
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly run: () => void;
}
/** `null` draws a separator. */
export interface Menu { readonly title: string; readonly items: readonly (MenuItem | null)[] }

/** Application menu with the usual keyboard behaviour: arrows, Home, End, Enter and Escape. */
export function MenuBar({ menus, label }: { readonly menus: readonly Menu[]; readonly label: string }) {
  const [open, setOpen] = useState<number>();
  const [focused, setFocused] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const titles = () => [...(root.current?.querySelectorAll<HTMLElement>(".menu-title") ?? [])];
  const entries = () => [...(root.current?.querySelectorAll<HTMLElement>(".menu-list [role=menuitem]:not([aria-disabled=true])") ?? [])];

  useEffect(() => {
    if (open === undefined) return undefined;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(undefined); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const goTo = (index: number, keepOpen: boolean) => {
    const next = (index + menus.length) % menus.length;
    setFocused(next);
    titles()[next]?.focus();
    if (keepOpen) setOpen(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const list = entries();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") goTo(focused + (event.key === "ArrowRight" ? 1 : -1), open !== undefined);
    else if (event.key === "Escape" && open !== undefined) { setOpen(undefined); titles()[focused]?.focus(); }
    else if (event.key === "ArrowDown" && open === undefined) setOpen(focused);
    else if (event.key === "ArrowDown") list[(at + 1) % list.length]?.focus();
    else if (event.key === "ArrowUp" && open !== undefined) list[(at <= 0 ? list.length : at) - 1]?.focus();
    else if (event.key === "Home" && open !== undefined) list[0]?.focus();
    else if (event.key === "End" && open !== undefined) list[list.length - 1]?.focus();
    else if (event.key === "Tab") { setOpen(undefined); return; }
    else return;
    event.preventDefault();
  };

  return <div className="menu-bar" role="menubar" aria-label={label} ref={root} onKeyDown={onKeyDown}>
    {menus.map((menu, index) => <div key={menu.title} className="menu" role="none">
      <button type="button" className="menu-title" role="menuitem" aria-haspopup="menu" aria-expanded={open === index} tabIndex={focused === index ? 0 : -1}
        onClick={() => { setFocused(index); setOpen(open === index ? undefined : index); }}
        onPointerEnter={() => { if (open !== undefined) { setFocused(index); setOpen(index); } }}>{menu.title}</button>
      {open === index && <div className="menu-list" role="menu" aria-label={menu.title}>
        {menu.items.map((item, position) => item
          ? <button key={item.label} type="button" role="menuitem" tabIndex={-1} aria-disabled={item.disabled ?? false}
              onClick={() => { if (item.disabled) return; setOpen(undefined); item.run(); }}><span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}</button>
          : <hr key={position} />)}
      </div>}
    </div>)}
  </div>;
}
