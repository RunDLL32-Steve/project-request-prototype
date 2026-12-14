// Maps the portfolio workbook's records (header-keyed, as produced by src/portfolio-xlsx.js or
// scripts/xlsx-to-json.py) to request rows, with a validation report. Shared by the admin-page upload
// and scripts/seed-projects.mjs.
import { FIELD_BY_KEY, coerce } from "./schema.js";
import { blankRow } from "./store.js";

// spreadsheet header -> app field. Project ID is handled separately (IT-001 -> 1, kept as legacyId).
const COLUMNS = {
    Priority: "priority",
    "W/N": "workNew",
    Status: "status",
    "Project Name": "projectName",
    "Business Segment": "businessSegment",
    "Executive Sponsor": "executiveSponsor",
    "Internal Support": "internalSupport",
    "External Support": "externalSupport",
    "Project Category": "projectCategory",
    "Business Reason / Problem Statement": "businessReason",
    "Expected Benefit": "expectedBenefit",
    "Est. Annual $ Benefit or Savings": "estimatedAnnualBenefit",
    "Approved Total Budget ($)": "approvedTotalBudget",
    "Cost incurred to date (Software/Hardware)": "costToDateSoftwareHardware",
    "Cost incurred to date (External)": "costToDateExternal",
    "Hours incurred to date (Internal)": "hoursToDateInternal",
    "Cost incurred to date (Internal)": "costToDateInternal",
    "Total Cost Incurred to Date ($)": "totalCostToDate",
    "Est. CTC Software ($)": "estCtcSoftware",
    "Est. CoC Consulting($)": "estCocConsulting",
    "Est. CoC Internal ($)": "estCocInternal",
    "Total Est. Cost to Complete ($)": "totalEstCostToComplete",
    "Est Hours Remaining (External)": "estHoursRemainingExternal",
    "Est Hours Remaining (Internal)": "estHoursRemainingInternal",
    "Total Est. Cost at Completion ($)": "totalEstCostAtCompletion",
    "Budget Variance ($)": "budgetVariance",
    "Start Date": "startDate",
    "Est. Completion Date": "estCompletionDate",
    "Original Target Completion": "originalTargetCompletion",
    "Risk to Est. Completion Date": "riskToCompletionDate",
    "Overall Status": "overallStatus",
    "Key Risks / Issues": "keyRisksIssues",
};
// Spreadsheet wording that differs from the app's drop-down lists.
const VALUE_MAP = { projectCategory: { "Data & Analytics": "Data Analytics" } };

/**
 * @param {object[]} records one object per spreadsheet row, keyed by the header text
 * @param {string[]} [headers] the sheet's header texts, when known. Import replaces whole rows, so a
 *   missing expected column would wipe that field: each one is reported as a problem.
 * @returns {{ rows: object[], problems: string[], cleaned: string[], unknownColumns: string[], missingColumns: string[] }}
 */
export function mapPortfolioRecords(records, headers) {
    const rows = [];
    const problems = [];
    const cleaned = [];
    const unknownColumns = new Set();
    const missingColumns = headers
        ? ["Project ID", ...Object.keys(COLUMNS)].filter(
              (col) => !headers.includes(col),
          )
        : [];
    for (const col of headers ?? [])
        if (col !== "Project ID" && !COLUMNS[col]) unknownColumns.add(col);
    for (const col of missingColumns)
        problems.push(
            `Missing column "${col}". Check the header text matches exactly (a renamed column would blank that field on every project).`,
        );

    for (const rec of records) {
        const m = /^IT-0*(\d+)$/.exec(String(rec["Project ID"]).trim());
        if (!m) {
            problems.push(`${rec["Project ID"]}: Project ID is not IT-nnn`);
            continue;
        }
        const id = Number(m[1]);
        const row = {
            ...blankRow(),
            projectId: id,
            legacyId: String(rec["Project ID"]).trim(),
            submittedAt: null,
        };
        row.status = null; // from the sheet; falls back to New below
        const notes = [];
        for (const [col, val] of Object.entries(rec)) {
            if (col === "Project ID") continue;
            const key = COLUMNS[col];
            if (!key) {
                unknownColumns.add(col);
                continue;
            }
            const field = FIELD_BY_KEY[key];
            const v = VALUE_MAP[key]?.[val] ?? val;
            const r = coerce(field, v);
            if (r.error) {
                if (["number", "money", "date"].includes(field.type)) {
                    // A lone "-" just means "nothing here": leave blank, no note.
                    if (String(val).trim() === "-") continue;
                    // Free text where the app needs a number/date (e.g. "NA", "Needs Scoped", "11/30/202"): don't guess.
                    // Leave the field blank and keep the original text in Key Risks / Issues so nothing is lost.
                    cleaned.push(
                        `${row.legacyId} (${rec["Project Name"] ?? "?"}): ${col} was ${JSON.stringify(val)} -> left blank, original text kept in Key Risks / Issues`,
                    );
                    notes.push(
                        `Import note: "${col}" in the source spreadsheet was "${val}".`,
                    );
                    continue;
                }
                problems.push(
                    `${row.legacyId} (${rec["Project Name"] ?? "?"}): ${col}: ${JSON.stringify(val)} -> ${r.error}`,
                );
                continue;
            }
            row[key] = r.value;
        }
        row.status ??= "New";
        if (notes.length)
            row.keyRisksIssues = [row.keyRisksIssues, ...notes]
                .filter(Boolean)
                .join("\n");
        rows.push(row);
    }
    if (new Set(rows.map((r) => r.projectId)).size !== rows.length)
        problems.push("duplicate Project IDs after mapping");
    if (!rows.length) problems.push("No projects found in the workbook");

    return {
        rows,
        problems,
        cleaned,
        unknownColumns: [...unknownColumns],
        missingColumns,
    };
}
