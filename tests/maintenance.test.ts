import { describe, expect, it } from "vitest";
import { MAINTENANCE_DEFAULT_MESSAGE, maintenanceEnd, maintenanceNotice } from "@/domain/maintenance";

describe("modo mantenimiento", () => {
  it("apagado (o sin configurar) no muestra aviso", () => {
    expect(maintenanceNotice({})).toBeNull();
    expect(maintenanceNotice({ maintenanceMode: "false", maintenanceMessage: "Volvemos pronto" })).toBeNull();
    expect(maintenanceNotice({ maintenanceMode: "" })).toBeNull();
  });

  it("encendido usa el mensaje propio o uno genérico", () => {
    expect(maintenanceNotice({ maintenanceMode: "true", maintenanceMessage: "  Volvemos a las 6 pm.  " })).toBe("Volvemos a las 6 pm.");
    expect(maintenanceNotice({ maintenanceMode: "true", maintenanceMessage: "   " })).toBe(MAINTENANCE_DEFAULT_MESSAGE);
    expect(maintenanceNotice({ maintenanceMode: "true" })).toBe(MAINTENANCE_DEFAULT_MESSAGE);
  });

  it("con fecha de fin: avisa hasta qué día y ese día (12:00 a. m. en Colombia) la tienda vuelve a vender sola", () => {
    const s = { maintenanceMode: "true", maintenanceMessage: "", maintenanceUntil: "2026-12-02" };
    const aviso = "Estamos en mantenimiento hasta el 2 de diciembre. Las compras están pausadas; ese día volvemos a vender con normalidad.";
    expect(maintenanceNotice(s, new Date("2026-11-30T17:00:00Z"))).toBe(aviso);
    expect(maintenanceNotice(s, new Date("2026-12-02T04:59:00Z"))).toBe(aviso); // 1 de dic., 11:59 p. m.
    expect(maintenanceNotice(s, new Date("2026-12-02T05:00:00Z"))).toBeNull(); // 2 de dic., medianoche
    expect(maintenanceNotice({ ...s, maintenanceMessage: "Volvemos el martes." }, new Date("2026-11-30T17:00:00Z"))).toBe("Volvemos el martes.");
    expect(maintenanceNotice({ ...s, maintenanceMessage: "Volvemos el martes." }, new Date("2026-12-03T12:00:00Z"))).toBeNull();
    expect(maintenanceNotice({ ...s, maintenanceMode: "false" }, new Date("2026-11-30T17:00:00Z"))).toBeNull();
  });

  it("una fecha vacía o inválida no apaga nada (sigue hasta desactivarlo)", () => {
    expect(maintenanceEnd("2026-12-02")?.toISOString()).toBe("2026-12-02T05:00:00.000Z");
    for (const bad of ["", "   ", "2026-02-30", "2/12/2026", "mañana", undefined, null]) expect(maintenanceEnd(bad), String(bad)).toBeNull();
    expect(maintenanceNotice({ maintenanceMode: "true", maintenanceUntil: "2026-13-01" }, new Date("2027-06-01T12:00:00Z"))).toBe(MAINTENANCE_DEFAULT_MESSAGE);
  });
});
