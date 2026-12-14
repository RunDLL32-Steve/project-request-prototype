import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { mapPortfolioRecords } from "../src/portfolio-import.js";
import { readPortfolioWorkbook } from "../src/portfolio-xlsx.js";

const fixture = (name) =>
    fs.readFile(new URL(`./fixtures/${name}`, import.meta.url));

test("readPortfolioWorkbook returns one record per project", async () => {
    const records = await readPortfolioWorkbook(
        await fixture("portfolio-sample.xlsx"),
    );
    assert.equal(records.length, 3);
    assert.equal(records[0]["Project ID"], "IT-0001");
    assert.equal(records[0]["Project Name"], "Alpha");
});

test("readPortfolioWorkbook turns date cells into YYYY-MM-DD without a timezone shift", async () => {
    const [first] = await readPortfolioWorkbook(
        await fixture("portfolio-sample.xlsx"),
    );
    assert.equal(first["Start Date"], "2026-03-05");
});

test("readPortfolioWorkbook rejects a file that is not a workbook", async () => {
    await assert.rejects(
        readPortfolioWorkbook(Buffer.from("not a workbook")),
        (e) => e.name === "WorkbookError",
    );
});

test("readPortfolioWorkbook rejects a workbook without a Project Summary sheet", async () => {
    await assert.rejects(
        readPortfolioWorkbook(await fixture("portfolio-no-sheet.xlsx")),
        (e) =>
            e.name === "WorkbookError" &&
            e.message === 'The workbook has no "Project Summary" sheet',
    );
});

async function mapped(name = "portfolio-sample.xlsx") {
    return mapPortfolioRecords(
        await readPortfolioWorkbook(await fixture(name)),
    );
}

test("mapPortfolioRecords maps Project IDs and keeps the original IT-nnn id", async () => {
    const { rows, problems } = await mapped();
    assert.deepEqual(problems, []);
    assert.deepEqual(
        rows.map((r) => r.projectId),
        [1, 2, 3],
    );
    assert.equal(rows[0].legacyId, "IT-0001");
    assert.equal(rows[0].submittedAt, null);
});

test("mapPortfolioRecords blanks free text in a number field and keeps it as an import note", async () => {
    const { rows, cleaned } = await mapped();
    assert.equal(rows[1].estHoursRemainingInternal, null);
    assert.ok(
        rows[1].keyRisksIssues.includes(
            'Import note: "Est Hours Remaining (Internal)" in the source spreadsheet was "Needs Scoped".',
        ),
    );
    assert.equal(cleaned.length, 1);
});

test("mapPortfolioRecords treats a bare dash as empty with no note", async () => {
    const { rows, cleaned } = await mapped();
    assert.equal(rows[2].totalCostToDate, null);
    assert.equal(rows[2].keyRisksIssues ?? null, null);
    assert.ok(!cleaned.some((c) => c.includes("IT-0003")));
});

test("mapPortfolioRecords maps the spreadsheet's Data & Analytics wording and defaults status to New", async () => {
    const { rows } = await mapped();
    assert.equal(rows[2].projectCategory, "Data Analytics");
    const { rows: noStatus } = mapPortfolioRecords([
        { "Project ID": "IT-0009", "Project Name": "X" },
    ]);
    assert.equal(noStatus[0].status, "New");
});

test("mapPortfolioRecords reports no projects for an empty list", () => {
    assert.ok(
        mapPortfolioRecords([]).problems.includes(
            "No projects found in the workbook",
        ),
    );
});

test("an empty workbook maps to the no-projects problem", async () => {
    const { problems } = await mapped("portfolio-empty.xlsx");
    assert.ok(problems.includes("No projects found in the workbook"));
});

test("mapPortfolioRecords flags duplicate and malformed Project IDs", () => {
    const duplicate = mapPortfolioRecords([
        { "Project ID": "IT-0001" },
        { "Project ID": "IT-0001" },
    ]);
    assert.ok(
        duplicate.problems.includes("duplicate Project IDs after mapping"),
    );
    const malformed = mapPortfolioRecords([{ "Project ID": "X1" }]);
    assert.ok(
        malformed.problems.some((p) => p.includes("Project ID is not IT-nnn")),
    );
});

test("mapPortfolioRecords flags a value outside a drop-down list", async () => {
    const { problems } = await mapped("portfolio-invalid.xlsx");
    assert.equal(problems.length, 1);
    assert.match(problems[0], /IT-0001/);
});

test("a renamed or missing column is a blocking problem, and unused columns are listed", () => {
    const headers = [
        "Project ID",
        "Project Name",
        "Key Risks/Issues", // renamed from "Key Risks / Issues"
        "Extra Notes",
    ];
    const out = mapPortfolioRecords(
        [{ "Project ID": "IT-001", "Project Name": "A" }],
        headers,
    );
    assert.ok(out.missingColumns.includes("Key Risks / Issues"));
    assert.ok(out.problems.some((p) => p.includes('"Key Risks / Issues"')));
    assert.deepEqual(out.unknownColumns, ["Key Risks/Issues", "Extra Notes"]);
});

test("a row with data but no Project ID is reported, not silently dropped", async () => {
    const out = await mapped("portfolio-no-id.xlsx");
    assert.equal(out.rows.length, 3);
    assert.ok(out.problems.some((p) => p.includes("Project ID is not IT-nnn")));
});
