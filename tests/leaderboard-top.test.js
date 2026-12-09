const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ReportSource = require('../datasource.js');
const reportApi = require('../lib/reportApi.js');
const sectionSheets = require('../lib/sectionSheets.js');

const EXAMS = ['CU 1', 'TE 1', 'CU 2 - I Full', 'CU 2 - II Full', 'CU 2 - III Full', 'CU 2 - IV Full', 'TE 2'];
const ROLLS = {
  first: 'FIXM1001', second: 'FIXM1002', tied: 'FIXM1003',
  m2: 'FIXM2001', s: 'FIXS0001', h: '26H0001',
};

function fixture(exam) {
  const names = Object.fromEntries(Object.entries(ROLLS).map(([key, roll]) => [roll, key]));
  const stale = {
    [ROLLS.first]: [100, 6, 'Wrong Bio Label'],
    [ROLLS.second]: [200, 5, 'Wrong Bio Label'],
    [ROLLS.tied]: [210, 4, 'Wrong Bio Label'],
    [ROLLS.m2]: [500, 2, 'Wrong Maths Label'],
    [ROLLS.s]: [550, 1, 'Wrong Commerce Label'],
    [ROLLS.h]: [exam === 'CU 2 - III Full' ? 350 : 100, 3, 'Bio - Maths'],
  };
  const peStudents = Object.fromEntries(Object.entries(stale).map(([rollNo, [total, rank, domainName]]) => [rollNo, {
    rollNo, name: names[rollNo], domainName,
    exams: { [exam]: { total, rank, domainRank: rank } },
  }]));
  const streamStudents = (rolls) => Object.fromEntries(rolls.map(rollNo => [rollNo, {
    rollNo, name: names[rollNo],
    marks: { [exam]: rollNo === ROLLS.h
      ? (exam === 'CU 2 - III Full'
        ? { PHY: 80, CHE: 70, MAT: 65, BIO: 50, CS: '', ENG: 35, PED: 50, Total: 350, Total500: 300 }
        : { PHY: 100, CHE: '', MAT: '', BIO: '', CS: '', ENG: '', PED: '', Total: 100, Total500: 100 })
      : { PHY: 1, Total: 1, Total500: 1 } },
  }]));
  return {
    meta: { source: 'Google Sheets (live)', academicYear: '2026 - 2027' },
    modes: {
      'PE - Analysis': {
        exams: EXAMS, conducted: Object.fromEntries(EXAMS.map(name => [name, true])),
        classSize: Object.keys(peStudents).length, students: peStudents,
      },
      'Bio - Maths': {
        label: 'Bio - Maths', subjects: ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'PED'],
        students: streamStudents([ROLLS.first, ROLLS.second, ROLLS.tied, ROLLS.h]),
      },
      'Maths - CS': {
        label: 'Maths - CS', subjects: ['PHY', 'CHE', 'MAT', 'CS', 'ENG', 'PED'],
        students: streamStudents([ROLLS.m2]),
      },
      'Applied Maths': {
        label: 'Applied Maths', subjects: ['Acc', 'Bs', 'Eco', 'A.Math', 'ENG', 'PED'],
        students: streamStudents([ROLLS.s]),
      },
    },
    rollIndex: {}, mentorLinks: {},
  };
}

function sectionRows(exam) {
  const totals = {
    'CU 2 - II Full': [508, 473, 473, 450, 400],
    'CU 2 - III Full': [315, 300, 300, 280, 260],
    'CU 2 - IV Full': [338, 310, 310, 290, 250],
  }[exam];
  const rows = {
    M1: [[ROLLS.first, totals[0], 'Bio - Maths'], [ROLLS.second, totals[1], 'Bio - Maths'], [ROLLS.tied, totals[2], 'Bio - Maths']],
    M2: [[ROLLS.m2, totals[3], 'Maths - CS']],
    S: [[ROLLS.s, totals[4], 'Applied Maths']],
  };
  return Object.fromEntries(Object.entries(rows).map(([sectionKey, students]) => [sectionKey, {
    sectionKey, exam, grade: '12',
    totalMax: exam === 'CU 2 - III Full' ? 400 : 500,
    hasPed: exam !== 'CU 2 - III Full',
    students: students.map(([rollNo, total, stream]) => ({
      rollNo, name: rollNo, stream, total: String(total),
      total500: String(total), ped: '-', marks: {},
    })),
  }]));
}

async function withFixture(exam, run) {
  const originalLoad = ReportSource.loadReportData;
  const originalSection = sectionSheets.buildSectionPdfData;
  const originalRead = fs.readFileSync;
  const data = fixture(exam);
  const sections = sectionRows(exam);
  ReportSource.loadReportData = async () => ({ data, live: true });
  sectionSheets.buildSectionPdfData = async sectionKey => sections[sectionKey];
  // Keep the bundled Grade 12 snapshot out of this synthetic live-data fixture.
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

for (const [exam, totalMax, scores] of [
  ['CU 2 - II Full', 600, [508, 473, 473, 450, 400]],
  ['CU 2 - III Full', 400, [315, 300, 300, 280, 260]],
  ['CU 2 - IV Full', 600, [338, 310, 310, 290, 250]],
]) {
  test(`Grade 12 ${exam} school and stream toppers use section totals, labels and tie ranks`, async () => {
    await withFixture(exam, async () => {
      const school = await reportApi.getLeaderboard('school', 10, '12', exam, true);
      assert.equal(school.status, 200);
      assert.equal(school.body.totalMax, totalMax);
      assert.deepEqual(school.body.list.slice(0, 5).map(student => student.rollNo),
        [ROLLS.first, ROLLS.second, ROLLS.tied, ROLLS.m2, ROLLS.s]);
      assert.deepEqual(school.body.list.slice(0, 5).map(student => Number(student.exams[exam].total)), scores);
      assert.deepEqual(school.body.list.slice(0, 5).map(student => student.exams[exam].rank), [1, 2, 2, 4, 5]);
      assert.equal(school.body.list.length, 6, 'Harmony is included beside section-workbook students');
      assert.equal(school.body.list[5].rollNo, ROLLS.h);
      assert.equal(school.body.list[5].exams[exam].rank, 6);
      assert.equal(Number(school.body.list[5].exams[exam].total), exam === 'CU 2 - III Full' ? 350 : 100);
      assert.equal(school.body.list[5].exams[exam].totalMax, 600);
      assert.equal(school.body.list[0].exams[exam].totalMax, totalMax);

      const stream = await reportApi.getLeaderboard('stream', 10, '12', exam, true);
      assert.equal(stream.status, 200);
      assert.equal(stream.body.totalMax, totalMax);
      const byDomain = Object.fromEntries(stream.body.groups.map(group => [group.domain, group]));
      assert.equal(byDomain['Bio - Maths'].size, 4);
      assert.deepEqual(byDomain['Bio - Maths'].list.slice(0, 3).map(student => student.rollNo),
        [ROLLS.first, ROLLS.second, ROLLS.tied]);
      assert.deepEqual(byDomain['Bio - Maths'].list.slice(0, 3).map(student => student.exams[exam].domainRank),
        [1, 2, 2]);
      assert.equal(byDomain['Bio - Maths'].list[3].rollNo, ROLLS.h);
      assert.equal(byDomain['Bio - Maths'].list[3].exams[exam].domainRank, 4);
      assert.equal(byDomain['Bio - Maths'].list[0].exams[exam].domainSize, 4);
      assert.equal(byDomain['Maths - CS'].list[0].rollNo, ROLLS.m2);
      assert.equal(byDomain['Applied Maths'].list[0].rollNo, ROLLS.s);
    });
  });
}
