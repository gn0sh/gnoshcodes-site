// In-memory SpreadsheetApp. Sheets are 2-D arrays of values (row 1 = index 0).
// Fidelity points that matter for src/:
// - a string written to a General-format cell is parsed like typed input: a leading ' is stripped (the cell
//   becomes text), a leading = becomes a formula (recorded in `formulas`), integer/decimal strings become
//   numbers and yyyy-mm-dd becomes a Date. Cells formatted '@' (plain text) store strings literally.
// - every string write starting with = + - @ TAB or CR (unescaped) is recorded in `unsafeWrites`, so tests can
//   prove the formula-injection escaping (§13) is applied on every path.
// - getRange with 0 rows/columns throws, as in Apps Script; appendRow goes after getLastRow().
// - insertCheckboxes() fills FALSE values (so it moves getLastRow), as in Sheets; a checkbox data validation
//   on empty cells does not.
// - the Spreadsheet has its own time zone (get/setSpreadsheetTimeZone), America/Los_Angeles by default like a Sheet
//   the setup script creates. Date cells are stored as Date objects; `readSkewMs` (default 0) shifts every Date that
//   getValue(s) returns, to model the skew seen live on 2026-12-04 (Dates read back 8 h early).
// - pessimistically, an ISO date-time string (2026-12-04T06:53:31.123Z) written to a General cell is parsed into a
//   Date, so a time written outside a '@' cell shows up in tests.

const DANGEROUS_START = /^[=+\-@\t\r]/;
const NUMERIC = /^-?\d+(\.\d+)?$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;

function colLetter(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function checkIndex(name, v, min) {
  if (!Number.isInteger(v) || v < min) {
    throw new Error(`The ${name} in the range must be at least ${min} (got ${v}).`);
  }
}

function isDateValue(v) {
  return Object.prototype.toString.call(v) === '[object Date]';
}

function plainValue(v) {
  if (isDateValue(v)) return { $date: Number.isNaN(v.getTime()) ? null : v.toISOString() };
  return v;
}

export class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    checkIndex('row', row, 1);
    checkIndex('column', col, 1);
    checkIndex('number of rows', numRows, 1);
    checkIndex('number of columns', numCols, 1);
    this._sheet = sheet;
    this._row = row;
    this._col = col;
    this._numRows = numRows;
    this._numCols = numCols;
  }
  getSheet() {
    return this._sheet;
  }
  getRow() {
    return this._row;
  }
  getColumn() {
    return this._col;
  }
  getLastRow() {
    return this._row + this._numRows - 1;
  }
  getLastColumn() {
    return this._col + this._numCols - 1;
  }
  getNumRows() {
    return this._numRows;
  }
  getNumColumns() {
    return this._numCols;
  }
  getA1Notation() {
    const a = `${colLetter(this._col)}${this._row}`;
    if (this._numRows === 1 && this._numCols === 1) return a;
    return `${a}:${colLetter(this.getLastColumn())}${this.getLastRow()}`;
  }
  _cells(fn) {
    const out = [];
    for (let r = 0; r < this._numRows; r += 1) {
      const row = [];
      for (let c = 0; c < this._numCols; c += 1) row.push(fn(this._row + r, this._col + c));
      out.push(row);
    }
    return out;
  }
  getValues() {
    return this._cells((r, c) => this._sheet._read(r, c));
  }
  getValue() {
    return this._sheet._read(this._row, this._col);
  }
  getDisplayValues() {
    return this._cells((r, c) => {
      const v = this._sheet._get(r, c);
      return isDateValue(v) ? v.toISOString() : String(v);
    });
  }
  getFormula() {
    return this._sheet.formulas.get(`${this._row},${this._col}`) ?? '';
  }
  setValue(value) {
    this._cells((r, c) => this._sheet._set(r, c, value));
    return this;
  }
  setValues(values) {
    if (!Array.isArray(values) || values.length !== this._numRows) {
      throw new Error(
        `The number of rows in the data does not match the number of rows in the range. ` +
          `The data has ${Array.isArray(values) ? values.length : '?'} but the range has ${this._numRows}.`,
      );
    }
    values.forEach((row, i) => {
      if (!Array.isArray(row) || row.length !== this._numCols) {
        throw new Error(
          `The number of columns in the data does not match the number of columns in the range. ` +
            `The data has ${Array.isArray(row) ? row.length : '?'} but the range has ${this._numCols}.`,
        );
      }
      row.forEach((v, j) => this._sheet._set(this._row + i, this._col + j, v));
    });
    return this;
  }
  clearContent() {
    this._cells((r, c) => this._sheet._set(r, c, ''));
    return this;
  }
  /** Contents and formats (this mock models number formats only): the cells read '' and are General again. */
  clear() {
    this.clearContent();
    this._sheet.numberFormats.set(this._key(), 'General');
    return this;
  }
  _key() {
    return `${this._row}:${this._col}:${this.getLastRow()}:${this.getLastColumn()}`;
  }
  setNumberFormat(fmt) {
    this._sheet.numberFormats.set(this._key(), String(fmt));
    return this;
  }
  getNumberFormat() {
    return this._sheet._formatAt(this._row, this._col);
  }
  getNumberFormats() {
    return this._cells((r, c) => this._sheet._formatAt(r, c));
  }
  setDataValidation(rule) {
    this._sheet.validations.set(this._key(), rule === null ? null : rule);
    return this;
  }
  getDataValidation() {
    return this._sheet._validationAt(this._row, this._col);
  }
  insertCheckboxes() {
    this.setDataValidation({ type: 'CHECKBOX', allowInvalid: false });
    this._cells((r, c) => this._sheet._set(r, c, false));
    return this;
  }
  setFontWeight(weight) {
    this._sheet.fontWeights.set(this._key(), weight);
    return this;
  }
  createTextFinder(text) {
    return new FakeTextFinder(this._sheet, this, text);
  }
}

class FakeTextFinder {
  constructor(sheet, range, text) {
    this._sheet = sheet;
    this._range = range;
    this._text = String(text);
    this._entire = false;
    this._case = false;
    this._pos = 0;
  }
  matchEntireCell(b) {
    this._entire = !!b;
    return this;
  }
  matchCase(b) {
    this._case = !!b;
    return this;
  }
  _matches() {
    const r = this._range ?? this._sheet.getDataRange();
    const out = [];
    const needle = this._case ? this._text : this._text.toLowerCase();
    for (let i = 0; i < r.getNumRows(); i += 1) {
      for (let j = 0; j < r.getNumColumns(); j += 1) {
        const row = r.getRow() + i;
        const col = r.getColumn() + j;
        const v = this._sheet._get(row, col);
        if (v === '' || v === null) continue;
        let s = isDateValue(v) ? v.toISOString() : String(v);
        if (!this._case) s = s.toLowerCase();
        if (this._entire ? s === needle : s.includes(needle)) out.push(new FakeRange(this._sheet, row, col, 1, 1));
      }
    }
    return out;
  }
  findAll() {
    this._sheet.parent.stats.textFinders += 1;
    return this._matches();
  }
  findNext() {
    const all = this._matches();
    const next = all[this._pos] ?? null;
    if (next) this._pos += 1;
    return next;
  }
}

export class FakeSheet {
  constructor(parent, name, id) {
    this.parent = parent;
    this.name = name;
    this.id = id;
    this.values = []; // values[r-1][c-1]
    this.formulas = new Map();
    this.numberFormats = new Map(); // "r1:c1:r2:c2" -> format
    this.validations = new Map(); // same keys -> rule
    this.fontWeights = new Map();
    this.frozenRows = 0;
    this.maxRows = 1000;
    this.maxColumns = 26;
    this.unsafeWrites = [];
  }
  getName() {
    return this.name;
  }
  getSheetId() {
    return this.id;
  }
  getParent() {
    return this.parent;
  }
  _formatAt(r, c) {
    let fmt = 'General';
    for (const [key, value] of this.numberFormats) {
      const [r1, c1, r2, c2] = key.split(':').map(Number);
      if (r >= r1 && r <= r2 && c >= c1 && c <= c2) fmt = value;
    }
    return fmt;
  }
  _validationAt(r, c) {
    let rule = null;
    for (const [key, value] of this.validations) {
      const [r1, c1, r2, c2] = key.split(':').map(Number);
      if (r >= r1 && r <= r2 && c >= c1 && c <= c2) rule = value;
    }
    return rule;
  }
  _get(r, c) {
    const row = this.values[r - 1];
    if (!row) return '';
    const v = row[c - 1];
    return v === undefined || v === null ? '' : v;
  }
  /** What Apps Script returns: a stored Date comes back shifted by the spreadsheet's readSkewMs. */
  _read(r, c) {
    const v = this._get(r, c);
    const skew = this.parent.readSkewMs;
    return isDateValue(v) && skew ? new Date(v.getTime() + skew) : v;
  }
  _set(r, c, value) {
    this.parent.stats.cellWrites += 1;
    const key = `${r},${c}`;
    this.formulas.delete(key);
    let stored = value;
    if (value === undefined || value === null) stored = '';
    else if (typeof value === 'string') {
      if (DANGEROUS_START.test(value)) this.unsafeWrites.push({ row: r, col: c, value });
      if (this._formatAt(r, c) === '@') stored = value;
      else if (value.startsWith("'")) stored = value.slice(1);
      else if (value.startsWith('=')) {
        this.formulas.set(key, value);
        stored = value;
      } else if (NUMERIC.test(value)) stored = Number(value);
      else if (ISO_DATE_TIME.test(value)) stored = new Date(value);
      else if (ISO_DAY.test(value)) {
        const [, y, m, d] = ISO_DAY.exec(value);
        stored = new Date(Date.UTC(+y, +m - 1, +d, 6, 0, 0)); // midnight America/Chicago (CST)
      }
    } else if (typeof value === 'object' && !isDateValue(value)) {
      throw new Error(`harness: cannot store ${Object.prototype.toString.call(value)} in a cell`);
    }
    while (this.values.length < r) this.values.push([]);
    const row = this.values[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = stored;
    if (r > this.maxRows) this.maxRows = r;
    if (c > this.maxColumns) this.maxColumns = c;
  }
  getLastRow() {
    for (let r = this.values.length; r >= 1; r -= 1) {
      if (this.values[r - 1].some((v) => v !== '' && v !== null && v !== undefined)) return r;
    }
    return 0;
  }
  getLastColumn() {
    let last = 0;
    for (const row of this.values) {
      for (let c = row.length; c > last; c -= 1) {
        if (row[c - 1] !== '' && row[c - 1] !== null && row[c - 1] !== undefined) {
          last = c;
          break;
        }
      }
    }
    return last;
  }
  getMaxRows() {
    return this.maxRows;
  }
  getMaxColumns() {
    return this.maxColumns;
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    if (typeof row === 'string') throw new Error('harness: A1 notation is not supported; use numeric getRange');
    this.parent.stats.getRange += 1;
    return new FakeRange(this, row, col, numRows, numCols);
  }
  getDataRange() {
    return new FakeRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
  }
  appendRow(rowValues) {
    if (!Array.isArray(rowValues)) throw new Error('harness: appendRow needs an array');
    const r = this.getLastRow() + 1;
    rowValues.forEach((v, i) => this._set(r, i + 1, v));
    this.parent.stats.appendRow += 1;
    return this;
  }
  insertColumnsAfter(afterPosition, howMany) {
    checkIndex('column position', afterPosition, 1);
    checkIndex('number of columns', howMany, 1);
    if (afterPosition !== this.maxColumns) throw new Error('harness: insertColumnsAfter is faked at the right edge only');
    this.maxColumns += howMany;
    return this;
  }
  insertRowsAfter(afterPosition, howMany) {
    checkIndex('row position', afterPosition, 1);
    checkIndex('number of rows', howMany, 1);
    if (afterPosition < this.values.length) this.values.splice(afterPosition, 0, ...Array.from({ length: howMany }, () => []));
    this.maxRows += howMany;
    return this;
  }
  deleteRows(start, howMany) {
    checkIndex('row position', start, 1);
    checkIndex('number of rows', howMany, 1);
    this.values.splice(start - 1, howMany);
    // Formulas are keyed by position; this mock only supports deleting rows without formulas below.
    this.maxRows = Math.max(1, this.maxRows - howMany);
    return this;
  }
  setFrozenRows(n) {
    this.frozenRows = n;
    return this;
  }
  getFrozenRows() {
    return this.frozenRows;
  }
  createTextFinder(text) {
    return new FakeTextFinder(this, null, text);
  }
  snapshot() {
    return {
      name: this.name,
      values: this.values.map((row) => row.map(plainValue)),
      formulas: [...this.formulas.entries()],
      numberFormats: [...this.numberFormats.entries()],
      validations: [...this.validations.entries()].map(([k, v]) => [k, v && JSON.parse(JSON.stringify(v))]),
      fontWeights: [...this.fontWeights.entries()],
      frozenRows: this.frozenRows,
    };
  }
  /** Rows 2.. as objects keyed by the row-1 headers (test helper, not an Apps Script API). */
  records() {
    const headers = (this.values[0] ?? []).map(String);
    return this.values.slice(1, this.getLastRow()).map((row) => {
      const rec = {};
      headers.forEach((h, i) => {
        if (h) rec[h] = row[i] === undefined ? '' : row[i];
      });
      return rec;
    });
  }
}

class FakeMenu {
  constructor(ui, name) {
    this.ui = ui;
    this.name = name;
    this.items = [];
  }
  addItem(caption, functionName) {
    this.items.push({ caption, functionName });
    return this;
  }
  addSeparator() {
    this.items.push({ separator: true });
    return this;
  }
  addToUi() {
    this.ui.menus.push({ name: this.name, items: this.items.slice() });
  }
}

export class FakeUi {
  constructor() {
    this.menus = [];
    this.alerts = [];
    this.dialogs = [];
    this.ButtonSet = { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' };
    this.Button = { OK: 'OK', CANCEL: 'CANCEL', YES: 'YES', NO: 'NO' };
    this.nextAlertAnswer = 'OK';
  }
  createMenu(name) {
    return new FakeMenu(this, name);
  }
  alert(...args) {
    this.alerts.push(args.map(String));
    return this.nextAlertAnswer;
  }
  /** Records {title, html, width, height}; html is the HtmlOutput's content. */
  showModalDialog(output, title) {
    this.dialogs.push({ title: String(title), html: output.getContent(), width: output.width, height: output.height });
  }
}

class ValidationBuilder {
  constructor() {
    this.rule = { type: null, allowInvalid: true };
  }
  requireValueInList(values, showDropdown = true) {
    this.rule.type = 'VALUE_IN_LIST';
    this.rule.values = Array.from(values, String);
    this.rule.showDropdown = !!showDropdown;
    return this;
  }
  requireCheckbox() {
    this.rule.type = 'CHECKBOX';
    return this;
  }
  setAllowInvalid(b) {
    this.rule.allowInvalid = !!b;
    return this;
  }
  setHelpText(t) {
    this.rule.helpText = String(t);
    return this;
  }
  build() {
    if (!this.rule.type) throw new Error('harness: validation rule has no criteria');
    return { ...this.rule };
  }
}

export class FakeSpreadsheet {
  constructor(name, timeZone = 'America/Los_Angeles', readSkewMs = 0) {
    this.name = name;
    this.timeZone = timeZone;
    this.readSkewMs = readSkewMs;
    this.id = 'fake-spreadsheet-id';
    this.sheets = [];
    this.nextSheetId = 0;
    this.stats = { getRange: 0, cellWrites: 0, appendRow: 0, textFinders: 0 };
    this.insertSheet('Sheet1');
  }
  getId() {
    return this.id;
  }
  getName() {
    return this.name;
  }
  getUrl() {
    return `https://docs.google.com/spreadsheets/d/${this.id}/edit`;
  }
  getSpreadsheetTimeZone() {
    return this.timeZone;
  }
  setSpreadsheetTimeZone(timeZone) {
    if (typeof timeZone !== 'string' || !timeZone) throw new Error('Invalid argument: timezone');
    this.timeZone = timeZone;
  }
  getSheets() {
    return this.sheets.slice();
  }
  getSheetByName(name) {
    return this.sheets.find((s) => s.name === name) ?? null;
  }
  insertSheet(name) {
    if (this.getSheetByName(name)) {
      throw new Error(`A sheet with the name "${name}" already exists. Please enter another name.`);
    }
    const sheet = new FakeSheet(this, name, this.nextSheetId++);
    this.sheets.push(sheet);
    return sheet;
  }
  deleteSheet(sheet) {
    this.sheets = this.sheets.filter((s) => s !== sheet);
  }
  snapshot() {
    return this.sheets.map((s) => s.snapshot());
  }
  unsafeWrites() {
    return this.sheets.flatMap((s) => s.unsafeWrites.map((w) => ({ sheet: s.name, ...w })));
  }
}

export function createSpreadsheetApp({ name = 'Print Desk inbox', timeZone, readSkewMs } = {}) {
  const ss = new FakeSpreadsheet(name, timeZone, readSkewMs);
  const ui = new FakeUi();
  const app = {
    getActiveSpreadsheet: () => ss,
    getActive: () => ss,
    openById: (id) => {
      if (id === ss.getId()) return ss;
      throw new Error(`harness: no spreadsheet ${id}`);
    },
    newDataValidation: () => new ValidationBuilder(),
    getUi: () => ui,
    flush: () => {},
  };
  return { app, ss, ui };
}
