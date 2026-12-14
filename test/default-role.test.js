import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { createAuth, userFlags } from "../src/auth.js";
import { createFileStore } from "../src/store.js";

const config = {
    devAuth: false,
    isProduction: true,
    adminRole: "Admin",
    uploaderRole: "Uploader",
    userRole: "Default",
    appEnv: "test",
};

// A user whose token carries only the Default role, with flags computed the way auth.js computes them.
const defaultUser = {
    id: "default-user",
    name: "Pat Default",
    email: "pat@example.com",
    ...userFlags(["Default"], config),
};
const real = createAuth(config);
const auth = {
    ...real,
    authenticate: (req, res, next) => {
        req.user = defaultUser;
        next();
    },
};

let server, base, dir, store;
before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "default-role-"));
    store = createFileStore(dir);
    const app = createApp({
        config,
        auth,
        store,
        mailer: { enabled: false },
        log: { error() {} },
    });
    await new Promise((resolve) => (server = app.listen(0, resolve)));
    base = `http://localhost:${server.address().port}`;
});
after(async () => {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
});

const call = (method, url, body) =>
    fetch(base + url, {
        method,
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
    });

test("a Default user has no admin or upload flags", () => {
    assert.deepEqual(userFlags(["Default"], config), {
        isAdmin: false,
        canUpload: false,
    });
});

test("/api/me tells the pages the Default user is not an admin", async () => {
    const me = await (await call("GET", "/api/me")).json();
    assert.equal(me.isAdmin, false);
    assert.equal(me.canUpload, false);
});

const adminRoutes = [
    ["GET", "/api/admin/requests"],
    ["POST", "/api/admin/requests", { projectName: "x" }],
    ["PATCH", "/api/admin/requests/1", { status: "Complete" }],
    ["PATCH", "/api/admin/requests/1", { isDeleted: "Yes" }],
    ["GET", "/api/admin/prefs"],
    ["PUT", "/api/admin/prefs", { columnOrder: [] }],
    ["POST", "/api/admin/saved-filters", { name: "x", filters: {} }],
    ["DELETE", "/api/admin/saved-filters/abc"],
    ["POST", "/api/admin/import/preview", { fileName: "a.xlsx" }],
    ["POST", "/api/admin/import/apply", { fileName: "a.xlsx" }],
    ["GET", "/api/admin/audit-log"],
];
for (const [method, url, body] of adminRoutes) {
    test(`Default user gets 403 on ${method} ${url}`, async () => {
        const res = await call(method, url, body);
        assert.equal(res.status, 403);
    });
}

test("a Default user can submit a request, but cannot set admin-only fields", async () => {
    const res = await call("POST", "/api/requests", {
        requestDate: "2026-12-14",
        projectName: "Role test",
        projectCategory: "Infrastructure",
        businessReason: "Because",
        expectedBenefit: "Faster",
        estimatedAnnualBenefit: "1000",
        executiveSponsor: "Someone Else",
        sponsorEmail: "else@example.com",
        priority: "High",
        status: "Complete",
        isDeleted: "Yes",
    });
    const text = await res.text();
    assert.equal(res.status, 201, text);
    {
        const rows = await store.list();
        const row = rows.find((r) => r.projectName === "Role test");
        assert.equal(row.executiveSponsor, "Pat Default");
        assert.equal(row.sponsorEmail, "pat@example.com");
        assert.equal(row.status, "New");
        assert.notEqual(row.priority, "High");
        assert.notEqual(row.isDeleted, "Yes");
    }
});
