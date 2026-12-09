const test = require('node:test');
const assert = require('node:assert/strict');
const ReportSource = require('../datasource.js');

function peRow(number, rollNo, columns, total) {
  const row = Array(14).fill('');
  row[0] = String(number);
  row[1] = rollNo;
  row[2] = `Student ${number}`;
  row[3] = columns[0] || '';
  row[4] = columns[1] || '';
  row[5] = columns[2] || '';
  row[6] = String(total);
  return row;
}

function studentsFor(grade, rows) {
  const data = ReportSource.buildData({
    'PE - Analysis': [Array(14).fill(''), ...rows],
  }, grade);
  return data.modes['PE - Analysis'].students;
}

test('Grade 10 uses roll prefixes to identify the three sections', () => {
  const students = studentsFor('10', [
    peRow(1, '26H1001', ['', '', ''], 90),
    peRow(2, '26M1001', ['', '', ''], 80),
    peRow(3, '26S1001', ['', '', ''], 70),
  ]);
  assert.equal(students['26H1001'].domainName, 'X Harmony');
  assert.equal(students['26M1001'].domainName, 'X Melody');
  assert.equal(students['26S1001'].domainName, 'X Symphony');
});

for (const grade of ['11', '12']) {
  test(`Grade ${grade} keeps the actual stream for each section roll prefix`, () => {
    const students = studentsFor(grade, [
      peRow(1, `26H${grade}01`, ['Bio', 'Math', ''], 90),
      peRow(2, `26M${grade}02`, ['', 'Math', 'CS'], 80),
      peRow(3, `26S${grade}03`, ['Bio', '', 'CS'], 70),
      peRow(4, `26S${grade}04`, ['Applied Math', '', ''], 60),
      peRow(5, `26M${grade}05`, ['CS', '', ''], 50),
      peRow(6, `26M${grade}06`, ['Bio', 'Math', ''], 40),
    ]);
    const expected = [
      'Bio - Maths', 'Maths - CS', 'Bio - CS', 'Applied Math', 'CS', 'Bio - Maths',
    ];
    expected.forEach((stream, index) => {
      const roll = [`26H${grade}01`, `26M${grade}02`, `26S${grade}03`,
        `26S${grade}04`, `26M${grade}05`, `26M${grade}06`][index];
      assert.equal(students[roll].domainName, stream, `${roll} domain`);
    });
    assert.equal(students[`26H${grade}01`].exams['CU 1'].domainSize, 2);
    assert.equal(students[`26M${grade}06`].exams['CU 1'].domainRank, 2);
  });
}
