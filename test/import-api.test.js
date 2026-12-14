import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { createFileStore } from "../src/store.js";

const baseConfig = {
    devAuth: true,
    isProduction: false,
    devUserName: "Dev User",
    devUserEmail: "dev@example.com",
    adminRole: "Admin",
    uploaderRole: "Uploader",
    appEnv: "test",
};

async function startApp(configOverrides = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "import-api-"));
    const store = createFileStore(dir);
    const app = createApp({
        config: { ...baseConfig, devUploader: true, ...configOverrides },
        store,
        mailer: { enabled: false },
        log: { error() {} },
    });
    let server;
    await new Promise((resolve) => (server = app.listen(0, resolve)));
    const baseUrl = "http://localhost:" + server.address().port;
    const post = (route, body) =>
        fetch(baseUrl + route, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        }).then(async (r) => ({ status: r.status, body: await r.json() }));
    return { store, server, post };
}

const encode = async (name) =>
    (
        await fs.readFile(new URL(`./fixtures/${name}`, import.meta.url))
    ).toString("base64");
const upload = async (name, fileName = name) => ({
    fileName,
    contentBase64: await encode(name),
});

let ctx;
before(async () => {
    ctx = await startApp();
});
after(() => ctx.server.close());

test("an Admin without the Uploader role gets 403 on preview and apply", async () => {
    const noUploader = await startApp({ devUploader: false });
    try {
        const body = await upload("portfolio-sample.xlsx");
        for (const route of ["preview", "apply"]) {
            const r = await noUploader.post(`/api/admin/import/${route}`, body);
            assert.equal(r.status, 403);
            assert.equal(r.body.error, "Uploader access required");
        }
        assert.equal((await noUploader.store.list()).length, 0);
    } finally {
        noUploader.server.close();
    }
});

test("preview reports counts and writes nothing", async () => {
    const own = await startApp();
    try {
        const r = await own.post(
            "/api/admin/import/preview",
            await upload("portfolio-sample.xlsx"),
        );
        assert.equal(r.status, 200);
        assert.equal(r.body.ok, true);
        assert.equal(r.body.projectCount, 3);
        assert.deepEqual(r.body.newIds, [1, 2, 3]);
        assert.deepEqual(r.body.overwriteIds, []);
        assert.equal(r.body.minId, 1);
        assert.equal(r.body.maxId, 3);
        assert.equal(r.body.cleaned.length, 1);
        assert.equal((await own.store.list()).length, 0);
        assert.equal(
            (await own.store.listAudit({ limit: 10 })).entries.length,
            0,
        );
    } finally {
        own.server.close();
    }
});

test("apply writes the rows, one audit entry, and returns the previous rows as a snapshot", async () => {
    const own = await startApp();
    try {
        const first = await own.post(
            "/api/admin/import/apply",
            await upload("portfolio-sample.xlsx", "portfolio.xlsx"),
        );
        assert.equal(first.status, 200);
        assert.equal(first.body.written, 3);
        assert.equal(first.body.newCount, 3);
        assert.deepEqual(first.body.snapshot, []);
        assert.equal((await own.store.list()).length, 3);
        const { entries } = await own.store.listAudit({ limit: 10 });
        assert.equal(entries.length, 1);
        assert.equal(entries[0].action, "portfolio.imported");
        assert.equal(entries[0].actorEmail, "dev@example.com");
        assert.equal(entries[0].details.fileName, "portfolio.xlsx");

        const second = await own.post(
            "/api/admin/import/apply",
            await upload("portfolio-sample.xlsx"),
        );
        assert.equal(second.body.overwrittenCount, 3);
        assert.equal(second.body.snapshot.length, 3);
        assert.equal((await own.store.list()).length, 3);
    } finally {
        own.server.close();
    }
});

test("a file that is not an xlsx is a 400 with a readable message and nothing is written", async () => {
    const own = await startApp();
    try {
        const r = await own.post("/api/admin/import/apply", {
            fileName: "x.xlsx",
            contentBase64: Buffer.from("not a workbook").toString("base64"),
        });
        assert.equal(r.status, 400);
        assert.match(r.body.error, /not a readable \.xlsx/);
        assert.equal((await own.store.list()).length, 0);
    } finally {
        own.server.close();
    }
});

test("a workbook without the Project Summary sheet is a 400", async () => {
    const r = await ctx.post(
        "/api/admin/import/preview",
        await upload("portfolio-no-sheet.xlsx"),
    );
    assert.equal(r.status, 400);
    assert.match(r.body.error, /no "Project Summary" sheet/);
});

test("a workbook with no projects cannot be applied", async () => {
    const own = await startApp();
    try {
        const preview = await own.post(
            "/api/admin/import/preview",
            await upload("portfolio-empty.xlsx"),
        );
        assert.equal(preview.body.ok, false);
        assert.ok(
            preview.body.problems.includes("No projects found in the workbook"),
        );
        const apply = await own.post(
            "/api/admin/import/apply",
            await upload("portfolio-empty.xlsx"),
        );
        assert.equal(apply.status, 400);
        assert.equal((await own.store.list()).length, 0);
    } finally {
        own.server.close();
    }
});

test("a validation problem blocks apply and nothing is written", async () => {
    const own = await startApp();
    try {
        const r = await own.post(
            "/api/admin/import/apply",
            await upload("portfolio-invalid.xlsx"),
        );
        assert.equal(r.status, 400);
        assert.equal(r.body.problems.length, 1);
        assert.equal((await own.store.list()).length, 0);
    } finally {
        own.server.close();
    }
});

test("bad request bodies are 400s", async () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 1, 1).toString("base64");
    const cases = [
        {},
        { fileName: "x.xlsx" },
        { fileName: "x.xlsx", contentBase64: "" },
        { fileName: 5, contentBase64: "AAAA" },
        { fileName: "x.xlsx", contentBase64: big },
    ];
    for (const body of cases) {
        const r = await ctx.post("/api/admin/import/preview", body);
        assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
    }
    const tooBig = await ctx.post("/api/admin/import/preview", cases.at(-1));
    assert.match(tooBig.body.error, /larger than 3 MB/);
});

test("a body over the 5 MB body limit is a 413 with a readable message, not a 500", async () => {
    const huge = Buffer.alloc(6 * 1024 * 1024, 1).toString("base64");
    const r = await ctx.post("/api/admin/import/preview", {
        fileName: "x.xlsx",
        contentBase64: huge,
    });
    assert.equal(r.status, 413);
    assert.match(r.body.error, /too large/i);
});
