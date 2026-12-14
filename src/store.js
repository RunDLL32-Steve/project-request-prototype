// Storage for requests, per-admin preferences and the audit log.
// DynamoDB when DDB_TABLE is set (production), otherwise local JSON files (local dev only).
// Project ID is an auto-incrementing integer (1,2,3,...) and the unique key.
// Every change is stored together with its audit entries (one transaction / one locked write),
// so a change never exists without its audit entry or the reverse.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
    DynamoDBDocumentClient,
    PutCommand,
    UpdateCommand,
    GetCommand,
    ScanCommand,
    QueryCommand,
    TransactWriteCommand,
    BatchWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { FIELDS } from "./schema.js";
import { assertEditable, withDefaults } from "./request-rules.js";
import {
    AUDIT_ACTIONS,
    AUDIT_PARTITION,
    buildAuditEntry,
    buildRequestChangeEntry,
    decodeCursor,
    diffChanges,
    encodeCursor,
    toPublicEntry,
} from "./audit.js";

// Reserved item (projectId 0) in the same table holding the last issued Project ID.
const COUNTER_ID = 0;

// An edit re-reads the row and retries if someone else changed it in between.
const MAX_EDIT_ATTEMPTS = 3;

/** A new request row: every field present, hidden fields blank, status "New". */
export function blankRow() {
    const row = Object.fromEntries(
        FIELDS.map((f) => [f.key, f.defaultValue ?? null]),
    );
    row.status = "New";
    return row;
}

const isTransactionCancelled = (error) =>
    error.name === "TransactionCanceledException";
// Worth re-reading the row and trying again: the row changed since we read it, or another
// transaction was touching it at the same moment.
const isRetryableCancellation = (error) =>
    isTransactionCancelled(error) &&
    (error.CancellationReasons?.[0]?.Code === "ConditionalCheckFailed" ||
        error.CancellationReasons?.some(
            (reason) => reason.Code === "TransactionConflict",
        ));

/** A Put of one audit entry into the audit table, for use inside a transaction. */
const auditPut = (auditTable, entry) => ({
    Put: {
        TableName: auditTable,
        Item: { auditPartition: AUDIT_PARTITION, ...entry },
    },
});

// DynamoDB takes at most 25 puts per batch write and may hand some back unprocessed.
const BATCH_SIZE = 25;
const MAX_BATCH_ATTEMPTS = 5;

/** What an import will do: which file rows are new, which replace a stored row. */
function classifyImport(rows, existingRows) {
    const existingIds = new Set(existingRows.map((r) => r.projectId));
    const fileIds = new Set(rows.map((r) => r.projectId));
    return {
        newIds: rows
            .map((r) => r.projectId)
            .filter((id) => !existingIds.has(id)),
        overwrittenIds: rows
            .map((r) => r.projectId)
            .filter((id) => existingIds.has(id)),
        snapshot: existingRows.filter((r) => fileIds.has(r.projectId)),
    };
}

/** The audit entry for one portfolio upload. */
function importAuditEntry(actor, meta, rows, { newIds, overwrittenIds }) {
    return buildAuditEntry(actor, AUDIT_ACTIONS.portfolioImported, {
        details: {
            fileName: meta.fileName,
            projectCount: rows.length,
            newCount: newIds.length,
            overwrittenCount: overwrittenIds.length,
        },
    });
}

/** `doc` can be injected for tests. */
export function createDdbStore({
    table,
    prefsTable,
    auditTable,
    region,
    retryDelayMs = 200,
    doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
        marshallOptions: { removeUndefinedValues: true },
    }),
}) {
    return {
        kind: "dynamodb",
        async create(values, actor) {
            // Atomic counter => unique, sequential IDs even under concurrency. A counter
            // value can't be read back inside a transaction, so it is incremented first
            // (a failure after this only leaves a gap in the Project IDs).
            const c = await doc.send(
                new UpdateCommand({
                    TableName: table,
                    Key: { projectId: COUNTER_ID },
                    UpdateExpression: "ADD lastId :one",
                    ExpressionAttributeValues: { ":one": 1 },
                    ReturnValues: "UPDATED_NEW",
                }),
            );
            const row = {
                ...blankRow(),
                ...values,
                projectId: c.Attributes.lastId,
            };
            const entry = buildAuditEntry(actor, AUDIT_ACTIONS.requestCreated, {
                projectId: row.projectId,
                details: { projectName: row.projectName ?? null },
            });
            await doc.send(
                new TransactWriteCommand({
                    TransactItems: [
                        {
                            Put: {
                                TableName: table,
                                Item: row,
                                ConditionExpression:
                                    "attribute_not_exists(projectId)",
                            },
                        },
                        auditPut(auditTable, entry),
                    ],
                }),
            );
            return row;
        },
        async list() {
            const items = [];
            let key;
            do {
                const r = await doc.send(
                    new ScanCommand({
                        TableName: table,
                        ExclusiveStartKey: key,
                    }),
                );
                items.push(...(r.Items || []));
                key = r.LastEvaluatedKey;
            } while (key);
            return items
                .filter((i) => i.projectId !== COUNTER_ID)
                .sort((a, b) => a.projectId - b.projectId);
        },
        async update(projectId, changes, actor) {
            for (let attempt = 1; attempt <= MAX_EDIT_ATTEMPTS; attempt++) {
                const read = await doc.send(
                    new GetCommand({
                        TableName: table,
                        Key: { projectId },
                        ConsistentRead: true,
                    }),
                );
                const row = read.Item;
                if (!row) return null;
                assertEditable(row, changes);
                const diffs = diffChanges(withDefaults(row), changes);
                if (!diffs.length) return row;

                // Commit only if each changed field still holds the value we read, so the
                // old value in the audit entry is exactly what was replaced.
                const names = {};
                const values = {};
                const conditions = ["attribute_exists(projectId)"];
                const assignments = [];
                diffs.forEach(({ field, oldValue, newValue }, i) => {
                    names[`#k${i}`] = field;
                    values[`:new${i}`] = newValue;
                    assignments.push(`#k${i} = :new${i}`);
                    if (field in row) {
                        values[`:old${i}`] = oldValue;
                        conditions.push(`#k${i} = :old${i}`);
                    } else {
                        conditions.push(`attribute_not_exists(#k${i})`);
                    }
                });
                // A change that is not itself a delete/restore must also still find the row in the
                // state we checked (a concurrent delete cancels it, so a deleted row is never edited).
                if (!diffs.some((diff) => diff.field === "isDeleted")) {
                    names["#del"] = "isDeleted";
                    if ("isDeleted" in row) {
                        values[":del"] = row.isDeleted;
                        conditions.push("#del = :del");
                    } else {
                        conditions.push("attribute_not_exists(#del)");
                    }
                }
                const entries = diffs.map((diff) =>
                    buildRequestChangeEntry(actor, projectId, diff),
                );
                try {
                    await doc.send(
                        new TransactWriteCommand({
                            TransactItems: [
                                {
                                    Update: {
                                        TableName: table,
                                        Key: { projectId },
                                        UpdateExpression:
                                            "SET " + assignments.join(", "),
                                        ConditionExpression:
                                            conditions.join(" AND "),
                                        ExpressionAttributeNames: names,
                                        ExpressionAttributeValues: values,
                                    },
                                },
                                ...entries.map((entry) =>
                                    auditPut(auditTable, entry),
                                ),
                            ],
                        }),
                    );
                    return { ...row, ...changes };
                } catch (e) {
                    if (!isRetryableCancellation(e)) throw e;
                }
            }
            throw Object.assign(
                new Error("This record was changed by someone else"),
                { name: "EditConflict" },
            );
        },
        // Replace-by-Project-ID refresh from the portfolio workbook. Not one transaction (far more than
        // 100 rows): the ID counter is raised first (so a new request can never be issued an ID that an
        // imported row is about to take), then rows go in batches and the audit entry last, so an
        // interrupted import leaves no audit entry and can simply be run again (the puts are idempotent).
        async importRows(rows, actor, meta) {
            const plan = classifyImport(rows, await this.list());
            try {
                const maxId = Math.max(...rows.map((r) => r.projectId));
                try {
                    await doc.send(
                        new UpdateCommand({
                            TableName: table,
                            Key: { projectId: COUNTER_ID },
                            UpdateExpression: "SET lastId = :v",
                            ConditionExpression:
                                "attribute_not_exists(lastId) OR lastId < :v",
                            ExpressionAttributeValues: { ":v": maxId },
                        }),
                    );
                } catch (e) {
                    if (e.name !== "ConditionalCheckFailedException") throw e;
                }
                for (let i = 0; i < rows.length; i += BATCH_SIZE) {
                    let pending = rows
                        .slice(i, i + BATCH_SIZE)
                        .map((Item) => ({ PutRequest: { Item } }));
                    for (let attempt = 1; pending.length; attempt++) {
                        if (attempt > MAX_BATCH_ATTEMPTS)
                            throw new Error(
                                "DynamoDB did not accept every row of the import; run it again",
                            );
                        if (attempt > 1)
                            await new Promise((r) =>
                                setTimeout(r, retryDelayMs * attempt),
                            );
                        const r = await doc.send(
                            new BatchWriteCommand({
                                RequestItems: { [table]: pending },
                            }),
                        );
                        pending = r?.UnprocessedItems?.[table] ?? [];
                    }
                }
                await doc.send(
                    new PutCommand({
                        TableName: auditTable,
                        Item: {
                            auditPartition: AUDIT_PARTITION,
                            ...importAuditEntry(actor, meta, rows, plan),
                        },
                    }),
                );
            } catch (e) {
                // Some rows may already be overwritten: hand the pre-import copies back so the
                // caller can still give the user their backup.
                e.snapshot = plan.snapshot;
                throw e;
            }
            return { written: rows.length, ...plan };
        },
        // Per-admin preferences: one item per user (partition key userId).
        async getPrefs(userId) {
            const r = await doc.send(
                new GetCommand({ TableName: prefsTable, Key: { userId } }),
            );
            return r.Item || null;
        },
        async setPrefs(userId, prefs, auditEntries = []) {
            const item = {
                ...prefs,
                userId,
                updatedAt: new Date().toISOString(),
            };
            if (!auditEntries.length) {
                await doc.send(
                    new PutCommand({ TableName: prefsTable, Item: item }),
                );
                return item;
            }
            await doc.send(
                new TransactWriteCommand({
                    TransactItems: [
                        { Put: { TableName: prefsTable, Item: item } },
                        ...auditEntries.map((entry) =>
                            auditPut(auditTable, entry),
                        ),
                    ],
                }),
            );
            return item;
        },
        // Newest first, paged by an opaque cursor (see encodeCursor). Reads one extra
        // item to know whether another page exists.
        async listAudit({ limit = 50, cursor = null } = {}) {
            const startAfter = decodeCursor(cursor);
            const r = await doc.send(
                new QueryCommand({
                    TableName: auditTable,
                    KeyConditionExpression: "auditPartition = :partition",
                    ExpressionAttributeValues: {
                        ":partition": AUDIT_PARTITION,
                    },
                    ScanIndexForward: false,
                    Limit: limit + 1,
                    ExclusiveStartKey: startAfter
                        ? {
                              auditPartition: AUDIT_PARTITION,
                              sortKey: startAfter,
                          }
                        : undefined,
                }),
            );
            const items = r.Items || [];
            const page = items.slice(0, limit);
            return {
                entries: page.map(toPublicEntry),
                nextCursor:
                    items.length > limit
                        ? encodeCursor(page[page.length - 1].sortKey)
                        : null,
            };
        },
    };
}

export function createFileStore(dir) {
    const file = path.join(dir, "requests.json");
    const prefsFile = path.join(dir, "prefs.json");
    const auditFile = path.join(dir, "audit.json");
    let chain = Promise.resolve(); // serialize writes
    const readJson = async (f, fallback) => {
        try {
            return JSON.parse(await fs.readFile(f, "utf8"));
        } catch (e) {
            if (e.code === "ENOENT") return fallback;
            throw e;
        }
    };
    const writeJson = (f, d) =>
        fs
            .mkdir(dir, { recursive: true })
            .then(() => fs.writeFile(f, JSON.stringify(d, null, 2)));
    const locked = (fn) => (chain = chain.then(fn, fn));
    const appendAudit = async (entries) => {
        if (!entries.length) return;
        const all = await readJson(auditFile, []);
        await writeJson(auditFile, [...all, ...entries]);
    };
    return {
        kind: "file",
        create: (values, actor) =>
            locked(async () => {
                const d = await readJson(file, { lastId: 0, rows: [] });
                d.lastId += 1;
                const row = { ...blankRow(), ...values, projectId: d.lastId };
                d.rows.push(row);
                await writeJson(file, d);
                await appendAudit([
                    buildAuditEntry(actor, AUDIT_ACTIONS.requestCreated, {
                        projectId: row.projectId,
                        details: { projectName: row.projectName ?? null },
                    }),
                ]);
                return row;
            }),
        list: async () => (await readJson(file, { lastId: 0, rows: [] })).rows,
        update: (projectId, changes, actor) =>
            locked(async () => {
                const d = await readJson(file, { lastId: 0, rows: [] });
                const row = d.rows.find((r) => r.projectId === projectId);
                if (!row) return null;
                assertEditable(row, changes);
                const diffs = diffChanges(withDefaults(row), changes);
                if (!diffs.length) return row;
                Object.assign(row, changes);
                await writeJson(file, d);
                await appendAudit(
                    diffs.map((diff) =>
                        buildRequestChangeEntry(actor, projectId, diff),
                    ),
                );
                return row;
            }),
        importRows: (rows, actor, meta) =>
            locked(async () => {
                const d = await readJson(file, { lastId: 0, rows: [] });
                const plan = classifyImport(rows, d.rows);
                const replaced = new Set(rows.map((r) => r.projectId));
                d.rows = [
                    ...d.rows.filter((r) => !replaced.has(r.projectId)),
                    ...rows,
                ].sort((a, b) => a.projectId - b.projectId);
                d.lastId = Math.max(d.lastId, ...rows.map((r) => r.projectId));
                await writeJson(file, d);
                await appendAudit([importAuditEntry(actor, meta, rows, plan)]);
                return { written: rows.length, ...plan };
            }),
        getPrefs: async (userId) =>
            (await readJson(prefsFile, {}))[userId] || null,
        setPrefs: (userId, prefs, auditEntries = []) =>
            locked(async () => {
                const all = await readJson(prefsFile, {});
                all[userId] = {
                    ...prefs,
                    userId,
                    updatedAt: new Date().toISOString(),
                };
                await writeJson(prefsFile, all);
                await appendAudit(auditEntries);
                return all[userId];
            }),
        // Newest first, paged by an opaque cursor (see encodeCursor).
        listAudit: async ({ limit = 50, cursor = null } = {}) => {
            const startAfter = decodeCursor(cursor);
            const all = await readJson(auditFile, []);
            const newestFirst = all.sort((a, b) =>
                a.sortKey < b.sortKey ? 1 : -1,
            );
            const remaining = startAfter
                ? newestFirst.filter((entry) => entry.sortKey < startAfter)
                : newestFirst;
            const page = remaining.slice(0, limit);
            return {
                entries: page.map(toPublicEntry),
                nextCursor:
                    remaining.length > limit
                        ? encodeCursor(page[page.length - 1].sortKey)
                        : null,
            };
        },
    };
}

export function createStore(config) {
    if (config.ddbTable) {
        if (!config.prefsTable)
            throw new Error("PREFS_TABLE must be set when DDB_TABLE is set");
        if (!config.auditTable)
            throw new Error("AUDIT_TABLE must be set when DDB_TABLE is set");
        return createDdbStore({
            table: config.ddbTable,
            prefsTable: config.prefsTable,
            auditTable: config.auditTable,
            region: config.region,
        });
    }
    return createFileStore(
        path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data"),
    );
}
