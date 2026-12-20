import Image from "next/image";
import { cn } from "@/lib/utils";

/** Isotipo: la V verde con brillo (public/brand/vanta-v.png, fondo transparente). */
export function LogoMark({ className }: { className?: string }) {
  return <Image src="/brand/vanta-v.png" alt="" width={96} height={96} aria-hidden className={cn("size-8 object-contain", className)} />;
}

/** Logo completo: V + palabra VANTAGG. Si en Ajustes hay un logotipo propio (logoUrl), se usa ese. */
export function Logo({ name, logoUrl, className }: { name: string; logoUrl?: string; className?: string }) {
  if (logoUrl) {
    return (
      <span className={cn("inline-flex items-center", className)}>
        <Image src={logoUrl} alt={name} width={140} height={32} className="h-8 w-auto" priority unoptimized={/\.svg($|\?)/i.test(logoUrl)} />
      </span>
    );
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      {/* La V trae brillo alrededor: un poco más grande para que pese igual que la palabra. */}
      {/* Celulares de menos de 360 px (iPhone SE): un poco más chico para que quepan los botones del encabezado. */}
      <span className="relative shrink-0">
        {/* V 3D de cristal tallado (mismo marco que vanta-v.png; el brillo neón ya viene en la imagen). */}
        <Image src="/brand/vanta-v-3d.webp" alt="" width={96} height={96} aria-hidden className="season-logo-v size-9 object-contain min-[360px]:size-10 sm:size-11" />
        {/* Navidad: la misma V con gorro 3D encima (fondo de globals.css, solo en temporada; fuera de ella no se descarga).
            Sobresale un poco por arriba: el gorro pasa del marco de la V. */}
        <span aria-hidden className="season-logo-xmas pointer-events-none absolute inset-x-0 -top-[4.102%] h-[104.102%]" />
      </span>
      <Image src="/brand/vantagg.png" alt={name} width={358} height={57} priority className="h-[17px] w-auto min-[360px]:h-[20px] sm:h-[23px]" />
    </span>
  );
}
