const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const pageHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'final-mark-sheet.html'), 'utf8');

function loadFinalMarkSheet(t) {
  const dom = new JSDOM(pageHtml, {
    url: 'https://example.test/final-mark-sheet.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const script = [...dom.window.document.scripts]
    .map((element) => element.textContent)
    .find((source) => source.includes('function buildLiveDataFromLookup'));
  assert.ok(script, 'final mark sheet script is present');
  const instrumented = script.replace(/\}\)\(\);\s*$/, 'window.__testApi = { buildLiveDataFromLookup, renderStudentReport, downloadWholeStream }; })();');
  assert.notEqual(instrumented, script, 'test hooks were inserted');
  dom.window.eval(instrumented);
  return dom.window;
}

function lookupFixture(grade = '10', roll = '26H1001') {
  return {
    live: true,
    found: true,
    grade,
    mode: {
      label: 'X Harmony',
      subjects: ['ENG', 'PED'],
      subjectFull: { ENG: 'English', PED: 'Physical Education' },
    },
    student: {
      name: 'Example Student',
      rollNo: roll,
      marks: {
        'CU 1': { ENG: 72, PED: 64 },
        'TE 1': { ENG: 'AB', PED: 67 },
        'TE 2': { ENG: 75, PE: 89 },
        'CU 2 - I Full': { ENG: 0, PED: '' },
        'CU 2 - II Full': { ENG: '', PED: 74 },
        'CU 2 - III Full': { ENG: 88, PED: 76 },
        'CU 2 - IV Full': { ENG: 91, PED: 77 },
      },
    },
  };
}

test('final mark sheet preserves live marks across all seven assessment columns', (t) => {
  const win = loadFinalMarkSheet(t);
  for (const grade of ['10', '11', '12']) {
    const data = win.__testApi.buildLiveDataFromLookup(lookupFixture(grade));
    win.__testApi.renderStudentReport(data);
    const rows = [...win.document.querySelectorAll('#marksTableBody tr')];
    assert.equal(win.document.getElementById('stClassSection').textContent, `Grade ${grade} – X Harmony`);
    assert.deepEqual([...rows[0].cells].slice(2, 9).map((cell) => cell.textContent),
      ['72', 'AB', '75', '0', '—', '88', '91']);
    assert.deepEqual([...rows[1].cells].slice(2, 9).map((cell) => cell.textContent),
      ['64', '67', '89', '—', '74', '76', '77']);
    assert.equal(rows[0].cells[9].textContent, '326');
    assert.deepEqual([...win.document.querySelectorAll('#marksTableFoot tr td')].slice(1, 8)
      .map((cell) => cell.textContent.trim().replace(/^[↑↓]\s*/, '')),
      ['72', '—', '75', '0', '—', '88', '91']);
  }
});

test('bulk final PDF is not saved when a roster student has no live marks', async (t) => {
  const win = loadFinalMarkSheet(t);
  win.localStorage.setItem('teacher_token', 'test-token');
  win.document.getElementById('bulkGrade').value = '10';
  const stream = win.document.getElementById('bulkStream');
  stream.innerHTML = '<option value="X Harmony">X Harmony</option>';
  stream.value = 'X Harmony';

  let saved = 0;
  win.jspdf = { jsPDF: class {
    constructor() {
      this.internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
    }
    addImage() {}
    addPage() {}
    save() { saved++; }
  } };
  win.html2pdf = () => ({
    set() { return this; },
    from() { return this; },
    toCanvas() { return this; },
    get() { return Promise.resolve({ width: 800, height: 1100, toDataURL: () => 'data:image/jpeg;base64,AA==' }); },
  });
  win.fetch = async (url) => {
    if (url.startsWith('/api/teacher/marks?')) {
      return { ok: true, json: async () => ({ students: [{ rollNo: '26H1001' }, { rollNo: '26H1002' }] }) };
    }
    if (url.includes('roll=26H1001')) {
      return { ok: true, json: async () => lookupFixture('10', '26H1001') };
    }
    return { ok: true, json: async () => ({ live: true, found: false }) };
  };

  await win.__testApi.downloadWholeStream();
  assert.equal(saved, 0);
  assert.match(win.document.getElementById('bulkStatus').textContent, /No live marks for 26H1002/);
});

test('bulk final PDFs include every roster student for Grades 10, 11 and 12', async (t) => {
  for (const grade of ['10', '11', '12']) {
    const win = loadFinalMarkSheet(t);
    win.localStorage.setItem('teacher_token', 'test-token');
    win.document.getElementById('bulkGrade').value = grade;
    const stream = win.document.getElementById('bulkStream');
    stream.innerHTML = '<option value="X Harmony">X Harmony</option>';
    stream.value = 'X Harmony';

    const calls = { images: 0, pages: 0, saved: 0 };
    win.jspdf = { jsPDF: class {
      constructor() {
        this.internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
      }
      addImage() { calls.images++; }
      addPage() { calls.pages++; }
      save() { calls.saved++; }
    } };
    win.html2pdf = () => ({
      set() { return this; },
      from() { return this; },
      toCanvas() { return this; },
      get() { return Promise.resolve({ width: 800, height: 1100, toDataURL: () => 'data:image/jpeg;base64,AA==' }); },
    });
    win.fetch = async url => {
      if (url.startsWith('/api/teacher/marks?')) {
        return { ok: true, json: async () => ({ students: [{ rollNo: '26H1001' }, { rollNo: '26H1002' }] }) };
      }
      if (url.includes('roll=26H1001')) return { ok: true, json: async () => lookupFixture(grade, '26H1001') };
      if (url.includes('roll=26H1002')) return { ok: true, json: async () => lookupFixture(grade, '26H1002') };
      throw new Error(`Unexpected request ${url}`);
    };

    await win.__testApi.downloadWholeStream();
    assert.equal(calls.saved, 1, `${grade} PDF saved`);
    assert.equal(calls.images, 2, `${grade} PDF includes both students`);
    assert.equal(calls.pages, 1, `${grade} PDF has one page per student`);
    assert.match(win.document.getElementById('bulkStatus').textContent, /2 report\(s\) saved/);
  }
});
