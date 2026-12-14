import { test } from "node:test";
import assert from "node:assert/strict";
import { createDdbStore, blankRow } from "../src/store.js";

const actor = { name: "Uploader", email: "up@example.com" };
const meta = { fileName: "portfolio.xlsx" };
const TABLES = { table: "Requests", prefsTable: "Prefs", auditTable: "Audit" };
const makeRows = (n) =>
    Array.from({ length: n }, (_, i) => ({
        ...blankRow(),
        projectId: i + 1,
        projectName: `P${i + 1}`,
    }));

function fakeDoc(respond) {
    const sent = [];
    return {
        sent,
        send: async (command) => {
            const name = command.constructor.name;
            sent.push({ name, input: command.input });
            return respond(name, command.input, sent);
        },
    };
}
const defaultRespond = (name) => (name === "ScanCommand" ? { Items: [] } : {});
const batches = (doc) => doc.sent.filter((c) => c.name === "BatchWriteCommand");

test("importRows writes 25 rows per batch, then the counter, then the audit entry last", async () => {
    const doc = fakeDoc(defaultRespond);
    const store = createDdbStore({ ...TABLES, doc });
    const result = await store.importRows(makeRows(60), actor, meta);
    assert.deepEqual(
        batches(doc).map((c) => c.input.RequestItems.Requests.length),
        [25, 25, 10],
    );
    const last = doc.sent.at(-1);
    assert.equal(last.name, "PutCommand");
    assert.equal(last.input.TableName, "Audit");
    assert.equal(last.input.Item.action, "portfolio.imported");
    assert.equal(last.input.Item.auditPartition, "AUDIT");
    const counter = doc.sent.find((c) => c.name === "UpdateCommand");
    assert.deepEqual(counter.input.Key, { projectId: 0 });
    assert.match(
        counter.input.ConditionExpression,
        /attribute_not_exists\(lastId\) OR lastId < :v/,
    );
    assert.equal(counter.input.ExpressionAttributeValues[":v"], 60);
    assert.equal(result.written, 60);
    assert.equal(result.newIds.length, 60);
});

test("importRows resends exactly the items DynamoDB left unprocessed", async () => {
    let first = true;
    const doc = fakeDoc((name, input) => {
        if (name === "ScanCommand") return { Items: [] };
        if (name === "BatchWriteCommand" && first) {
            first = false;
            return {
                UnprocessedItems: {
                    Requests: input.RequestItems.Requests.slice(0, 2),
                },
            };
        }
        return {};
    });
    const store = createDdbStore({ ...TABLES, doc, retryDelayMs: 0 });
    await store.importRows(makeRows(5), actor, meta);
    assert.equal(batches(doc).length, 2);
    assert.deepEqual(
        batches(doc)[1].input.RequestItems.Requests.map(
            (r) => r.PutRequest.Item.projectId,
        ),
        [1, 2],
    );
});

test("importRows throws and writes no audit entry when a batch stays unprocessed", async () => {
    const doc = fakeDoc((name, input) =>
        name === "ScanCommand"
            ? { Items: [] }
            : name === "BatchWriteCommand"
              ? { UnprocessedItems: { Requests: input.RequestItems.Requests } }
              : {},
    );
    const store = createDdbStore({ ...TABLES, doc, retryDelayMs: 0 });
    await assert.rejects(store.importRows(makeRows(3), actor, meta));
    assert.ok(!doc.sent.some((c) => c.name === "PutCommand"));
});

test("importRows snapshots only the existing rows in the file and tolerates a counter that is already higher", async () => {
    const existing = [
        { ...blankRow(), projectId: 0, lastId: 92 },
        { ...blankRow(), projectId: 1, projectName: "Old" },
        { ...blankRow(), projectId: 92, projectName: "Own" },
    ];
    const doc = fakeDoc((name) => {
        if (name === "ScanCommand") return { Items: existing };
        if (name === "UpdateCommand")
            throw Object.assign(new Error("condition"), {
                name: "ConditionalCheckFailedException",
            });
        return {};
    });
    const store = createDdbStore({ ...TABLES, doc });
    const result = await store.importRows(makeRows(2), actor, meta);
    assert.deepEqual(
        result.snapshot.map((r) => r.projectId),
        [1],
    );
    assert.deepEqual(result.overwrittenIds, [1]);
    assert.deepEqual(result.newIds, [2]);
    assert.equal(doc.sent.at(-1).input.TableName, "Audit");
});

test("importRows returns the pre-import rows on the error when a later batch fails", async () => {
    const existing = { ...blankRow(), projectId: 1, projectName: "Old" };
    let writes = 0;
    const doc = fakeDoc((name) => {
        if (name === "ScanCommand") return { Items: [existing] };
        if (name === "BatchWriteCommand" && ++writes === 2)
            throw new Error("throttled");
        return {};
    });
    const store = createDdbStore({ ...TABLES, doc });
    await assert.rejects(
        () => store.importRows(makeRows(60), actor, meta),
        (e) => {
            assert.equal(e.message, "throttled");
            assert.deepEqual(e.snapshot, [existing]);
            return true;
        },
    );
});
