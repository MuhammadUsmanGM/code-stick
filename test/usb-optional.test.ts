// Author: Muhammad Usman (MuhammadUsmanGM) | Sig: MUGM-b2e4-7f1a
// Build origin: Muhammad Usman | 0x4D756861
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync }));

describe("optional USB detection", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

  beforeEach(() => {
    vi.resetModules();
    execFileSync.mockReset();
    Object.defineProperty(process, "platform", { value: "win32" });
  });

  afterEach(() => {
    vi.doUnmock("drivelist");
    Object.defineProperty(process, "platform", platform);
  });

  it("uses the existing native fallback when the optional module cannot load", async () => {
    vi.doMock("drivelist", () => { throw new Error("native addon not installed"); });
    execFileSync.mockReturnValue(JSON.stringify({ DeviceID: "E:", VolumeName: "USB", Size: 32000000000 }));
    const { detectUSBDrives } = await import("../src/core/usb.js");
    expect(await detectUSBDrives()).toEqual([{ name: "E:\\ — USB [32.0 GB]", value: "E:\\" }]);
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it("preserves successful drivelist detection without invoking the fallback", async () => {
    const list = vi.fn().mockResolvedValue([
      { isRemovable: true, mountpoints: [{ path: "F:\\", label: "Portable" }], size: 64000000000 },
      { isRemovable: false, mountpoints: [{ path: "C:\\" }], size: 500000000000 },
    ]);
    vi.doMock("drivelist", () => ({ default: { list } }));
    const { detectUSBDrives } = await import("../src/core/usb.js");
    expect(await detectUSBDrives()).toEqual([{ name: "F:\\ — Portable [64.0 GB]", value: "F:\\" }]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("falls back when a loaded native addon throws during enumeration", async () => {
    vi.doMock("drivelist", () => ({ default: { list: vi.fn().mockRejectedValue(new Error("enumeration failed")) } }));
    execFileSync.mockReturnValue(JSON.stringify({ DeviceID: "G:", Size: 16000000000 }));
    const { detectUSBDrives } = await import("../src/core/usb.js");
    expect(await detectUSBDrives()).toEqual([{ name: "G:\\ — USB Drive [16.0 GB]", value: "G:\\" }]);
    expect(execFileSync).toHaveBeenCalledTimes(1);
  });

  it("falls back when the native package does not expose a list API", async () => {
    vi.doMock("drivelist", () => ({ default: {}, list: undefined }));
    execFileSync.mockReturnValue(JSON.stringify({ DeviceID: "H:", Size: 8000000000 }));
    const { detectUSBDrives } = await import("../src/core/usb.js");
    expect(await detectUSBDrives()).toEqual([{ name: "H:\\ — USB Drive [8.0 GB]", value: "H:\\" }]);
  });

  it("accepts an explicit existing target without loading the optional module", async () => {
    Object.defineProperty(process, "platform", platform);
    const load = vi.fn(() => { throw new Error("unexpected optional module load"); });
    vi.doMock("drivelist", load);
    const { pickDrive } = await import("../src/core/usb.js");
    expect(await pickDrive(process.cwd())).toBe(process.cwd());
    expect(load).not.toHaveBeenCalled();
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("returns no detected drives on POSIX when the optional module is absent", async () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    vi.doMock("drivelist", () => { throw new Error("native addon not installed"); });
    const { detectUSBDrives } = await import("../src/core/usb.js");
    expect(await detectUSBDrives()).toEqual([]);
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
