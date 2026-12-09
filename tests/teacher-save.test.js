const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const exam = 'CU 2 - II Full';
const roll = 'TEST001';
const sheetId = '1am96_5JYsPAzLM4XZ-J4pIiUCizvInuk0AqxO1PAyUY';

// Load the real module in isolation. All remote I/O is replaced at the module
// boundary; these regressions never contact Google or change student records.
function loadModule(relativePath, mocks) {
  const filename = path.join(root, relativePath);
  const realRequire = createRequire(filename);
  const module = { exports: {} };
  const sandbox = {
    module,
    exports: module.exports,
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name === 'fs') {
        return { ...fs, readFileSync() { throw new Error('Local configuration is disabled in tests'); } };
      }
      return realRequire(name);
    },
    process: { env: {} },
    console: { log() {}, warn() {}, error() {} },
    Buffer,
    structuredClone,
    __dirname: path.dirname(filename),
    __filename: filename,
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), sandbox, { filename });
  return module.exports;
}

function fixture(options = {}) {
  const cachedData = {
    modes: {
      'X Symphony': {
        subjects: ['ENG', 'TAM', 'MAT', 'SCI', 'SOC', 'AI'],
        students: {
          [roll]: {
            rollNo: roll,
            name: 'Test Student',
            sNo: 1,
            rowIdx: 99, // Deliberately stale: saves must use the verified live row.
            marks: { [exam]: { ENG: 10, TAM: 20, MAT: 30, SCI: 40, SOC: 50, AI: 5, Total: 155 } },
          },
        },
      },
    },
    rollIndex: { [roll]: ['X Symphony'] },
  };
  const calls = { reads: [], writes: [], cacheBusts: [] };
  const sheets = {
    spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: { sheetId: 0, title: '10 S', gridProperties: { columnCount: 60 } } }] } }),
      batchUpdate: async () => ({ data: {} }),
      values: {
        async get(request) {
          calls.reads.push(request);
          return { data: { values: [['Grade 10'], ['S.No', 'Roll No'], [], [1, roll]] } };
        },
        async batchUpdate(request) {
          calls.writes.push(request);
          if (options.writeError) throw new Error(options.writeError);
          const cells = request.requestBody.data.reduce((sum, entry) => sum + entry.values.flat().length, 0);
          return { data: { totalUpdatedCells: options.confirmedCells ?? cells } };
        },
      },
    },
  };
  const reportApi = {
    getData: async () => cachedData,
    bustCache: grade => calls.cacheBusts.push(grade),
  };
  const teacherApi = loadModule('lib/teacherApi.js', {
    './reportApi.js': reportApi,
    './googleSheetsClient.js': { getSheetsClient: async () => sheets },
  });
  const save = (mark, subject = 'AI') => teacherApi.updateStudentMarks(
    'X Symphony', 'Full Portion - II Full', [{ rollNo: roll, marks: { [subject]: mark } }], ['AI'], ['X Symphony'], '10'
  );
  return { cachedData, calls, save, teacherApi, reportApi };
}

test('Grade 10 Symphony Full Portion II saves AI to its rotated column and verified live row', async () => {
  const { save, calls } = fixture();
  const result = await save(45);
  assert.equal(result.success, true);
  assert.equal(result.count, 1);
  assert.equal(calls.writes.length, 1);
  const request = calls.writes[0];
  assert.equal(request.spreadsheetId, sheetId);
  const cells = Object.fromEntries(request.requestBody.data.map(cell => [cell.range, cell.values[0][0]]));
  assert.equal(cells["'10 S'!AA4"], 45);
  assert.equal(cells["'10 S'!AE4"], 195);
  assert.equal(Object.keys(cells).length, 2);
});

test('Grade 11 Full Portion II writes PED and Total after the existing TE 2 block', async () => {
  const grade11Roll = 'TESTH1101';
  const calls = { writes: [] };
  const sheets = {
    spreadsheets: {
      get: async () => ({ data: { sheets: [{ properties: { sheetId: 0, title: 'PCBM', gridProperties: { columnCount: 69 } } }] } }),
      values: {
        get: async () => ({ data: { values: [[], [], [], [1, grade11Roll]] } }),
        batchUpdate: async request => {
          calls.writes.push(request);
          return { data: { totalUpdatedCells: request.requestBody.data.length } };
        },
      },
    },
  };
  const data = {
    modes: {
      'Bio - Maths': {
        subjects: ['PHY', 'CHE', 'MAT', 'BIO', 'ENG', 'TAM', 'PED'],
        students: {
          [grade11Roll]: {
            rollNo: grade11Roll, name: 'Example Student', sNo: 1,
            marks: {
              'CU 2 - II Full': { PHY: 10, CHE: 20, MAT: 30, BIO: 40, ENG: 50, TAM: 60, PED: '', Total: 210 },
              'TE 2': { PHY: 10, CHE: 20, MAT: 30, BIO: 40, ENG: 50, TAM: 60, PED: '', Total: 210 },
            },
          },
        },
      },
    },
  };
  const teacherApi = loadModule('lib/teacherApi.js', {
    './reportApi.js': { getData: async () => data, bustCache() {} },
    './googleSheetsClient.js': { getSheetsClient: async () => sheets },
  });
  const save = examName => teacherApi.updateStudentMarks(
    'Bio - Maths', examName, [{ rollNo: grade11Roll, marks: { PED: 10 } }], ['PED'], ['Bio - Maths'], '11'
  );

  await save('Full Portion - II Full');
  await save('TE 2');
  assert.equal(calls.writes.length, 2);
  const fullCells = Object.fromEntries(calls.writes[0].requestBody.data.map(cell => [cell.range, cell.values[0][0]]));
  const halfCells = Object.fromEntries(calls.writes[1].requestBody.data.map(cell => [cell.range, cell.values[0][0]]));
  assert.deepEqual(fullCells, { "'PCBM'!AW4": 10, "'PCBM'!AX4": 220 });
  assert.deepEqual(halfCells, { "'PCBM'!AN4": 10, "'PCBM'!AO4": 220 });
});

for (const [description, input, expected] of [
  ['absence', 'AB', 'AB'],
  ['lowercase absence', ' ab ', 'AB'],
  ['cleared mark', '', ''],
  ['null cleared mark', null, ''],
  ['whitespace cleared mark', '  ', ''],
  ['zero', 0, 0],
  ['numeric text', '67', 67],
  ['decimal mark', '45.5', 45.5],
]) {
  test(`saving ${description} preserves its meaning in the sheet`, async () => {
    const { save, calls } = fixture();
    await save(input);
    const ai = calls.writes[0].requestBody.data.find(cell => cell.range === "'10 S'!AA4");
    assert.equal(ai.values[0][0], expected);
  });
}

for (const invalid of ['45abc', 'NaN', 'Infinity', -1, 101, true, false]) {
  test(`invalid mark ${JSON.stringify(invalid)} is rejected before any sheet write`, async () => {
    const { save, calls, cachedData } = fixture();
    const original = JSON.stringify(cachedData);
    await assert.rejects(save(invalid), /invalid|between|mark/i);
    assert.equal(calls.writes.length, 0);
    assert.equal(JSON.stringify(cachedData), original);
  });
}

test('a failed Google write cannot populate the shared read cache with unsaved marks', async () => {
  const { save, cachedData } = fixture({ writeError: 'Storage unavailable' });
  const original = JSON.stringify(cachedData);
  await assert.rejects(save(77), /Storage unavailable/);
  assert.equal(JSON.stringify(cachedData), original);
});

test('partial Google confirmation is a failure and leaves the read cache unchanged', async () => {
  const { save, calls, cachedData } = fixture({ confirmedCells: 1 });
  const original = JSON.stringify(cachedData);
  await assert.rejects(save(77), /confirm|updated|cells/i);
  assert.equal(calls.writes[0].requestBody.data.length, 2);
  assert.equal(JSON.stringify(cachedData), original);
});

test('subject authorization remains enforced before a write', async () => {
  const { save, calls } = fixture();
  await assert.rejects(save(80, 'ENG'), /Unauthorized/);
  assert.equal(calls.writes.length, 0);
});

function saveHandlerFixture(authInfo, result) {
  const calls = { updates: 0, cacheBusts: [] };
  const handler = loadModule('api/teacher/save.js', {
    '../../lib/teacherApi.js': {
      async updateStudentMarks() {
        calls.updates++;
        if (result instanceof Error) throw result;
        return result;
      },
    },
    '../../lib/reportApi.js': { bustCache(grade) { calls.cacheBusts.push(grade); } },
    '../../lib/authToken.js': { verify: () => authInfo },
    '../../lib/teacherAccounts.js': { ACCOUNTS: { teacher: { allowedStreams: ['X Symphony'] } }, getTeacherAllowedCodes: () => ['AI'] },
  });
  const req = {
    method: 'POST',
    headers: { authorization: 'Bearer test-token' },
    query: {},
    body: { grade: '10', stream: 'X Symphony', exam, updates: [{ rollNo: roll, marks: { AI: 45 } }] },
  };
  const res = {
    statusCode: 200,
    body: undefined,
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; },
  };
  return { handler, req, res, calls };
}

test('expired staff session returns 401 without invoking the spreadsheet writer', async () => {
  const { handler, req, res, calls } = saveHandlerFixture(false);
  await handler(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(calls.updates, 0);
});

test('save endpoint accepts only a complete student confirmation', async () => {
  const { handler, req, res, calls } = saveHandlerFixture({ user: 'teacher' }, { success: true, count: 0 });
  await handler(req, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /confirm/);
  assert.equal(calls.updates, 1);
});

test('confirmed endpoint save clears the grade read cache', async () => {
  const { handler, req, res, calls } = saveHandlerFixture({ user: 'teacher' }, { success: true, count: 1, updatedCells: 2 });
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.deepEqual(calls.cacheBusts, ['10']);
});

test('Sheets authentication failure stays a storage 503 and invalidates the grade from a JSON body', async () => {
  const failure = Object.assign(new Error('The spreadsheet connection needs new credentials.'), {
    code: 'SHEETS_AUTH_ERROR',
    statusCode: 503,
  });
  const { handler, req, res, calls } = saveHandlerFixture({ user: 'teacher' }, failure);
  req.body = JSON.stringify(req.body);
  req.query.grade = '12'; // Parsed body must win even on the error path.
  await handler(req, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, 'SHEETS_AUTH_ERROR');
  assert.equal(res.body.error, failure.message);
  assert.notEqual(res.body.success, true);
  assert.equal(calls.updates, 1);
  assert.deepEqual(calls.cacheBusts, ['10']);
});
