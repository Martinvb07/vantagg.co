/**
 * El mantenimiento apaga la Navidad el 1 de enero (Ajustes → Temporada vuelve a «Normal») y deja constancia.
 *   npx vitest run tests/season-end.test.ts
 */
import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ settings: { seasonTheme: "navidad" } as Record<string, string>, audits: [] as unknown[] }));
vi.mock("@/server/settings", () => ({
  getSettings: vi.fn(async () => ({ ...state.settings })),
  saveSettings: vi.fn(async (v: Record<string, string>) => void Object.assign(state.settings, v)),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async (a: unknown) => void state.audits.push(a)) }));

import { endChristmasIfOver, endMaintenanceIfOver } from "@/server/maintenance";

describe("fin de la Navidad", () => {
  it("en diciembre no toca nada", async () => {
    expect(await endChristmasIfOver(new Date("2026-12-31T23:00:00Z"))).toBe(false);
    expect(state.settings.seasonTheme).toBe("navidad");
  });

  it("el 1 de enero la deja en «Normal» una sola vez y lo anota en la auditoría", async () => {
    expect(await endChristmasIfOver(new Date("2027-01-01T05:01:00Z"))).toBe(true);
    expect(state.settings.seasonTheme).toBe("");
    expect(state.audits).toEqual([expect.objectContaining({ action: "settings.season_ended" })]);
    expect(await endChristmasIfOver(new Date("2027-01-02T12:00:00Z"))).toBe(false); // ya estaba en «Normal»
    expect(state.audits).toHaveLength(1);
  });
});

describe("fin del mantenimiento con fecha", () => {
  it("antes del día no toca nada; ese día vuelve a vender sola una sola vez y lo anota", async () => {
    Object.assign(state.settings, { maintenanceMode: "true", maintenanceMessage: "", maintenanceUntil: "2026-12-02" });
    state.audits.length = 0;
    expect(await endMaintenanceIfOver(new Date("2026-12-02T04:59:00Z"))).toBe(false);
    expect(state.settings).toMatchObject({ maintenanceMode: "true", maintenanceUntil: "2026-12-02" });
    expect(await endMaintenanceIfOver(new Date("2026-12-02T05:01:00Z"))).toBe(true);
    expect(state.settings).toMatchObject({ maintenanceMode: "false", maintenanceUntil: "" });
    expect(state.audits).toEqual([expect.objectContaining({ action: "settings.maintenance_ended" })]);
    expect(await endMaintenanceIfOver(new Date("2026-12-03T12:00:00Z"))).toBe(false);
    expect(state.audits).toHaveLength(1);
  });

  it("sin fecha no lo apaga nunca; si lo apagaron a mano antes, solo borra la fecha", async () => {
    Object.assign(state.settings, { maintenanceMode: "true", maintenanceUntil: "" });
    expect(await endMaintenanceIfOver(new Date("2027-06-01T12:00:00Z"))).toBe(false);
    expect(state.settings.maintenanceMode).toBe("true");
    Object.assign(state.settings, { maintenanceMode: "true", maintenanceUntil: "fecha-mala" });
    expect(await endMaintenanceIfOver(new Date("2027-06-01T12:00:00Z"))).toBe(false);
    expect(state.settings).toMatchObject({ maintenanceMode: "true", maintenanceUntil: "" });
    Object.assign(state.settings, { maintenanceMode: "false", maintenanceUntil: "2026-12-02" });
    expect(await endMaintenanceIfOver(new Date("2026-11-30T17:00:00Z"))).toBe(false);
    expect(state.settings).toMatchObject({ maintenanceMode: "false", maintenanceUntil: "" });
  });
});
