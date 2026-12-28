"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { ChevronRight, Gem, Home, LayoutDashboard, LifeBuoy, Hexagon, LogIn, LogOut, Menu, Radar, Search, ShoppingBag, Users, X } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { useCart } from "@/components/cart/cart-context";
import { cn } from "@/lib/utils";
import { SearchBox } from "./search-box";
import { UserAvatar } from "@/components/account/user-avatar";
import { logoutAction } from "@/app/actions/auth";

const NAV = [
  { href: "/recargas", label: "Diamantes", icon: Gem },
  { href: "/fragmentos", label: "Fragmentos Evo", icon: Hexagon },
  { href: "/cuentas", label: "Cuentas", icon: Users },
  { href: "/pedido", label: "Seguimiento", icon: Radar },
  { href: "/ayuda", label: "Ayuda", icon: LifeBuoy },
];

type Props = {
  storeName: string;
  logoUrl?: string;
  user: { name: string | null; email: string; staff: boolean; avatarUrl: string | null; avatarPreset: string | null } | null;
  /** false: la sección de cuentas está oculta (sin cuentas publicadas o desactivada). */
  showAccounts?: boolean;
  /** false: sin fragmentos ni cajas Evo de LATAM a la venta (la sección se oculta sola hasta que vuelvan). */
  showEvo?: boolean;
};

export function SiteHeader({ storeName, logoUrl, user, showAccounts = true, showEvo = true }: Props) {
  const nav = NAV.filter((n) => (showAccounts || n.href !== "/cuentas") && (showEvo || n.href !== "/fragmentos"));
  const pathname = usePathname();
  const { items, ready } = useCart();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const mobileSearchRef = useRef<HTMLInputElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const [menuTop, setMenuTop] = useState(68);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setOpen(false);
    setSearchOpen(false);
  }, [pathname]);

  // Menú abierto: la página de atrás no se mueve. En iPhone `overflow: hidden` en el body no basta
  // (Safari deja deslizar igual), así que también se bloquea el gesto fuera del menú y el panel
  // se recoloca bajo el encabezado si el navegador cambia de tamaño (barras de Safari).
  useEffect(() => {
    if (!open) return;
    const place = () => headerRef.current && setMenuTop(Math.max(0, headerRef.current.getBoundingClientRect().bottom));
    place();
    const root = document.documentElement;
    // Solo en <html>: si el body también lleva overflow, se vuelve su propio contenedor de scroll y el
    // encabezado fijo (sticky) se va hacia arriba, dejando ver la página entre él y el menú.
    root.style.overflow = "hidden";
    const blockTouch = (e: TouchEvent) => {
      if (!(e.target as HTMLElement | null)?.closest("#mobile-menu")) e.preventDefault();
    };
    document.addEventListener("touchmove", blockTouch, { passive: false });
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, { passive: true });
    return () => {
      root.style.overflow = "";
      document.removeEventListener("touchmove", blockTouch);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place);
    };
  }, [open]);

  // Búsqueda del celular: se enfoca al abrir y se cierra al tocar fuera del encabezado.
  useEffect(() => {
    if (!searchOpen) return;
    mobileSearchRef.current?.focus();
    const onDown = (e: PointerEvent) => {
      if (headerRef.current?.contains(e.target as Node)) return;
      (document.activeElement as HTMLElement | null)?.blur();
      setSearchOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [searchOpen]);

  // Si la pantalla pasa a tamaño escritorio (girar la tablet), se cierran el menú y la búsqueda móviles.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      if (mq.matches) {
        setOpen(false);
        setSearchOpen(false);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setSearchOpen(false);
      }
      if (e.key === "/" && !(e.target as HTMLElement)?.closest("input,textarea,select")) {
        e.preventDefault();
        if (window.matchMedia("(min-width: 768px)").matches) searchRef.current?.focus();
        else {
          setOpen(false);
          setSearchOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // En iPhone, si el campo enfocado desaparece el teclado se queda abierto encima del menú: se suelta antes.
  const releaseKeyboard = () => {
    const el = document.activeElement as HTMLElement | null;
    if (el?.closest("input,textarea")) el.blur();
  };
  // Abrir la búsqueda y enfocar dentro del mismo toque: Safari solo saca el teclado si el foco
  // llega durante el gesto, no después en un efecto.
  const toggleSearch = () => {
    if (searchOpen) {
      releaseKeyboard();
      setSearchOpen(false);
      return;
    }
    flushSync(() => {
      setOpen(false);
      setSearchOpen(true);
    });
    mobileSearchRef.current?.focus();
  };

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  const count = ready ? items.length : 0;

  return (
    <header
      ref={headerRef}
      className={cn(
        "sticky top-0 z-40 transition-[background,box-shadow,backdrop-filter] duration-300",
        scrolled || open ? "bg-ink-950/75 shadow-[0_1px_0_0_rgb(255_255_255/0.06),0_16px_40px_-24px_rgb(0_0_0/0.9)] backdrop-blur-xl backdrop-saturate-150" : "bg-transparent",
      )}
    >
      <div className="mx-auto flex h-[60px] max-w-[1240px] items-center gap-2 px-4 min-[360px]:gap-3 sm:h-[72px] sm:px-6 lg:px-8 short:h-[56px] 2xl:max-w-[1400px]">
        <Link href="/" className="-ml-1 shrink-0 rounded-lg transition-opacity hover:opacity-90" aria-label={`${storeName} — inicio`}>
          <Logo name={storeName} logoUrl={logoUrl} />
        </Link>

        {/* Navegación principal: texto limpio; la sección activa se marca con una línea verde en el borde inferior. */}
        <span aria-hidden className="ml-5 hidden h-6 w-px bg-white/[0.08] lg:block" />
        <nav className="ml-3 hidden h-full items-stretch gap-1 lg:flex" aria-label="Principal">
          {nav.map(({ href, label }) => {
            const active = isActive(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn("group relative inline-flex items-center whitespace-nowrap px-2.5 text-[14px] font-medium transition-colors duration-200 xl:px-3", active ? "text-fg" : "text-fg-muted hover:text-fg")}
              >
                {label}
                <span
                  aria-hidden
                  className={cn(
                    "absolute inset-x-3 bottom-0 h-[2px] rounded-full transition-all duration-300",
                    active ? "bg-volt-400 opacity-100 shadow-[0_0_14px_1px_rgb(200_240_79/0.65)]" : "bg-white/40 opacity-0 group-hover:opacity-40",
                  )}
                />
              </Link>
            );
          })}
        </nav>

        <div className="ml-auto flex items-center gap-1 min-[360px]:gap-2">
          {/* Búsqueda escritorio */}
          <SearchBox variant="desktop" inputRef={searchRef} showAccounts={showAccounts} />

          <button
            type="button"
            className="grid size-10 place-items-center rounded-full text-fg-muted transition-colors hover:bg-white/[0.06] hover:text-fg md:hidden"
            aria-label="Buscar"
            aria-expanded={searchOpen}
            onClick={toggleSearch}
          >
            <Search className="size-[18px]" />
          </button>

          {/* Carrito */}
          <Link
            href="/carrito"
            className={cn(
              "relative grid size-10 place-items-center rounded-full transition-colors",
              isActive("/carrito") ? "bg-white/[0.08] text-fg" : "text-fg-muted hover:bg-white/[0.06] hover:text-fg",
            )}
            aria-label={`Carrito (${count})`}
          >
            <ShoppingBag className="size-[18px]" />
            {count > 0 && (
              <span className="absolute -right-0.5 -top-0.5 grid min-w-[18px] place-items-center rounded-full bg-volt-400 px-1 text-[10px] font-bold leading-[18px] text-volt-ink ring-2 ring-ink-900">{count}</span>
            )}
          </Link>

          {user?.staff && (
            <Link
              href="/admin"
              title="Panel de administración"
              className="hidden h-10 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-fg-muted transition-colors hover:bg-white/[0.06] hover:text-fg sm:inline-flex"
            >
              <LayoutDashboard className="size-[18px]" /> <span className="hidden xl:inline">Panel</span>
            </Link>
          )}

          {user ? (
            <Link href="/cuenta" className="ml-1 hidden h-10 items-center gap-2 rounded-full pl-1 pr-3 text-[13px] lg:max-xl:pr-1 font-medium ring-1 ring-white/[0.08] transition-colors hover:bg-white/[0.06] sm:inline-flex">
              <UserAvatar user={user} size={32} ring={false} />
              {/* Entre 1024 y 1279 px no cabe el nombre junto al menú: solo la foto (el nombre vuelve en pantallas grandes). */}
              <span className="max-w-28 truncate lg:max-xl:sr-only">{user.name && user.name !== "No Name" ? user.name.split(" ")[0] : "Mi cuenta"}</span>
            </Link>
          ) : (
            <Link
              href="/ingresar"
              title="Ingresar"
              className="hidden h-10 items-center justify-center gap-2 rounded-full bg-volt-400 px-4 text-[13.5px] font-semibold text-volt-ink shadow-[0_1px_0_0_rgb(255_255_255/0.35)_inset,0_6px_20px_-8px_rgb(200_240_79/0.6)] transition-colors hover:bg-volt-300 sm:inline-flex lg:max-xl:w-10 lg:max-xl:px-0"
            >
              {/* Entre 1024 y 1279 px el menú completo no deja espacio: solo el ícono (como la foto de la cuenta). */}
              <LogIn className="size-4" /> <span className="lg:max-xl:sr-only">Ingresar</span>
            </Link>
          )}

          <button
            type="button"
            className="grid size-10 place-items-center rounded-full text-fg ring-1 ring-white/[0.08] transition-colors hover:bg-white/[0.06] lg:hidden"
            aria-label={open ? "Cerrar menú" : "Abrir menú"}
            aria-expanded={open}
            aria-controls="mobile-menu"
            onClick={() => {
              releaseKeyboard();
              setSearchOpen(false);
              setOpen((v) => !v);
            }}
          >
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>

      {/* Secciones en celular y tablet: fila fija bajo el logo, se desliza de lado; la actual queda marcada. */}
      {/* En celulares en horizontal (poca altura) no se muestra: las secciones siguen en el menú ☰. */}
      <nav className="lg:hidden short:hidden" aria-label="Secciones">
        <div className="mx-auto flex max-w-[1240px] gap-1.5 overflow-x-auto px-4 pb-2.5 [scrollbar-width:none] sm:px-6 [&::-webkit-scrollbar]:hidden">
          {[{ href: "/", label: "Inicio", icon: Home }, ...nav].map(({ href, label, icon: Icon }) => {
            const active = isActive(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  releaseKeyboard();
                  setOpen(false);
                  setSearchOpen(false);
                }}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium ring-1 transition-colors",
                  active ? "bg-volt-400/12 text-volt-300 ring-volt-400/35" : "text-fg-muted ring-white/[0.08] active:bg-white/[0.06]",
                )}
              >
                <Icon className="size-3.5" />
                {label}
              </Link>
            );
          })}
        </div>
      </nav>

      {/* Búsqueda móvil */}
      {searchOpen && (
        <div className="px-4 pb-3 md:hidden">
          <SearchBox variant="mobile" inputRef={mobileSearchRef} onNavigate={() => setSearchOpen(false)} showAccounts={showAccounts} />
        </div>
      )}

      {/* Menú móvil */}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
        <div id="mobile-menu" style={{ top: menuTop }} className="fixed inset-x-0 bottom-0 z-50 overflow-y-auto overscroll-contain border-t border-white/[0.06] bg-ink-900 pb-[env(safe-area-inset-bottom)] lg:hidden">
          <nav className="flex flex-col gap-1.5 px-4 py-4" aria-label="Menú móvil">
            {[{ href: "/", label: "Inicio", icon: Home }, ...nav].map(({ href, label, icon: Icon }, i) => {
              const active = isActive(href);
              return (
                <Link
                  key={href}
                  href={href}
                  style={{ animationDelay: `${i * 30}ms` }}
                  className={cn(
                    "flex animate-fade-up items-center gap-3.5 rounded-[14px] px-4 py-3.5 text-[16px] font-semibold ring-1 transition-colors",
                    active ? "bg-white/[0.07] ring-white/12" : "ring-white/[0.05] hover:bg-white/[0.04]",
                  )}
                >
                  <span className={cn("grid size-9 place-items-center rounded-xl", active ? "bg-volt-400/15 text-volt-300" : "bg-white/[0.05] text-fg-muted")}>
                    <Icon className="size-[18px]" />
                  </span>
                  {label}
                  <ChevronRight className="ml-auto size-4 text-fg-subtle" />
                </Link>
              );
            })}
            <div className="mt-4 grid grid-cols-2 gap-2">
              {user ? (
                <Link href="/cuenta" className="flex h-12 items-center justify-center gap-2 rounded-full bg-white/[0.06] text-sm font-semibold ring-1 ring-white/10">
                  <UserAvatar user={user} size={26} ring={false} /> Mi cuenta
                </Link>
              ) : (
                <Link href="/ingresar" className="flex h-12 items-center justify-center gap-2 rounded-full bg-volt-400 text-sm font-semibold text-volt-ink">
                  <LogIn className="size-4" /> Ingresar
                </Link>
              )}
              {user?.staff ? (
                <Link href="/admin" className="flex h-12 items-center justify-center gap-2 rounded-full bg-white/[0.06] text-sm font-semibold ring-1 ring-white/10">
                  <LayoutDashboard className="size-4" /> Panel
                </Link>
              ) : (
                <Link href="/carrito" className="flex h-12 items-center justify-center gap-2 rounded-full bg-white/[0.06] text-sm font-semibold ring-1 ring-white/10">
                  <ShoppingBag className="size-4" /> Carrito{count ? ` (${count})` : ""}
                </Link>
              )}
            </div>
            {/* En el celular «Salir» de Mi cuenta queda al final de una fila deslizable: aquí siempre está a la vista. */}
            {user && (
              <form action={logoutAction} className="mt-2">
                <button type="submit" className="flex h-11 w-full items-center justify-center gap-2 rounded-full text-sm font-medium text-fg-muted ring-1 ring-white/[0.08] hover:bg-bad-400/10 hover:text-bad-400">
                  <LogOut className="size-4" /> Cerrar sesión
                </button>
              </form>
            )}
          </nav>
        </div>,
          document.body,
        )}
    </header>
  );
}
