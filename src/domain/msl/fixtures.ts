// The MSI Review photo of the brief (a handheld screen, MM Repertoire customer) as the reader should
// return it: page 1 (header, category table, the first 4 of the 6 remaining items) and page 2 (the
// rest of the scrolled list). Customer name synthetic; codes, counts and dates as printed.
// Shared by tests, the fake provider and the demo MSL set so the three cannot drift.

export const MSI_CUSTOMER_CODE = "178441078235";
export const MSI_CUSTOMER_NAME = "Sample Fuel Station Al Azizia 1";

export const MSI_PAGE_1 = {
  screen: "msi_review",
  problem: null,
  customerCode: MSI_CUSTOMER_CODE,
  customerName: MSI_CUSTOMER_NAME,
  categories: [
    { label: "CSD", target: "78", actual: "74", tdp: "94.87%" },
    { label: "Water", target: "7", actual: "7", tdp: "100%" },
    { label: "LRB - Others", target: "32", actual: "30", tdp: "93.75%" },
    { label: "TOTAL", target: "117", actual: "111", tdp: "94.87%" },
  ],
  items: [
    { code: "109010", description: "CN SHAN REG 150X30 TRY", lastInvoiceDate: "2026-07-21", qty: "3" },
    { code: "109012", description: "CAN MIR CIT 150X30 TRY", lastInvoiceDate: "2026-07-28", qty: "5" },
    { code: "402089", description: "PET PEP ZPP 2250X6 TRA", lastInvoiceDate: "2026-07-14", qty: "3" },
    { code: "830006", description: "CN BRIT Tonic 300X6 TR", lastInvoiceDate: "2026-07-14", qty: "1" },
  ],
  remainingCount: "6",
};

/** The rest of the list after scrolling: no header or table in view, the last two items. */
export const MSI_PAGE_2 = {
  screen: "msi_review",
  problem: null,
  customerCode: null,
  customerName: null,
  categories: [],
  items: [
    { code: "830006", description: "CN BRIT Tonic 300X6 TR", lastInvoiceDate: "2026-07-14", qty: "1" },
    { code: "301030", description: "PET PEP DIET 400X24 TRY", lastInvoiceDate: null, qty: null },
    { code: "305300", description: "NRB STING BERRY 300X6", lastInvoiceDate: "2026-06-30", qty: "2" },
  ],
  remainingCount: "6",
};

export const MSI_NOT_A_REVIEW = { screen: "other", problem: "not_msi", customerCode: null, customerName: null, categories: [], items: [], remainingCount: null };

/** Category of each of the six remaining items, as the company's MSL list has them. */
export const MSI_ITEM_CATEGORIES: Record<string, "csd" | "water" | "lrb"> = {
  "109010": "csd",
  "109012": "csd",
  "402089": "csd",
  "301030": "csd",
  "830006": "lrb",
  "305300": "lrb",
};
