import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { createFileStore } from "../src/store.js";

let server, base, dir, store;
before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "admin-add-"));
    store = createFileStore(dir);
    const app = createApp({
        config: {
            devAuth: true,
            isProduction: false,
            devUserName: "Admin Person",
            devUserEmail: "admin@example.com",
            adminRole: "Admin",
            uploaderRole: "Uploader",
            appEnv: "test",
        },
        store,
        mailer: {
            enabled: true,
            send: () => assert.fail("manual entry must not send email"),
        },
        log: { error() {} },
    });
    await new Promise((resolve) => (server = app.listen(0, resolve)));
    base = `http://localhost:${server.address().port}`;
});
after(async () => {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
});

const post = (body) =>
    fetch(base + "/api/admin/requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });

const required = {
    requestDate: "2026-12-01",
    projectName: "Manual project",
    executiveSponsor: "Jane Exec",
    sponsorEmail: "jane@example.com",
    projectCategory: "Infrastructure",
    businessReason: "Reason",
    expectedBenefit: "Benefit",
    estimatedAnnualBenefit: "5,000",
};

test("an admin can add a request with required and admin-only fields", async () => {
    const res = await post({
        ...required,
        priority: "High",
        approvedTotalBudget: "12000.50",
        keyRisksIssues: "None",
    });
    assert.equal(res.status, 201);
    const { projectId, row } = await res.json();
    assert.equal(projectId, 1);
    assert.equal(row.executiveSponsor, "Jane Exec");
    assert.equal(row.estimatedAnnualBenefit, 5000);
    assert.equal(row.priority, "High");
    assert.equal(row.approvedTotalBudget, 12000.5);
    assert.equal(row.status, "New");
    assert.equal(row.isDeleted, "No");
    assert.ok(row.submittedAt);
    const audit = await store.listAudit({ limit: 5 });
    assert.equal(audit.entries[0].action, "request.created");
    assert.equal(audit.entries[0].actorEmail, "admin@example.com");
});

test("missing required fields are rejected and nothing is saved", async () => {
    const { projectName, ...rest } = required;
    const res = await post(rest);
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /Project Name is required/);
    assert.equal((await store.list()).length, 1);
});

test("system fields and the deleted flag cannot be supplied", async () => {
    const res = await post({
        ...required,
        projectId: 99,
        isDeleted: "Yes",
        submittedAt: "2000-01-01",
    });
    const { row } = await res.json();
    assert.notEqual(row.projectId, 99);
    assert.equal(row.isDeleted, "No");
    assert.notEqual(row.submittedAt, "2000-01-01");
});
