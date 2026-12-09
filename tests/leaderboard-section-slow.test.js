const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ReportSource = require('../datasource.js');
const reportApi = require('../lib/reportApi.js');
const sectionSheets = require('../lib/sectionSheets.js');

const EXAMS = ['CU 1', 'TE 1', 'CU 2 - I Full', 'CU 2 - II Full', 'CU 2 - III Full', 'CU 2 - IV Full', 'TE 2'];
const ROLL = {
  academicFail: '26M11001', staleFail: '26M11002', pedFail: '26M11003', absent: '26M11004',
  mathsFail: '26M21001', commerceFail: '26S1001', harmonyFail: '26H1001',
};

function fixture(exam) {
  const streamStudent = (rollNo, marks) => ({
    rollNo, name: rollNo, marks: { [exam]: marks },
  });
  const peStudents = Object.fromEntries(Object.values(ROLL).map(rollNo => [rollNo, {
    rollNo, name: rollNo, domainName: 'Bio - Maths', exams: { [exam]: { total: 100, rank: 1 } },
  }]));
  return {
    meta: { source: 'Google Sheets (live)', academicYear: '2026 - 2027' },
    modes: {
      'PE - Analysis': {
        exams: EXAMS, conducted: Object.fromEntries(EXAMS.map(name => [name, true])),
        classSize: Object.keys(peStudents).length, students: peStudents,
      },
      'Bio - Maths': {
        label: 'Bio - Maths', subjects: ['PHY', 'CHE', 'MAT', 'PED'],
        conducted: { [exam]: true },
        students: {
          [ROLL.academicFail]: streamStudent(ROLL.academicFail, { PHY: 80, CHE: 80, MAT: 80, PED: 80, Total: 320 }),
          [ROLL.staleFail]: streamStudent(ROLL.staleFail, { PHY: 1, CHE: 80, MAT: 80, PED: 80, Total: 241 }),
          [ROLL.pedFail]: streamStudent(ROLL.pedFail, { PHY: 80, CHE: 80, MAT: 80, PED: 80, Total: 320 }),
          [ROLL.absent]: streamStudent(ROLL.absent, { PHY: 'AB', CHE: '', MAT: '', PED: 'AB', Total: 0 }),
          [ROLL.harmonyFail]: streamStudent(ROLL.harmonyFail, { PHY: 34, CHE: 35, MAT: 'AB', PED: '', Total: 69 }),
        },
      },
      'Maths - CS': {
        label: 'Maths - CS', subjects: ['PHY', 'CHE', 'MAT', 'PED'],
        conducted: { [exam]: true },
        students: { [ROLL.mathsFail]: streamStudent(ROLL.mathsFail, { PHY: 80, CHE: 80, MAT: 80, PED: 80, Total: 320 }) },
      },
      'Applied Math': {
        label: 'Applied Math', subjects: ['Acc', 'Bs', 'Eco', 'A.Math', 'PED'],
        conducted: { [exam]: true },
        students: { [ROLL.commerceFail]: streamStudent(ROLL.commerceFail, { Acc: 80, Bs: 80, Eco: 80, 'A.Math': 80, PED: 80, Total: 400 }) },
      },
    },
    rollIndex: {}, mentorLinks: {},
  };
}

function sectionRows(exam) {
  const hasPed = exam !== 'CU 2 - III Full';
  const student = (rollNo, stream, marks, total) => ({
    rollNo, name: rollNo, stream, marks, total: String(total),
  });
  return {
    M1: {
      sectionKey: 'M1', exam, hasPed, totalMax: hasPed ? 500 : 400,
      subjects: ['PHY', 'CHE', 'MAT'],
      subjectFull: { PHY: 'Physics', CHE: 'Chemistry', MAT: 'Mathematics', PED: 'Physical Education' },
      students: [
        student(ROLL.academicFail, 'Bio - Maths', { PHY: '34', CHE: '', MAT: 'AB', PED: '35' }, 69),
        student(ROLL.staleFail, 'Bio - Maths', { PHY: '35', CHE: '', MAT: 'AB', PED: '35' }, 70),
        student(ROLL.pedFail, 'Bio - Maths', { PHY: '40', CHE: '', MAT: 'AB', PED: '34' }, 74),
        student(ROLL.absent, 'Bio - Maths', { PHY: 'AB', CHE: '', MAT: '-', PED: 'AB' }, 0),
      ],
    },
    M2: {
      sectionKey: 'M2', exam, hasPed, totalMax: hasPed ? 500 : 400,
      subjects: ['PHY', 'CHE', 'MAT'], subjectFull: { PHY: 'Physics' },
      students: [student(ROLL.mathsFail, 'Maths - CS', { PHY: '0', CHE: '50', MAT: '' }, 50)],
    },
    S: {
      sectionKey: 'S', exam, hasPed, totalMax: hasPed ? 500 : 400,
      subjects: ['Acc', 'Bs', 'Eco', 'A.Math'], subjectFull: { Acc: 'Accountancy' },
      students: [student(ROLL.commerceFail, 'Applied Math', { Acc: '34', Bs: '50', Eco: '50', 'A.Math': '' }, 134)],
    },
  };
}

async function withFixture(exam, run) {
  const originalLoad = ReportSource.loadReportData;
  const originalSection = sectionSheets.buildSectionPdfData;
  const originalRead = fs.readFileSync;
  const data = fixture(exam);
  const sections = sectionRows(exam);
  ReportSource.loadReportData = async () => ({ data, live: true });
  sectionSheets.buildSectionPdfData = async sectionKey => sections[sectionKey];
  fs.readFileSync = function (file, ...args) {
    if (path.basename(String(file)) === 'data.js') {
      return 'window.REPORT_DATA = { modes: {}, rollIndex: {}, mentorLinks: {} };';
    }
    return originalRead.call(this, file, ...args);
  };
  reportApi.bustCache('12');
  try {
    await run();
  } finally {
    ReportSource.loadReportData = originalLoad;
    sectionSheets.buildSectionPdfData = originalSection;
    fs.readFileSync = originalRead;
    reportApi.bustCache('12');
  }
}

for (const exam of EXAMS.slice(3, 6)) {
  test(`Grade 12 ${exam} slow learners use section marks and include Harmony`, async () => {
    await withFixture(exam, async () => {
      const result = await reportApi.getLeaderboard('slow', 25, '12', exam, true);
      assert.equal(result.status, 200);
      assert.equal(result.body.failThreshold, 35);
      assert.equal(result.body.minFailsRequired, 1);

      const byRoll = Object.fromEntries(result.body.list.map(row => [row.rollNo, row]));
      const expected = [ROLL.academicFail, ROLL.mathsFail, ROLL.commerceFail, ROLL.harmonyFail];
      if (exam !== 'CU 2 - III Full') expected.push(ROLL.pedFail);
      assert.deepEqual(Object.keys(byRoll).sort(), expected.sort());
      assert.deepEqual(byRoll[ROLL.academicFail].failedSubjects.map(subject => [subject.code, subject.mark]), [['PHY', 34]]);
      assert.deepEqual(byRoll[ROLL.mathsFail].failedSubjects.map(subject => [subject.code, subject.mark]), [['PHY', 0]]);
      assert.deepEqual(byRoll[ROLL.commerceFail].failedSubjects.map(subject => [subject.code, subject.mark]), [['Acc', 34]]);
      assert.deepEqual(byRoll[ROLL.harmonyFail].failedSubjects.map(subject => [subject.code, subject.mark]), [['PHY', 34]]);
      if (exam !== 'CU 2 - III Full') {
        assert.deepEqual(byRoll[ROLL.pedFail].failedSubjects.map(subject => [subject.code, subject.mark]), [['PED', 34]]);
      }
    });
  });
}
