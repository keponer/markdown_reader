import { isIP } from 'net';
import { lookup } from 'dns/promises';
import * as fs from 'fs';
import * as path from 'path';

const SCREENSHOT_FILENAME_RE = /^(screenshot|pageshot)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i;

/**
 * SSRF guards for a service whose whole job is fetching arbitrary URLs.
 *
 * Blocking literal private/reserved IPs plus a DNS check on the initial
 * target prevents the obvious attacks (cloud metadata endpoint, LAN
 * devices, loopback services). It cannot fully prevent DNS rebinding
 * (TOCTOU between our lookup and Chromium's), so this service should
 * still only be exposed the way README/SECURITY.md describe: loopback
 * by default, or behind auth/a reverse proxy.
 *
 * Set ALLOW_PRIVATE_URLS=true to opt out entirely (e.g. fetching pages
 * on your own LAN). That re-enables SSRF by design — only do it on a
 * trusted network.
 */

/** Where screenshots are written/served from. Docker: /app/local-storage. */
export function getLocalStorageDir(): string {
    return process.env.LOCAL_STORAGE_DIR || '/app/local-storage';
}

export function allowPrivateUrls(): boolean {
    const v = (process.env.ALLOW_PRIVATE_URLS || '').toLowerCase();
    return v === 'true' || v === '1';
}

function normalizeHostname(hostname: string): string {
    let h = hostname.trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) {
        h = h.slice(1, -1);
    }
    if (h.endsWith('.')) {
        h = h.slice(0, -1);
    }
    // Strip an IPv6 zone id ("%eth0") if one snuck through.
    const zone = h.indexOf('%');
    if (zone !== -1) {
        h = h.slice(0, zone);
    }
    return h;
}

function isPrivateOrReservedIPv4(ip: string): boolean {
    const parts = ip.split('.').map((x) => Number(x));
    if (parts.length !== 4 || parts.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) {
        return true; // malformed — fail closed
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8 "this host on this network"
    if (a === 10) return true; // 10/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    if (a === 127) return true; // loopback
    if (a === 169 && b === 254) return true; // link-local (cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12 private
    if (a === 192 && b === 0) return true; // 192.0.0/24, 192.0.2/24 (TEST-NET-1)
    if (a === 192 && b === 88) return true; // 192.88.99/24 (deprecated 6to4 relay)
    if (a === 192 && b === 168) return true; // 192.168/16 private
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 benchmarking
    if (a === 198 && b === 51) return true; // TEST-NET-2
    if (a === 203 && b === 0) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast + reserved (incl. broadcast)
    return false;
}

function expandIPv6(ip: string): number[] | null {
    let addr = ip;
    // Embedded IPv4 (e.g. ::ffff:192.168.0.1) -> two 16-bit groups.
    const v4 = addr.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
    if (v4) {
        if (!isIP(v4[1])) return null;
        const octets = v4[1].split('.').map(Number);
        const hi = ((octets[0] << 8) | octets[1]).toString(16);
        const lo = ((octets[2] << 8) | octets[3]).toString(16);
        addr = addr.slice(0, addr.length - v4[1].length) + hi + ':' + lo;
    }
    const halves = addr.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] === '' ? [] : halves[0].split(':');
    const tail = halves.length === 2 ? (halves[1] === '' ? [] : halves[1].split(':')) : [];
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
    if (groups.length !== 8) return null;
    const nums = groups.map((g) => parseInt(g, 16));
    if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
    return nums;
}

export function isPrivateOrReservedIp(ip: string): boolean {
    const kind = isIP(ip);
    if (kind === 4) {
        return isPrivateOrReservedIPv4(ip);
    }
    if (kind !== 6) {
        return true; // not an IP at all — caller decides; fail closed here
    }
    const g = expandIPv6(ip.toLowerCase());
    if (!g) return true;
    if (g.every((x) => x === 0)) return true; // :: unspecified
    if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1 loopback
    // ::ffff:a.b.c.d IPv4-mapped
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
        return isPrivateOrReservedIPv4(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
    }
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((g[0] & 0xff00) === 0xff00) return true; // multicast
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
    return false;
}

/**
 * Synchronous literal check: localhost names, cloud-metadata hostnames,
 * and private/reserved IP literals. Used in the Puppeteer request
 * handler, where every subresource/redirect passes through.
 * Named hosts are NOT resolved here (see hostnameResolvesToBlockedAddress).
 */
export function isBlockedHostname(hostname: string): boolean {
    const h = normalizeHostname(hostname);
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost')) return true;
    if (h === 'metadata.google.internal' || h === 'metadata') return true;
    if (isIP(h)) return isPrivateOrReservedIp(h);
    return false;
}

/**
 * DNS check for the initial crawl target. Returns true if the name
 * resolves to any blocked address. Resolution failures return false —
 * navigation will fail with its own error shortly after.
 */
export async function hostnameResolvesToBlockedAddress(hostname: string): Promise<boolean> {
    const h = normalizeHostname(hostname);
    if (isBlockedHostname(h)) return true;
    if (isIP(h)) return false; // literal public IP, already checked above
    try {
        const records = await lookup(h, { all: true, verbatim: true });
        return records.some((r) => isPrivateOrReservedIp(r.address));
    } catch {
        return false;
    }
}

/**
 * Validate the user-supplied crawl target URL. Returns an error string
 * or null when the target may be fetched. Async because it resolves DNS.
 */
export async function validateCrawlTarget(url: URL): Promise<string | null> {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return 'Invalid protocol';
    }
    const hostname = normalizeHostname(url.hostname);
    if (!hostname) {
        return 'Invalid URL';
    }
    if (allowPrivateUrls()) {
        return null;
    }
    if (isBlockedHostname(hostname)) {
        return 'Blocked URL: private or reserved address';
    }
    // A bare public IP is fine; a named host must not resolve inward.
    // Single-label names (intranet hosts) also fail the TLD heuristic
    // kept from upstream: require a dot for named hosts.
    if (!isIP(hostname)) {
        const labels = hostname.split('.');
        if (labels.length < 2 || labels[labels.length - 1].length < 2) {
            return 'Invalid TLD';
        }
        if (await hostnameResolvesToBlockedAddress(hostname)) {
            return 'Blocked URL: host resolves to a private or reserved address';
        }
    }
    return null;
}

/**
 * Resolve a requested screenshot filename inside `baseDir`, or return
 * null for anything that is not one of our generated
 * `screenshot-<uuid>.png` / `pageshot-<uuid>.png` files. This replaces
 * the previous path.join(userInput) behaviour, which allowed reading
 * arbitrary files via `instant-screenshots/../../../etc/passwd`.
 */
export function resolveScreenshotPath(baseDir: string, requested: string): string | null {
    const fileName = path.basename(requested);
    if (!SCREENSHOT_FILENAME_RE.test(fileName)) {
        return null;
    }
    const resolvedBase = path.resolve(baseDir);
    const resolved = path.resolve(resolvedBase, fileName);
    if (path.dirname(resolved) !== resolvedBase) {
        return null;
    }
    return resolved;
}

/**
 * Delete generated screenshots older than `ttlDays` from `dir`.
 * Only files matching our generated names are touched. Returns the
 * number removed. A ttlDays <= 0 disables pruning (returns 0) — the
 * default, preserving screenshots until the operator opts in.
 */
export function pruneOldScreenshots(dir: string, ttlDays: number, now: number = Date.now()): number {
    if (!ttlDays || ttlDays <= 0) {
        return 0;
    }
    let entries: string[];
    try {
        entries = fs.readdirSync(dir);
    } catch {
        return 0;
    }
    const cutoff = now - ttlDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const entry of entries) {
        if (!SCREENSHOT_FILENAME_RE.test(entry)) {
            continue;
        }
        const fullPath = path.join(dir, entry);
        try {
            const stat = fs.statSync(fullPath);
            if (stat.isFile() && stat.mtimeMs < cutoff) {
                fs.unlinkSync(fullPath);
                removed++;
            }
        } catch {
            // Raced with another process or unreadable file — skip it.
        }
    }
    return removed;
}

/** Mask credentials in a URL (e.g. a proxy URL) before logging it. */
export function redactUrlCredentials(raw: string | undefined): string {
    if (!raw) return '';
    try {
        const u = new URL(raw);
        if (u.password) u.password = '***';
        if (u.username) u.username = '***';
        return u.toString();
    } catch {
        return '[unparseable-url]';
    }
}
