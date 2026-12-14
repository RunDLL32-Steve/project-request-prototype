"""One-off: build the small workbooks used by test/portfolio-import.test.js.
   python -I scripts/make-portfolio-fixture.py test/fixtures"""
import datetime
import sys

import openpyxl

out = sys.argv[1]
HEADERS = [
    "Project ID", "Project Name", "Priority", "Status", "Project Category",
    "Start Date", "Est Hours Remaining (Internal)",
    "Total Cost Incurred to Date ($)", "Key Risks / Issues",
    # The importer requires every expected column; these are left blank in the sample rows.
    "W/N", "Business Segment", "Executive Sponsor", "Internal Support",
    "External Support", "Business Reason / Problem Statement", "Expected Benefit",
    "Est. Annual $ Benefit or Savings", "Approved Total Budget ($)",
    "Cost incurred to date (Software/Hardware)", "Cost incurred to date (External)",
    "Hours incurred to date (Internal)", "Cost incurred to date (Internal)",
    "Est. CTC Software ($)", "Est. CoC Consulting($)", "Est. CoC Internal ($)",
    "Total Est. Cost to Complete ($)", "Est Hours Remaining (External)",
    "Total Est. Cost at Completion ($)", "Budget Variance ($)",
    "Est. Completion Date", "Original Target Completion",
    "Risk to Est. Completion Date", "Overall Status",
]

def book(sheet_name, rows):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_name
    ws["A1"] = "STS IT Project Portfolio"
    ws.append([])
    ws.append(HEADERS)
    for r in rows:
        ws.append(r)
    return wb

rows = [
    ["IT-0001", "Alpha", "High", "In Work", "Infrastructure", datetime.datetime(2026, 3, 5), 10, 1000, None],
    ["IT-0002", "Beta", "Low", "Future", "Integration", None, "Needs Scoped", 5, None],
    ["IT-0003", "Gamma", "Medium", "Maintain", "Data & Analytics", None, 3, "-", None],
]
no_id = rows + [[None, "No id row", "Low", None, None, None, None, None, None]]
book("Project Summary", rows).save(f"{out}/portfolio-sample.xlsx")
book("Project Summary", no_id).save(f"{out}/portfolio-no-id.xlsx")
book("Project Summary", []).save(f"{out}/portfolio-empty.xlsx")
book("Other Sheet", rows).save(f"{out}/portfolio-no-sheet.xlsx")
bad = [["IT-0001", "Bad", "High", "In Work", "Not A Category", None, None, None, None]]
book("Project Summary", bad).save(f"{out}/portfolio-invalid.xlsx")
