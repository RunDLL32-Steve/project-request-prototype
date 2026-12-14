// Seeds the requests table from the portfolio spreadsheet (converted by scripts/xlsx-to-json.py).
//
//   node scripts/seed-projects.mjs <projects.json>                              # DRY RUN: map + validate, write nothing
//   node scripts/seed-projects.mjs <projects.json> --apply --table <name> [--region us-east-1]
//
// Uses the standard AWS credential chain (sign in first with `aws login`). Safe to re-run: each row is written
// with attribute_not_exists(projectId), so existing projects are never overwritten, and the ID counter only
// ever moves up. Prints a validation report; --apply refuses to run if any value fails validation.
import fs from "node:fs";
import { mapPortfolioRecords } from "../src/portfolio-import.js";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const flag = (n) => {
    const i = args.indexOf(n);
    return i >= 0 ? args[i + 1] : null;
};
const apply = args.includes("--apply");
const replace = args.includes("--replace"); // overwrite existing rows (after a backup)
const table = flag("--table");
const region = flag("--region") || "us-east-1";
if (!file || (apply && !table)) {
    console.error(
        "usage: seed-projects.mjs <projects.json> [--apply --table <name> [--region r]]",
    );
    process.exit(2);
}

const raw = JSON.parse(fs.readFileSync(file, "utf8"));
const { rows, problems, cleaned, unknownColumns } = mapPortfolioRecords(raw);

if (!rows.length) {
    console.error(problems.join("\n"));
    process.exit(1);
}
const ids = rows.map((r) => r.projectId);
const maxId = Math.max(...ids);
console.log(
    `Mapped ${rows.length} projects (Project ID ${Math.min(...ids)}..${maxId}); counter will be set to ${maxId}.`,
);
if (unknownColumns.length)
    console.log(
        "Unmapped spreadsheet columns (ignored):",
        unknownColumns.join(", "),
    );
const count = (k) =>
    Object.entries(
        rows.reduce(
            (a, r) => (
                (a[r[k] ?? "(blank)"] = (a[r[k] ?? "(blank)"] || 0) + 1),
                a
            ),
            {},
        ),
    )
        .map(([k2, v]) => `${k2}=${v}`)
        .join(", ");
for (const k of [
    "status",
    "priority",
    "projectCategory",
    "businessSegment",
    "riskToCompletionDate",
])
    console.log(`  ${k}: ${count(k)}`);
console.log(
    `  blank sponsorEmail: ${rows.filter((r) => !r.sponsorEmail).length}, blank requestDate: ${rows.filter((r) => !r.requestDate).length} (not in the spreadsheet; left blank)`,
);
if (cleaned.length) {
    console.log(`\n${cleaned.length} cell(s) cleaned:`);
    cleaned.forEach((c) => console.log("  - " + c));
}
if (problems.length) {
    console.log(`\n${problems.length} VALIDATION PROBLEM(S):`);
    problems.forEach((p) => console.log("  - " + p));
} else console.log("\nNo validation problems.");

if (!apply) {
    console.log(
        "\nDry run only - nothing written. Re-run with --apply --table <name> to write.",
    );
    process.exit(problems.length ? 1 : 0);
}
if (problems.length) {
    console.error(
        "\nRefusing to --apply with validation problems. Fix the data or the mapping first.",
    );
    process.exit(1);
}

const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, UpdateCommand, GetCommand } =
    await import("@aws-sdk/lib-dynamodb");
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
    marshallOptions: { removeUndefinedValues: true },
});

if (replace) {
    // Back up the table to a JSON file before overwriting anything.
    const { ScanCommand } = await import("@aws-sdk/lib-dynamodb");
    const existing = [];
    let key;
    do {
        const page = await doc.send(
            new ScanCommand({ TableName: table, ExclusiveStartKey: key }),
        );
        existing.push(...(page.Items ?? []));
        key = page.LastEvaluatedKey;
    } while (key);
    const backup = `${table}.backup-${Date.now()}.json`;
    fs.writeFileSync(
        flag("--backup-dir") ? `${flag("--backup-dir")}/${backup}` : backup,
        JSON.stringify(existing, null, 1),
    );
    console.log(`Backed up ${existing.length} existing items to ${backup}`);
}

let written = 0,
    skipped = 0;
for (const row of rows) {
    try {
        await doc.send(
            new PutCommand({
                TableName: table,
                Item: row,
                // --replace overwrites existing Project IDs; the default never does.
                ...(replace
                    ? {}
                    : {
                          ConditionExpression:
                              "attribute_not_exists(projectId)",
                      }),
            }),
        );
        written++;
    } catch (e) {
        if (e.name === "ConditionalCheckFailedException") {
            skipped++;
            console.log(
                `  skipped Project ${row.projectId} (${row.legacyId}): already exists`,
            );
        } else throw e;
    }
}
// Move the ID counter up to the highest seeded ID (never down), so new requests continue at maxId + 1.
const cur =
    (
        await doc.send(
            new GetCommand({ TableName: table, Key: { projectId: 0 } }),
        )
    ).Item?.lastId ?? 0;
if (cur < maxId)
    await doc.send(
        new UpdateCommand({
            TableName: table,
            Key: { projectId: 0 },
            UpdateExpression: "SET lastId = :v",
            ExpressionAttributeValues: { ":v": maxId },
        }),
    );
console.log(
    `\nWrote ${written} projects, skipped ${skipped}. Counter ${cur} -> ${Math.max(cur, maxId)}.`,
);
