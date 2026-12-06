export type CsvImportEntity = 'users' | 'courses' | 'enrollments' | 'assignments' | 'timetable';

export interface CsvRowError {
  row: number;
  field: string;
  message: string;
}

export interface CsvValidationReport {
  entity: CsvImportEntity;
  totalRows: number;
  validRows: Record<string, string>[];
  errors: CsvRowError[];
}

/**
 * Parses CSV text handling quoted fields, commas inside quotes, and CRLF/LF line endings.
 */
export function parseCsv(csvText: string): { headers: string[]; rows: Record<string, string>[] } {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  if (lines.length === 0) return { headers: [], rows: [] };

  const parseLine = (line: string): string[] => {
    const out: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  };

  const headers = parseLine(lines[0]).map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseLine(lines[i]);
    const record: Record<string, string> = {};
    headers.forEach((h, idx) => {
      record[h] = values[idx] ?? '';
    });
    rows.push(record);
  }

  return { headers, rows };
}

/**
 * Validates CSV rows for a given CampusConnect import entity and returns row-level validation errors.
 */
export function validateCsvImport(entity: CsvImportEntity, csvText: string): CsvValidationReport {
  const { rows } = parseCsv(csvText);
  const errors: CsvRowError[] = [];
  const validRows: Record<string, string>[] = [];
  const seenKeys = new Set<string>();

  rows.forEach((row, index) => {
    const rowNum = index + 2; // 1-indexed including header row
    const rowErrors: CsvRowError[] = [];

    if (entity === 'users') {
      if (!row.name || row.name.length < 2) {
        rowErrors.push({ row: rowNum, field: 'name', message: 'Name is required (min 2 chars)' });
      }
      if (!row.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) {
        rowErrors.push({ row: rowNum, field: 'email', message: 'Valid email is required' });
      } else {
        const lower = row.email.toLowerCase();
        if (seenKeys.has(lower)) {
          rowErrors.push({ row: rowNum, field: 'email', message: `Duplicate email in CSV: ${row.email}` });
        }
        seenKeys.add(lower);
      }
      if (!['ADMIN', 'FACULTY', 'STUDENT'].includes((row.role || '').toUpperCase())) {
        rowErrors.push({ row: rowNum, field: 'role', message: 'Role must be ADMIN, FACULTY, or STUDENT' });
      }
      if ((row.role || '').toUpperCase() === 'STUDENT' && !row.rollNo) {
        rowErrors.push({ row: rowNum, field: 'rollNo', message: 'Student rows require rollNo' });
      }
      if ((row.role || '').toUpperCase() === 'FACULTY' && !row.employeeId) {
        rowErrors.push({ row: rowNum, field: 'employeeId', message: 'Faculty rows require employeeId' });
      }
    } else if (entity === 'courses') {
      if (!row.code || row.code.length < 2) {
        rowErrors.push({ row: rowNum, field: 'code', message: 'Course code is required' });
      }
      if (!row.name || row.name.length < 3) {
        rowErrors.push({ row: rowNum, field: 'name', message: 'Course name is required' });
      }
      const credits = Number(row.credits);
      if (!Number.isInteger(credits) || credits < 1 || credits > 10) {
        rowErrors.push({ row: rowNum, field: 'credits', message: 'Credits must be an integer between 1 and 10' });
      }
    } else if (entity === 'enrollments') {
      if (!row.rollNo) rowErrors.push({ row: rowNum, field: 'rollNo', message: 'rollNo is required' });
      if (!row.courseCode) rowErrors.push({ row: rowNum, field: 'courseCode', message: 'courseCode is required' });
      if (!row.sectionName) rowErrors.push({ row: rowNum, field: 'sectionName', message: 'sectionName is required' });
    } else if (entity === 'assignments') {
      if (!row.employeeId) rowErrors.push({ row: rowNum, field: 'employeeId', message: 'employeeId is required' });
      if (!row.courseCode) rowErrors.push({ row: rowNum, field: 'courseCode', message: 'courseCode is required' });
      if (!row.sectionName) rowErrors.push({ row: rowNum, field: 'sectionName', message: 'sectionName is required' });
    } else if (entity === 'timetable') {
      if (!row.courseCode) rowErrors.push({ row: rowNum, field: 'courseCode', message: 'courseCode is required' });
      if (!row.sectionName) rowErrors.push({ row: rowNum, field: 'sectionName', message: 'sectionName is required' });
      if (!row.roomName) rowErrors.push({ row: rowNum, field: 'roomName', message: 'roomName is required' });
      const wd = Number(row.weekday);
      if (!Number.isInteger(wd) || wd < 1 || wd > 6) {
        rowErrors.push({ row: rowNum, field: 'weekday', message: 'weekday must be 1 (Mon) to 6 (Sat)' });
      }
      const sm = Number(row.startMinutes);
      const em = Number(row.endMinutes);
      if (!Number.isInteger(sm) || !Number.isInteger(em) || em <= sm) {
        rowErrors.push({ row: rowNum, field: 'endMinutes', message: 'endMinutes must be greater than startMinutes' });
      }
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
    } else {
      validRows.push(row);
    }
  });

  return {
    entity,
    totalRows: rows.length,
    validRows,
    errors,
  };
}
