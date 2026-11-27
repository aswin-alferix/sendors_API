import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import {
  buildContactsFile,
  buildImportTemplate,
  parseContactsFile,
} from './contacts-io';

async function xlsx(rows: unknown[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('contacts import/export files', () => {
  const sample = [
    {
      name: 'Jane Doe',
      email: 'Jane@Acme.com',
      company: 'Acme, Inc.',
      role: 'Contractor',
      groups: ['VIP', 'Q4'],
    },
    {
      name: 'Ravi Kumar',
      email: 'ravi@alferix.com',
      company: 'Alferix',
      role: 'Employee',
      groups: [],
    },
  ];

  it.each(['xlsx', 'csv'] as const)(
    'round-trips an export through import (%s)',
    async (format) => {
      const file = await buildContactsFile(sample, format);
      const { rows, invalid } = await parseContactsFile(file, `c.${format}`);
      expect(invalid).toEqual([]);
      expect(rows.map(({ row: _row, ...r }) => r)).toEqual(sample);
    },
  );

  it('matches headers by meaning, in any order, and fills missing names', async () => {
    const file = await xlsx([
      ['E-mail Address', 'Organisation', 'Job Title', 'Tags'],
      ['john.smith@x.io', 'X Ltd', 'Consultant', 'a; b'],
    ]);
    const { rows } = await parseContactsFile(file, 'people.XLSX');
    expect(rows).toEqual([
      {
        row: 2,
        name: 'John Smith',
        email: 'john.smith@x.io',
        company: 'X Ltd',
        role: 'Consultant',
        groups: ['a', 'b'],
      },
    ]);
  });

  it('reads emails Excel turned into mailto links', async () => {
    const file = await xlsx([
      ['Name', 'Email'],
      ['A', { text: 'a@x.com', hyperlink: 'mailto:a@x.com' }],
    ]);
    const { rows } = await parseContactsFile(file, 'c.xlsx');
    expect(rows[0].email).toBe('a@x.com');
  });

  it('reports bad and duplicate rows with their row numbers, skips blank lines', async () => {
    const csv = Buffer.from(
      '\uFEFFName,Email\nA,a@x.com\n,\nB,not-an-email\nC,A@X.com\nD,\n',
    );
    const { rows, invalid } = await parseContactsFile(csv, 'c.csv');
    expect(rows.map((r) => r.email)).toEqual(['a@x.com']);
    expect(invalid).toEqual([
      { row: 4, reason: 'Invalid email "not-an-email"' },
      { row: 5, reason: 'Duplicate of an earlier row (A@X.com)' },
      { row: 6, reason: 'Missing email' },
    ]);
  });

  it('handles quoted commas and accents in CSV', async () => {
    const csv = Buffer.from(
      'Name,Email,Company\n"Zoë, Jr.",zoe@x.com,"Ünïcode, GmbH"\n',
    );
    const { rows } = await parseContactsFile(csv, 'c.csv');
    expect(rows[0]).toMatchObject({
      name: 'Zoë, Jr.',
      company: 'Ünïcode, GmbH',
    });
  });

  it('rejects files without an email column, empty files, and other types', async () => {
    await expect(
      parseContactsFile(await xlsx([['Name'], ['A']]), 'c.xlsx'),
    ).rejects.toThrow(/No email column/);
    await expect(
      parseContactsFile(await xlsx([['Email']]), 'c.xlsx'),
    ).rejects.toThrow(/no contacts/);
    await expect(
      parseContactsFile(Buffer.from('x'), 'c.pdf'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      parseContactsFile(Buffer.from('not a zip'), 'c.xlsx'),
    ).rejects.toThrow(/Couldn't read/);
  });
});

describe('buildImportTemplate', () => {
  it('xlsx: headers, a role dropdown, and examples that import as skipped', async () => {
    const file = await buildImportTemplate('xlsx', ['Client', 'Vendor']);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const sheet = wb.getWorksheet('Contacts')!;
    expect(sheet.getRow(1).values).toEqual([
      undefined,
      'Name',
      'Email',
      'Company',
      'Role',
      'Groups',
    ]);
    expect(sheet.getCell('D2').dataValidation).toMatchObject({
      type: 'list',
      formulae: ['Lists!$A$1:$A$2'],
    });
    expect(wb.getWorksheet('Lists')!.getCell('A2').value).toBe('Vendor');
    expect(wb.getWorksheet('How to fill')).toBeDefined();

    // Imported as-is, nothing is created: the example rows are skipped.
    const { rows, invalid } = await parseContactsFile(file, 't.xlsx');
    expect(rows).toEqual([]);
    expect(invalid).toHaveLength(2);
    expect(invalid[0].reason).toMatch(/Example row/);
  });

  it('csv: same headers, parses back', async () => {
    const file = await buildImportTemplate('csv');
    expect(file.toString('utf8').split('\n')[0]).toBe(
      '﻿Name,Email,Company,Role,Groups',
    );
    const { rows, invalid } = await parseContactsFile(file, 't.csv');
    expect(rows).toEqual([]);
    expect(invalid).toHaveLength(2);
  });
});
