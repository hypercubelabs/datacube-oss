// Database drivers that Hypercube cannot redistribute (DAT-248, CON-03: Teradata). The teradatasql license prohibits "embed ... or distribute the Software ...
// without Teradata's prior written consent" (2(c) clause): the wheel does not enter the runtime image. Administrator installs it in a folder
// (connectors/database/install_vendor_driver.py, with the license accepted) that the dispatcher mounts read only in the worker. Here is the server-side
// conference: the folder only goes if each file matches the SHA-256 fixed to connectors/database/vendor-drivers.json, the same list that the installer uses.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const VENDOR_DRIVERS = ['teradata'] as const;
export type VendorDriver = (typeof VENDOR_DRIVERS)[number];
export const isVendorDriver = (driver: string): driver is VendorDriver => (VENDOR_DRIVERS as readonly string[]).includes(driver);

export interface PinnedFile { from: string; to: string; sha256: string }
export interface PinnedWheel { version: string; file: string; url: string; sha256: string; files: PinnedFile[] }
export interface PinnedVendorDriver { package: string; mountPoint: string; license: { name: string; redistribution: string; clause: string }; wheels: PinnedWheel[] }

const cache = new Map<string, { stamp: string; status: VendorDriverStatus }>();
let pins: Record<string, PinnedVendorDriver> | undefined;
/** Only tests: Exchange the list fixed by a synthetic (the actual files of Teradata do not enter the repository). */
export function overrideVendorPins(value: Record<string, PinnedVendorDriver> | undefined): void { pins = value; cache.clear(); }
export function pinnedVendorDriver(driver: VendorDriver): PinnedVendorDriver {
    pins ??= JSON.parse(readFileSync(new URL('../../../connectors/database/vendor-drivers.json', import.meta.url), 'utf8')) as Record<string, PinnedVendorDriver>;
    return pins[driver]!;
}

/** Marker that the installer records after checking the wheel and extracting the files. */
export const VENDOR_MARKER: Record<VendorDriver, string> = { teradata: 'teradatasql.installed.json' };

export type VendorDriverReason = 'not_configured' | 'not_installed' | 'unknown_version' | 'files_modified';
export interface VendorDriverStatus {
    driver: VendorDriver;
    state: 'installed' | 'not_installed' | 'invalid';
    version: string | null;
    reason: VendorDriverReason | null;
    /** Versions that Datacube accepts (fixed by SHA-256 of the official wheel). */
    accepted: Array<{ version: string; file: string; wheelSha256: string }>;
}


/** Driver status in administrator folder. No folder, no bookmark, version outside the list or file other than fixed = not installed, with motive. */
export function vendorDriverStatus(dir: string | undefined, driver: VendorDriver = 'teradata'): VendorDriverStatus {
    const pinned = pinnedVendorDriver(driver);
    const accepted = pinned.wheels.map(w => ({ version: w.version, file: w.file, wheelSha256: w.sha256 }));
    const base = { driver, version: null, accepted } as const;
    if (!dir) return { ...base, state: 'not_installed', reason: 'not_configured' };
    let marker: { version?: unknown } | null = null;
    try { marker = JSON.parse(readFileSync(join(dir, VENDOR_MARKER[driver]), 'utf8')) as { version?: unknown }; } catch { marker = null; }
    if (!marker) return { ...base, state: 'not_installed', reason: 'not_installed' };
    const wheel = pinned.wheels.find(w => w.version === marker!.version);
    if (!wheel) return { ...base, state: 'invalid', reason: 'unknown_version' };
    // Checking 35 MB at each call would be expensive: the result is reused while size and date of each file does not change.
    let stamp = wheel.version;
    for (const file of wheel.files) {
        try { const stat = statSync(join(dir, ...file.to.split('/'))); stamp += `|${file.to}:${stat.size}:${stat.mtimeMs}`; } catch { stamp += `|${file.to}:missing`; }
    }
    const key = `${dir}\n${driver}`, hit = cache.get(key);
    if (hit?.stamp === stamp) return hit.status;
    let ok = true;
    for (const file of wheel.files) {
        try { ok = createHash('sha256').update(readFileSync(join(dir, ...file.to.split('/')))).digest('hex') === file.sha256; } catch { ok = false; }
        if (!ok) break;
    }
    const status: VendorDriverStatus = ok ? { ...base, version: wheel.version, state: 'installed', reason: null } : { ...base, state: 'invalid', reason: 'files_modified' };
    cache.set(key, { stamp, status });
    return status;
}

/** What the worker receives to reconfer the mounted folder: version and SHA-256 of each file, coming from the fixed list (never from the folder). */
export function vendorWorkerConfig(driver: VendorDriver, version: string): { version: string; files: Array<{ to: string; sha256: string }> } {
    const wheel = pinnedVendorDriver(driver).wheels.find(w => w.version === version);
    if (!wheel) throw new Error('driver version outside the fixed list');
    return { version, files: wheel.files.map(f => ({ to: f.to, sha256: f.sha256 })) };
}
