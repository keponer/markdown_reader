'use strict';

require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    isBlockedHostname,
    isPrivateOrReservedIp,
    validateCrawlTarget,
    resolveScreenshotPath,
    redactUrlCredentials,
    pruneOldScreenshots,
} = require('../build/utils/security.js');

test('blocked hostnames: loopback, private, link-local, metadata', () => {
    const blocked = [
        'localhost',
        'app.localhost',
        '127.0.0.1',
        '127.0.0.53',
        '10.0.0.5',
        '172.16.0.10',
        '172.31.255.255',
        '192.168.1.10',
        '169.254.169.254', // cloud metadata endpoint
        '0.0.0.0',
        '::1',
        '[::1]',
        '::',
        'fe80::1',
        'fd00::1',
        'metadata.google.internal',
        'metadata',
    ];
    for (const host of blocked) {
        assert.equal(isBlockedHostname(host), true, `${host} should be blocked`);
    }
});

test('public hostnames and IPs are not blocked', () => {
    const allowed = [
        'example.com',
        'sub.example.co.uk',
        '8.8.8.8',
        '93.184.216.34',
        '172.32.0.1', // just outside 172.16/12
        '11.0.0.1',
        '2606:4700:4700::1111',
    ];
    for (const host of allowed) {
        assert.equal(isBlockedHostname(host), false, `${host} should be allowed`);
    }
});

test('IPv6 private/reserved detection incl. IPv4-mapped', () => {
    assert.equal(isPrivateOrReservedIp('::ffff:192.168.0.1'), true);
    assert.equal(isPrivateOrReservedIp('::ffff:8.8.8.8'), false);
    assert.equal(isPrivateOrReservedIp('fd12:3456::1'), true);
    assert.equal(isPrivateOrReservedIp('ff02::1'), true);
    assert.equal(isPrivateOrReservedIp('2001:db8::1'), true);
});

test('validateCrawlTarget rejects SSRF-y targets', async () => {
    assert.match(await validateCrawlTarget(new URL('http://169.254.169.254/latest/meta-data/')), /Blocked/);
    assert.match(await validateCrawlTarget(new URL('http://192.168.1.10/admin')), /Blocked/);
    assert.match(await validateCrawlTarget(new URL('http://10.0.0.55/')), /Blocked/);
    assert.match(await validateCrawlTarget(new URL('http://localhost:3000/x')), /Blocked/);
    assert.match(await validateCrawlTarget(new URL('ftp://example.com/')), /protocol/);
    assert.match(await validateCrawlTarget(new URL('http://intranet/')), /Invalid TLD/);
});

test('validateCrawlTarget allows public targets', async () => {
    assert.equal(await validateCrawlTarget(new URL('https://example.com/')), null);
    assert.equal(await validateCrawlTarget(new URL('https://93.184.216.34/')), null);
});

test('ALLOW_PRIVATE_URLS opts out of blocking', async () => {
    const prev = process.env.ALLOW_PRIVATE_URLS;
    process.env.ALLOW_PRIVATE_URLS = 'true';
    try {
        assert.equal(await validateCrawlTarget(new URL('http://192.168.1.10/')), null);
    } finally {
        if (prev === undefined) delete process.env.ALLOW_PRIVATE_URLS;
        else process.env.ALLOW_PRIVATE_URLS = prev;
    }
});

test('screenshot path resolution rejects traversal', () => {
    const base = '/app/local-storage/instant-screenshots';
    const uuidName = 'screenshot-123e4567-e89b-42d3-a456-426614174000.png';
    assert.equal(resolveScreenshotPath(base, uuidName), path.join(base, uuidName));
    assert.equal(resolveScreenshotPath(base, `instant-screenshots/${uuidName}`), path.join(base, uuidName));
    assert.equal(resolveScreenshotPath(base, '../../../etc/passwd'), null);
    assert.equal(resolveScreenshotPath(base, '../../../../etc/passwd'), null);
    assert.equal(resolveScreenshotPath(base, 'screenshot-not-a-uuid.png'), null);
    assert.equal(resolveScreenshotPath(base, 'pageshot-123e4567-e89b-42d3-a456-426614174000.jpg'), null);
});

test('pruneOldScreenshots deletes only expired generated screenshots', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-shots-'));
    try {
        const day = 24 * 60 * 60 * 1000;
        const now = Date.now();
        const oldShot = 'screenshot-123e4567-e89b-42d3-a456-426614174000.png';
        const freshShot = 'pageshot-123e4567-e89b-42d3-a456-426614174000.png';
        const other = 'keep-me.txt';
        for (const [name, ageDays] of [[oldShot, 10], [freshShot, 1], [other, 10]]) {
            const p = path.join(dir, name);
            fs.writeFileSync(p, 'x');
            const t = new Date(now - ageDays * day);
            fs.utimesSync(p, t, t);
        }
        // Disabled TTL deletes nothing.
        assert.equal(pruneOldScreenshots(dir, 0, now), 0);
        assert.ok(fs.existsSync(path.join(dir, oldShot)));
        // 7-day TTL deletes the old generated screenshot only.
        assert.equal(pruneOldScreenshots(dir, 7, now), 1);
        assert.ok(!fs.existsSync(path.join(dir, oldShot)));
        assert.ok(fs.existsSync(path.join(dir, freshShot)));
        assert.ok(fs.existsSync(path.join(dir, other)));
        // Missing directory is a no-op, not an error.
        assert.equal(pruneOldScreenshots(path.join(dir, 'nope'), 7, now), 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('proxy credentials are redacted before logging', () => {
    const redacted = redactUrlCredentials('http://user:s3cret@proxy.example:8080');
    assert.ok(!redacted.includes('s3cret'));
    assert.ok(redacted.includes('***'));
    assert.equal(redactUrlCredentials('not a url'), '[unparseable-url]');
    assert.equal(redactUrlCredentials(undefined), '');
});

test('AsyncContext isolates concurrent requests', async () => {
    const { AsyncContext } = require('../build/shared/index.js');
    const ctx = new AsyncContext();
    const results = await Promise.all([
        ctx.run(async () => {
            ctx.set('host', 'a.example');
            await new Promise((r) => setTimeout(r, 10));
            return ctx.get('host');
        }),
        ctx.run(async () => {
            ctx.set('host', 'b.example');
            await new Promise((r) => setTimeout(r, 1));
            return ctx.get('host');
        }),
    ]);
    assert.deepEqual(results, ['a.example', 'b.example']);
});
