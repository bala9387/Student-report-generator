const test = require('node:test');
const assert = require('node:assert/strict');
const ReportSource = require('../datasource.js');

const blocks = [
  ['CU 1', 6, 10],
  ['TE 1', 15, 20],
  ['CU 2 - I Full', 24, 30],
  ['TE 2', 33, 40],
  ['CU 2 - II Full', 42, 50],
  ['CU 2 - III Full', 51, 60],
  ['CU 2 - IV Full', 60, 70],
];
const streams = {
  PCBM: ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'TAM', 'PED'],
  PCCM: ['PHY', 'CHE', 'MAT', 'CS', 'ENG', 'TAM', 'PED'],
  PCBC: ['PHY', 'CHE', 'CS', 'BIO', 'ENG', 'TAM', 'PED'],
  'A.Math': ['ENG', 'Eco', 'Bs', 'Acc', 'A.Math', 'TAM', 'PED'],
  CS: ['ENG', 'Eco', 'Bs', 'Acc', 'CS', 'TAM', 'PED'],
};
const aliases = { PCBM: 'Bio - Maths', PCCM: 'Maths - CS', PCBC: 'Bio - CS', 'A.Math': 'Applied Math', CS: 'CS' };

test('Grade 11 reads all seven assessment blocks from each stream without mixing TE 2 and Full Portion II', () => {
  const sheets = {};
  Object.entries(streams).forEach(([stream, subjects], streamIndex) => {
    const header = Array(69).fill('');
    const row = Array(69).fill('');
    row[0] = 1;
    row[1] = `TEST11${streamIndex + 1}`;
    row[2] = 'Example Student';
    blocks.forEach(([exam, start, firstMark]) => {
      subjects.forEach((subject, index) => {
        header[start + index] = subject;
        row[start + index] = firstMark + index;
      });
      row[start + 7] = subjects.reduce((sum, _subject, index) => sum + firstMark + index, 0);
    });
    sheets[stream] = [[], header, row];
  });
  const data = ReportSource.buildData(sheets, '11');
  Object.entries(streams).forEach(([stream, subjects]) => {
    const mode = data.modes[aliases[stream]];
    assert.deepEqual(mode.subjects, subjects);
    const student = Object.values(mode.students)[0];
    for (const [exam, _start, firstMark] of blocks) {
      subjects.forEach((subject, index) => assert.equal(student.marks[exam][subject], firstMark + index));
      assert.equal(student.marks[exam].Total, subjects.reduce((sum, _subject, index) => sum + firstMark + index, 0));
    }
  });
});
