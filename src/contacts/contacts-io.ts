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
