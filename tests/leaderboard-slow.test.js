const test = require('node:test');
const assert = require('node:assert/strict');
const ReportSource = require('../datasource.js');
const reportApi = require('../lib/reportApi.js');

const exams = ['CU 1', 'TE 1', 'CU 2 - I Full', 'CU 2 - II Full', 'CU 2 - III Full', 'CU 2 - IV Full', 'TE 2'];

async function slowList(grade, exam, subjects, marksByRoll) {
  const students = Object.fromEntries(Object.entries(marksByRoll).map(([rollNo, marks]) => [rollNo, {
    rollNo, name: rollNo, marks: { [exam]: marks },
  }]));
  const data = {
    meta: { source: 'Google Sheets (live)', academicYear: '2026 - 2027' },
    modes: {
      'PE - Analysis': {
        exams, conducted: Object.fromEntries(exams.map(name => [name, true])),
        classSize: Object.keys(students).length, students: {},
      },
      'Test Stream': { label: 'Test Stream', subjects, students },
    },
  };
  const original = ReportSource.loadReportData;
  ReportSource.loadReportData = async () => ({ data, live: true });
  reportApi.bustCache(grade);
  try {
    const result = await reportApi.getLeaderboard('slow', 25, grade, exam, true);
    assert.equal(result.status, 200);
    return result.body;
  } finally {
    ReportSource.loadReportData = original;
    reportApi.bustCache(grade);
  }
}

test('Grade 10 CU 1 counts four entered marks below 35 but ignores blank and absent subjects', async () => {
  const subjects = ['ENG', 'TAM', 'MAT', 'SCI', 'SOC', 'AI'];
  const data = await slowList('10', 'CU 1', subjects, {
    'TEST-FOUR34': { ENG: 34, TAM: 34, MAT: 34, SCI: 34, SOC: '', AI: '' },
    'TEST-FOUR35': { ENG: 35, TAM: 35, MAT: 35, SCI: 35, SOC: '', AI: '' },
    'TEST-ONE10': { ENG: 10, TAM: '', MAT: '', SCI: '', SOC: '', AI: '' },
    'TEST-ABSENT': { ENG: 'AB', TAM: '', MAT: '', SCI: '', SOC: '', AI: '' },
  });
  assert.equal(data.failThreshold, 35);
  assert.equal(data.minFailsRequired, 4);
  const selected = data.list.filter(student => student.rollNo.startsWith('TEST-'));
  assert.deepEqual(selected.map(student => student.rollNo), ['TEST-FOUR34']);
  assert.equal(selected[0].failedCount, 4);
});

test('Grades 10 and 11 use 30 for TE 1 and 35 for Full Portion', async () => {
  for (const grade of ['10', '11']) {
    const subjects = grade === '10'
      ? ['ENG', 'TAM', 'MAT', 'SCI', 'SOC', 'AI']
      : ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'TAM', 'PED'];
    for (const [exam, low, pass, cutoff] of [
      ['TE 1', 29, 30, 30],
      ['CU 2 - II Full', 34, 35, 35],
    ]) {
      const marksByRoll = {
        'TEST-LOW': Object.fromEntries(subjects.slice(0, 4).map(subject => [subject, low])),
        'TEST-PASS': Object.fromEntries(subjects.slice(0, 4).map(subject => [subject, pass])),
      };
      const data = await slowList(grade, exam, subjects, marksByRoll);
      assert.equal(data.failThreshold, cutoff, `${grade} ${exam} cutoff`);
      const rolls = data.list.filter(student => student.rollNo.startsWith('TEST-')).map(student => student.rollNo);
      assert.deepEqual(rolls, ['TEST-LOW'], `${grade} ${exam} selected students`);
    }
  }
});

test('Grade 12 uses 35 for CU 1 and 45 for TE 1 without treating AB as failure', async () => {
  const subjects = ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'PED'];
  for (const [exam, low, pass, cutoff] of [
    ['CU 1', 34, 35, 35],
    ['TE 1', 44, 45, 45],
  ]) {
    const data = await slowList('12', exam, subjects, {
      'TEST-LOW': { PHY: low, CHE: '', MAT: '', BIO: '', ENG: '', PED: '' },
      'TEST-PASS': { PHY: pass, CHE: '', MAT: '', BIO: '', ENG: '', PED: '' },
      'TEST-ABSENT': { PHY: 'AB', CHE: '', MAT: '', BIO: '', ENG: '', PED: '' },
    });
    assert.equal(data.failThreshold, cutoff);
    assert.equal(data.minFailsRequired, 1);
    const rolls = data.list.filter(student => student.rollNo.startsWith('TEST-')).map(student => student.rollNo);
    assert.deepEqual(rolls, ['TEST-LOW']);
  }
});
