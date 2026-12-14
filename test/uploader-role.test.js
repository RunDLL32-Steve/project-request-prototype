import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { createAuth, userFlags } from "../src/auth.js";
import { createFileStore } from "../src/store.js";

const cfg = { adminRole: "Admin", uploaderRole: "Uploader" };

test("userFlags: Admin and Uploader can upload", () => {
    assert.deepEqual(userFlags(["Admin", "Uploader"], cfg), {
        isAdmin: true,
        canUpload: true,
    });
});

test("userFlags: Uploader without Admin cannot upload", () => {
    assert.deepEqual(userFlags(["Uploader"], cfg), {
        isAdmin: false,
        canUpload: false,
    });
});

test("userFlags: Admin without Uploader cannot upload", () => {
    assert.deepEqual(userFlags(["Admin"], cfg), {
        isAdmin: true,
        canUpload: false,
    });
});

test("userFlags: no roles means no flags", () => {
    const none = { isAdmin: false, canUpload: false };
    assert.deepEqual(userFlags([], cfg), none);
    assert.deepEqual(userFlags(undefined, cfg), none);
});

function runMiddleware(user) {
    const calls = { status: null, body: null, next: false };
    const res = {
        status(code) {
            calls.status = code;
            return this;
        },
        json(body) {
            calls.body = body;
            return this;
        },
    };
    const { requireUploader } = createAuth({ devAuth: false });
    requireUploader({ user }, res, () => (calls.next = true));
    return calls;
}

test("requireUploader rejects an admin who lacks the Uploader role", () => {
    const calls = runMiddleware({ isAdmin: true, canUpload: false });
    assert.equal(calls.status, 403);
    assert.equal(calls.body.error, "Uploader access required");
    assert.equal(calls.next, false);
});

test("requireUploader lets a user with canUpload through", () => {
    const calls = runMiddleware({ isAdmin: true, canUpload: true });
    assert.equal(calls.next, true);
    assert.equal(calls.status, null);
});

const baseConfig = {
    devAuth: true,
    isProduction: false,
    devUserName: "Dev User",
    devUserEmail: "dev@example.com",
    adminRole: "Admin",
    uploaderRole: "Uploader",
    appEnv: "test",
};

async function meWith(devUploader) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "uploader-"));
    const app = createApp({
        config: { ...baseConfig, devUploader },
        store: createFileStore(dir),
        mailer: { enabled: false },
        log: { error() {} },
    });
    let server;
    await new Promise((resolve) => (server = app.listen(0, resolve)));
    try {
        const response = await fetch(
            `http://localhost:${server.address().port}/api/me`,
        );
        return await response.json();
    } finally {
        server.close();
    }
}

test("/api/me reports canUpload true for a dev user who is an uploader", async () => {
    assert.equal((await meWith(true)).canUpload, true);
});

test("/api/me reports canUpload false when the dev user is not an uploader", async () => {
    assert.equal((await meWith(false)).canUpload, false);
});
