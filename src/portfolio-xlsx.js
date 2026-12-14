// Reads the "STS IT Project Portfolio" workbook ('Project Summary' sheet, header on row 3) into the
// header-keyed records that scripts/xlsx-to-json.py produces, so one mapping serves both.
import { readSheet } from "read-excel-file/node";

const SHEET = "Project Summary";
const HEADER_ROW_INDEX = 2; // row 3
const workbookError = (message) =>
    Object.assign(new Error(message), { name: "WorkbookError" });

/** @param {Buffer} buffer the .xlsx file bytes */
export async function readPortfolioWorkbook(buffer) {
    return (await readPortfolioSheet(buffer)).records;
}

/**
 * Like readPortfolioWorkbook, but also returns the header texts so callers can check which expected
 * columns are present (records omit blank cells, so absent columns can't be told from empty ones).
 * @param {Buffer} buffer the .xlsx file bytes
 * @returns {Promise<{ records: object[], headers: string[] }>}
 */
export async function readPortfolioSheet(buffer) {
    let sheet;
    try {
        sheet = await readSheet(buffer, SHEET);
    } catch (e) {
        if (e.name === "SheetNotFoundError")
            throw workbookError(`The workbook has no "${SHEET}" sheet`);
        throw workbookError("The file is not a readable .xlsx workbook");
    }
    const headers = sheet[HEADER_ROW_INDEX] || [];
    const records = [];
    for (const cells of sheet.slice(HEADER_ROW_INDEX + 1)) {
        const record = {};
        headers.forEach((header, i) => {
            let value = cells[i];
            if (header === null || header === undefined || value == null)
                return;
            if (value instanceof Date) value = value.toISOString().slice(0, 10);
            else if (typeof value === "string") {
                value = value.trim();
                if (value === "") return;
            }
            record[header] = value;
        });
        // Fully blank rows are skipped; a row with data but no Project ID is kept so validation can
        // report it instead of the project silently going missing.
        if (Object.keys(record).length) records.push(record);
    }
    return {
        records,
        headers: headers.filter((h) => typeof h === "string"),
    };
}
