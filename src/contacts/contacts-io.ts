import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { Readable } from 'node:stream';

/** One row ready to save, after column matching and cleaning. */
export interface ImportRow {
  /** 1-based spreadsheet row number, for error messages. */
  row: number;
  name: string;
  email: string;
  company: string;
  role: string;
  groups: string[];
}

export interface InvalidRow {
  row: number;
  reason: string;
}

export const MAX_IMPORT_ROWS = 5000;
export const EXPORT_HEADERS = ['Name', 'Email', 'Company', 'Role', 'Groups'];

/** Roles offered in the template's dropdown when the app sends none. */
export const DEFAULT_TEMPLATE_ROLES = [
  'Employee',
  'Client',
  'Contractor',
  'Consultant',
  'Others',
];

/**
 * Example rows in the import template. Their example.com addresses are
 * skipped on import, so leaving them in the file never creates contacts.
 */
const TEMPLATE_EXAMPLES = [
  {
    name: 'Jane Doe',
    email: 'jane.doe@example.com',
    company: 'Example Ltd',
    role: 'Client',
    groups: 'Newsletter; VIP',
  },
  {
    name: 'John Smith',
    email: 'john.smith@example.com',
    company: 'Example Ltd',
    role: 'Contractor',
    groups: '',
  },
];
const TEMPLATE_EXAMPLE_EMAILS = new Set(TEMPLATE_EXAMPLES.map((e) => e.email));

/** Header spellings we accept, matched case- and punctuation-insensitively. */
const HEADER_ALIASES: Record<keyof Omit<ImportRow, 'row'>, string[]> = {
  name: ['name', 'fullname', 'contactname', 'employeename', 'recipientname'],
  email: ['email', 'emailaddress', 'mail', 'workemail'],
  company: ['company', 'organisation', 'organization', 'org', 'companyname'],
  role: ['role', 'jobtitle', 'title', 'designation', 'position'],
  groups: ['groups', 'group', 'tags', 'lists'],
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalise = (h: string) => h.toLowerCase().replace(/[^a-z]/g, '');

/** Reads a .csv or .xlsx upload into clean rows plus a list of rejected rows. */
export async function parseContactsFile(
  buffer: Buffer,
  filename: string,
): Promise<{ rows: ImportRow[]; invalid: InvalidRow[] }> {
  const ext = filename.toLowerCase().split('.').pop();
  const workbook = new ExcelJS.Workbook();
  try {
    if (ext === 'xlsx') {
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    } else if (ext === 'csv') {
      // Strip a UTF-8 BOM (Excel adds one when saving CSV).
      const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
      await workbook.csv.read(Readable.from([text]));
    } else {
      throw new BadRequestException('Upload a .csv or .xlsx file');
    }
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException(
      "Couldn't read that file. Check it's a valid .csv or .xlsx.",
    );
  }

  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 2) {
    throw new BadRequestException(
      'The file has no contacts (expected a header row and at least one contact).',
    );
  }

  // Map columns by header name.
  const header = sheet.getRow(1);
  const columns: Partial<Record<keyof typeof HEADER_ALIASES, number>> = {};
  header.eachCell((cell, col) => {
    const key = normalise(cellText(cell.value));
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (aliases.includes(key) && !(field in columns)) {
        columns[field as keyof typeof HEADER_ALIASES] = col;
      }
    }
  });
  if (!columns.email) {
    throw new BadRequestException(
      'No email column found. Name the header "Email" (other columns: Name, Company, Role, Groups).',
    );
  }

  const rows: ImportRow[] = [];
  const invalid: InvalidRow[] = [];
  const seen = new Set<string>();
  const dataRows = sheet.rowCount - 1;
  if (dataRows > MAX_IMPORT_ROWS) {
    throw new BadRequestException(
      `Too many rows (${dataRows}). Import at most ${MAX_IMPORT_ROWS} at a time.`,
    );
  }

  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const get = (field: keyof typeof HEADER_ALIASES) =>
      columns[field] ? cellText(row.getCell(columns[field]).value).trim() : '';

    const email = get('email');
    const name = get('name');
    if (!email && !name) continue; // blank line
    if (!EMAIL_RE.test(email)) {
      invalid.push({
        row: r,
        reason: email ? `Invalid email "${email}"` : 'Missing email',
      });
      continue;
    }
    const key = email.toLowerCase();
    if (TEMPLATE_EXAMPLE_EMAILS.has(key)) {
      invalid.push({
        row: r,
        reason: `Example row from the template (${email}), skipped`,
      });
      continue;
    }
    if (seen.has(key)) {
      invalid.push({
        row: r,
        reason: `Duplicate of an earlier row (${email})`,
      });
      continue;
    }
    seen.add(key);
    rows.push({
      row: r,
      email,
      name: (name || nameFromEmail(email)).slice(0, 200),
      company: get('company').slice(0, 200),
      role: get('role').slice(0, 100),
      groups: get('groups')
        .split(/[;,|]/)
        .map((g) => g.trim())
        .filter(Boolean)
        .slice(0, 100),
    });
  }
  return { rows, invalid };
}

export async function buildContactsFile(
  contacts: Array<{
    name: string;
    email: string;
    company: string;
    role: string;
    groups: string[];
  }>,
  format: 'csv' | 'xlsx',
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Contacts');
  sheet.columns = EXPORT_HEADERS.map((header, i) => ({
    header,
    key: header.toLowerCase(),
    width: [28, 34, 24, 18, 30][i],
  }));
  for (const c of contacts) {
    sheet.addRow({
      name: c.name,
      email: c.email,
      company: c.company,
      role: c.role,
      groups: c.groups.join('; '),
    });
  }
  if (format === 'xlsx') {
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
  // BOM so Excel opens UTF-8 names (accents, non-Latin scripts) correctly.
  const csv = Buffer.from(await workbook.csv.writeBuffer());
  return Buffer.concat([Buffer.from('\uFEFF', 'utf8'), csv]);
}

/**
 * A ready-to-fill import file: the headers the importer expects, two example
 * rows, and (Excel) a Role dropdown plus a "How to fill" sheet.
 */
export async function buildImportTemplate(
  format: 'csv' | 'xlsx',
  roles: string[] = DEFAULT_TEMPLATE_ROLES,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Contacts');
  sheet.columns = EXPORT_HEADERS.map((header, i) => ({
    header,
    key: header.toLowerCase(),
    width: [28, 34, 24, 18, 30][i],
  }));
  for (const example of TEMPLATE_EXAMPLES) sheet.addRow(example);

  if (format === 'csv') {
    const csv = Buffer.from(await workbook.csv.writeBuffer());
    return Buffer.concat([Buffer.from('\uFEFF', 'utf8'), csv]);
  }

  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  for (const r of [2, 3])
    sheet.getRow(r).font = { italic: true, color: { argb: 'FF6B7280' } };

  // Role dropdown from a hidden list, so any number of roles fits. Other
  // values are still allowed: the dropdown only suggests.
  const lists = workbook.addWorksheet('Lists', { state: 'hidden' });
  const roleList = roles.length ? roles : DEFAULT_TEMPLATE_ROLES;
  roleList.forEach((role, i) => (lists.getCell(i + 1, 1).value = role));
  for (let r = 2; r <= MAX_IMPORT_ROWS + 1; r++) {
    sheet.getCell(r, 4).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [`Lists!$A$1:$A$${roleList.length}`],
      showErrorMessage: false,
    };
  }

  const help = workbook.addWorksheet('How to fill');
  help.getColumn(1).width = 16;
  help.getColumn(2).width = 80;
  const rows: Array<[string, string]> = [
    ['Column', 'What to put in it'],
    ['Name', 'Full name. Optional: left empty, it is taken from the email.'],
    ['Email', 'Required. One contact per row; duplicates are skipped.'],
    ['Company', 'Organisation, used to send by organisation in Bulk Send.'],
    ['Role', 'Pick from the dropdown, or type your own role.'],
    [
      'Groups',
      'Optional. Several groups separated by ";", e.g. Newsletter; VIP',
    ],
    ['', ''],
    [
      'Tip',
      'The grey example rows (example.com) are skipped on import. Overwrite or delete them.',
    ],
    [
      'Limit',
      `Up to ${MAX_IMPORT_ROWS} contacts per file. Contacts you already have are not changed.`,
    ],
  ];
  rows.forEach((r) => help.addRow(r));
  help.getRow(1).font = { bold: true };

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

/** Plain text from any ExcelJS cell value (rich text, hyperlinks, formulas, dates). */
function cellText(value: ExcelJS.CellValue): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map((t) => t.text).join('');
    if ('hyperlink' in value) {
      // Excel turns emails into mailto: links; prefer the visible text.
      const text = cellText(value.text);
      return text || String(value.hyperlink).replace(/^mailto:/i, '');
    }
    if ('result' in value) return cellText(value.result);
    if ('text' in value) return String(value.text);
  }
  return '';
}

function nameFromEmail(email: string): string {
  return (
    email
      .split('@')[0]
      .split(/[._-]/)
      .filter(Boolean)
      .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
      .join(' ') || email
  );
}
