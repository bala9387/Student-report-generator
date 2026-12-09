const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ReportSource = require('../datasource.js');
const reportApi = require('../lib/reportApi.js');
const { generateSectionLandscapePdf } = require('../lib/sectionPdf.js');
const { _internals: sectionSheets } = require('../lib/sectionSheets.js');
const pdfjs = require('../public/vendor/pdf.min.js');

pdfjs.GlobalWorkerOptions.workerSrc = path.join(__dirname, '..', 'public', 'vendor', 'pdf.worker.min.js');

const exams = ['CU 1', 'TE 1', 'CU 2 - I Full', 'CU 2 - II Full', 'CU 2 - III Full', 'CU 2 - IV Full', 'TE 2'];

function fixture(grade, subjects, marksByExam, roll) {
  const student = { rollNo: roll, name: 'Example Student', sNo: 1, marks: marksByExam, overall: null };
  return {
    meta: { source: 'Google Sheets (live)' },
    modes: {
      'PE - Analysis': { classSize: 0, exams, conducted: Object.fromEntries(exams.map(exam => [exam, true])), students: {} },
      'Bio - Maths': { label: 'Bio - Maths', subjects, students: { [roll]: student } },
    },
  };
}

async function withData(data, grade, fn) {
  const original = ReportSource.loadReportData;
  ReportSource.loadReportData = async () => ({ data, live: true });
  reportApi.bustCache(grade);
  try { return await fn(); }
  finally {
    ReportSource.loadReportData = original;
    reportApi.bustCache(grade);
  }
}

test('Grade 12 class PDFs use the printed academic marks and add valid PED', async () => {
  const data = fixture('12', ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'PED'], {
    'TE 1': { PHY: 60, CHE: 74, MAT: 53, BIO: 73, ENG: 85, PED: 71, Total500: 345, Total: 345 },
    'TE 2': { PHY: 80, CHE: 91, MAT: 82, BIO: 86, ENG: 95, PED: 78, Total500: 512, Total: 434 },
  }, '26H9999');
  await withData(data, '12', async () => {
    const first = await reportApi.getLeaderboard('section', 'H', '12', 'TE 1');
    assert.equal(first.status, 200);
    const firstStudent = first.body.students.find(st => st.rollNo === '26H9999');
    assert.equal(firstStudent.total500, 345);
    assert.equal(firstStudent.total, 416);
    assert.equal(first.body.totalMax, 500);

    const second = await reportApi.getLeaderboard('section', 'H', '12', 'TE 2');
    const secondStudent = second.body.students.find(st => st.rollNo === '26H9999');
    assert.equal(secondStudent.total500, 434);
    assert.equal(secondStudent.total, 512);
  });
});

test('Grade 11 class PDFs include Tamil in the 600 mark academic total', async () => {
  const data = fixture('11', ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'TAM', 'PED'], {
    'CU 1': { PHY: 10, CHE: 20, MAT: 30, BIO: 40, ENG: 50, TAM: 60, PED: 70, Total: 280 },
  }, 'TESTH1101');
  await withData(data, '11', async () => {
    const result = await reportApi.getLeaderboard('section', 'H', '11', 'CU 1');
    assert.equal(result.status, 200);
    assert.ok(result.body.subjects.includes('TAM'));
    assert.equal(result.body.totalMax, 600);
    assert.equal(result.body.students[0].total500, 210);
    assert.equal(result.body.students[0].total, 280);
  });
});

test('Grade 10 class PDF prints a score of 10 in the student row', async () => {
  const data = {
    grade: '10', sectionName: 'Symphony', exam: 'CU 2 - I Full',
    hasPed: false, totalMax: 600, subjects: ['ENG', 'TAM', 'MAT', 'SCI', 'SOC', 'AI'],
    students: [{ rollNo: 'TESTS1001', name: 'Example Student', stream: 'X Symphony',
      marks: { ENG: 33, TAM: 33, MAT: 10, SCI: 30, SOC: 18, AI: 70 }, total: 194 }],
  };
  const { buffer } = generateSectionLandscapePdf(data);
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buffer), disableFontFace: true, useSystemFonts: true }).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  const roll = content.items.find(item => item.str === 'TESTS1001');
  assert.ok(roll);
  const row = content.items.filter(item => Math.abs(item.transform[5] - roll.transform[5]) < 1)
    .map(item => item.str.trim()).filter(Boolean);
  assert.deepEqual(row.slice(0, 11), ['1', 'TESTS1001', 'Example Student', 'Symphony', '33', '33', '10', '30', '18', '70', '194']);
  assert.ok(content.items.some(item => item.str === 'Total (600)'));
});

test('section workbook pasted column text cannot spill across PDF rows', () => {
  const rows = [
    ['S.No', 'Student Name', 'Eng', 'Phy', 'Total/500'],
    ['1', 'Student One', '58\n66\n88', '22', '80'],
    ['2', 'Student Two', '66', '26', '92'],
    ['3', 'Student Three', '88', '58', '146'],
  ];
  const parsed = sectionSheets.parseBlock(rows, { headerIdx: 0 }, 'CU 2 - IV Full');
  assert.deepEqual(parsed.students.map(st => st.marks.ENG), ['58', '66', '88']);
  assert.equal(sectionSheets.chooseAcademicTotal('68', parsed.students[0].marks, parsed.subjects), '80');
  assert.equal(sectionSheets.chooseAcademicTotal('92', parsed.students[1].marks, parsed.subjects), '92');
  assert.equal(sectionSheets.chooseAcademicTotal('342', { ENG: '170.5', PHY: '171' }, ['ENG', 'PHY']), '342');
});
