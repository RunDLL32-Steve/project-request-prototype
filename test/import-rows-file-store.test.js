import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createFileStore, blankRow } from "../src/store.js";

const actor = { name: "Uploader", email: "up@example.com" };
const meta = { fileName: "portfolio.xlsx" };
const fileRow = (projectId, projectName) => ({
    ...blankRow(),
    projectId,
    legacyId: `IT-${String(projectId).padStart(3, "0")}`,
    projectName,
});

async function storeWith(rowCount, extraIds = []) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "import-rows-"));
    const store = createFileStore(dir);
    for (let i = 1; i <= rowCount; i++)
        await store.create({ projectName: `Old ${i}` }, actor);
    const file = path.join(dir, "requests.json");
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    for (const id of extraIds)
        data.rows.push({
            ...blankRow(),
            projectId: id,
            projectName: `Own ${id}`,
        });
    data.lastId = Math.max(data.lastId, ...extraIds, 0);
    await fs.writeFile(file, JSON.stringify(data));
    return { store, dir };
}

test("importRows overwrites rows with the same ID, adds new ones and leaves other IDs alone", async () => {
    const { store } = await storeWith(3, [92]);
    await store.update(2, { isDeleted: "Yes" }, actor);
    const before3 = (await store.list()).find((r) => r.projectId === 3);
    const before92 = (await store.list()).find((r) => r.projectId === 92);

    const result = await store.importRows(
        [fileRow(1, "New 1"), fileRow(2, "New 2"), fileRow(4, "New 4")],
        actor,
        meta,
    );

    assert.deepEqual(result.newIds, [4]);
    assert.deepEqual(result.overwrittenIds, [1, 2]);
    assert.equal(result.written, 3);
    assert.deepEqual(result.snapshot.map((r) => r.projectId).sort(), [1, 2]);
    assert.equal(
        result.snapshot.find((r) => r.projectId === 2).isDeleted,
        "Yes",
    );

    const after = await store.list();
    const byId = (id) => after.find((r) => r.projectId === id);
    assert.equal(byId(1).projectName, "New 1");
    assert.equal(byId(2).projectName, "New 2");
    assert.notEqual(byId(2).isDeleted, "Yes");
    assert.equal(byId(4).projectName, "New 4");
    assert.deepEqual(byId(3), before3);
    assert.deepEqual(byId(92), before92);
});

test("importRows raises the ID counter to the highest imported ID and never lowers it", async () => {
    const { store } = await storeWith(3);
    await store.importRows([fileRow(10, "Ten")], actor, meta);
    assert.equal(
        (await store.create({ projectName: "Next" }, actor)).projectId,
        11,
    );
    await store.importRows([fileRow(2, "Two")], actor, meta);
    assert.equal(
        (await store.create({ projectName: "Next" }, actor)).projectId,
        12,
    );
});

test("importRows writes exactly one portfolio.imported audit entry with the counts", async () => {
    const { store } = await storeWith(2);
    const before = (await store.listAudit({ limit: 200 })).entries.length;
    await store.importRows([fileRow(1, "A"), fileRow(5, "E")], actor, meta);
    const { entries } = await store.listAudit({ limit: 200 });
    assert.equal(entries.length, before + 1);
    assert.equal(entries[0].action, "portfolio.imported");
    assert.equal(entries[0].actorEmail, "up@example.com");
    assert.deepEqual(entries[0].details, {
        fileName: "portfolio.xlsx",
        projectCount: 2,
        newCount: 1,
        overwrittenCount: 1,
    });
});

test("importRows is idempotent: running it twice leaves the same rows", async () => {
    const { store } = await storeWith(1);
    const rows = [fileRow(1, "A"), fileRow(2, "B")];
    await store.importRows(rows, actor, meta);
    const first = await store.list();
    const second = await store.importRows(rows, actor, meta);
    assert.deepEqual(await store.list(), first);
    assert.deepEqual(second.newIds, []);
});
