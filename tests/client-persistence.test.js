const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '../public/teacher/index.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../public/teacher/teacher.js'), 'utf8');
const draftKey = 'teacher_marks_draft_v1:staff-a';
const account = { user: 'staff-a', name: 'Staff A', isAdmin: true };
const response = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
async function settle() { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); }

async function portal(options = {}) {
  const dom = new JSDOM(html, { url: 'https://school.example/teacher/', runScripts: 'outside-only' });
  const win = dom.window;
  win.CSS = { escape: value => String(value) };
  let timerId = 0;
  const timers = new Map();
  win.setTimeout = (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; };
  win.clearTimeout = id => timers.delete(id);
  win.setInterval = () => ++timerId;
  const requests = [];
  const saved = new Map();
  const initial = {
    teacher_token: 'test-token', teacher_info: JSON.stringify(account), teacher_grade: '10', teacher_portal_version: '42',
    ...options.storage
  };
  Object.entries(initial).forEach(([key, value]) => { if (value != null) win.localStorage.setItem(key, value); });
  win.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const request = { url, body, init };
    requests.push(request);
    if (options.fetch) {
      const result = options.fetch(request);
      if (result !== undefined) return result;
    }
    if (url === '/api/teacher/auth') return response(200, { ok: true, token: 'renewed-token', teacher: options.loginAccount || account });
    if (url === '/api/teacher/save') {
      if (body.action === 'refresh') return response(200, { ok: true });
      for (const update of body.updates) saved.set(update.rollNo, update.marks);
      return response(200, { success: true, count: body.updates.length });
    }
    if (url.startsWith('/api/teacher/marks?')) {
      return response(200, {
        subjects: ['AI'], subjectFull: { AI: 'Artificial Intelligence' },
        students: ['R1', 'R2', 'R3'].map((rollNo, i) => ({
          rollNo, sNo: i + 1, name: `Student ${i + 1}`, marks: saved.get(rollNo) || { AI: 10 }
        }))
      });
    }
    throw new Error(`Unexpected mock request: ${url}`);
  };
  win.eval(script);
  await settle();
  const click = async selector => { win.document.querySelector(selector).click(); await settle(); };
  const input = (roll, value) => {
    const el = win.document.querySelector(`#tableBody input[data-roll="${roll}"][data-subj="AI"]`);
    assert.ok(el, `Input for ${roll} exists; ${win.document.querySelector('#teacherMsg').textContent}`);
    el.value = value;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    return el;
  };
  const saves = () => requests.filter(request => request.body && Array.isArray(request.body.updates));
  const storage = () => Object.fromEntries(Array.from({ length: win.localStorage.length }, (_, i) => {
    const key = win.localStorage.key(i); return [key, win.localStorage.getItem(key)];
  }));
  const signIn = async () => {
    win.document.querySelector('#loginUser').value = 'staff-a';
    win.document.querySelector('#loginPass').value = 'mock-password';
    win.document.querySelector('#loginForm').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  };
  return { win, click, input, saves, storage, signIn, requests, timers, close: () => win.close() };
}

async function selectSymphonyPartTwo(p) {
  await p.click('[data-stream="X Symphony"]');
  await p.click('[data-exam="CU 2"]');
  await p.click('[data-part="II Full"]');
}

test('failed saves survive a reload under the original grade, stream and exam', async () => {
  const p = await portal({ fetch: request => request.body?.updates ? response(503, { error: 'Sheets unavailable' }) : undefined });
  let snapshot;
  try {
    await selectSymphonyPartTwo(p);
    p.input('R1', '45'); p.input('R2', 'AB'); p.input('R3', '');
    await p.click('#saveBtn');
    const draft = JSON.parse(p.win.localStorage.getItem(draftKey));
    assert.deepEqual(draft.context, { user: 'staff-a', grade: '10', stream: 'X Symphony', exam: 'CU 2 - II Full' });
    assert.deepEqual(draft.marks, { R1: { AI: '45' }, R2: { AI: 'AB' }, R3: { AI: '' } });
    snapshot = p.storage();
  } finally { p.close(); }
  const restored = await portal({ storage: snapshot });
  try {
    assert.match(restored.win.document.querySelector('#tableTitle').textContent, /X Symphony.*II Full/);
    assert.equal(restored.win.document.querySelector('[data-roll="R1"][data-subj="AI"]').value, '45');
    assert.equal(restored.win.document.querySelector('[data-roll="R2"][data-subj="AI"]').value, 'AB');
    assert.equal(restored.win.document.querySelector('[data-roll="R3"][data-subj="AI"]').value, '');
    assert.equal(restored.saves().length, 0, 'recovered draft waits for review');
    await restored.click('#saveBtn');
    assert.equal(restored.saves()[0].body.exam, 'CU 2 - II Full');
    assert.equal(restored.win.localStorage.getItem(draftKey), null);
  } finally { restored.close(); }
});

test('expired session retries the original draft after signing in', async () => {
  let firstSave = true;
  const p = await portal({ fetch: request => {
    if (request.body?.updates && firstSave) { firstSave = false; return response(401, { error: 'Session expired' }); }
  } });
  try {
    await selectSymphonyPartTwo(p);
    p.input('R1', '67');
    await p.click('#saveBtn');
    assert.equal(p.win.document.querySelector('#loginModal').style.display, 'flex');
    assert.ok(p.win.localStorage.getItem(draftKey));
    await p.signIn();
    assert.equal(p.saves().length, 2);
    assert.deepEqual(p.saves()[1].body, p.saves()[0].body);
    assert.equal(p.saves()[1].init.headers.Authorization, 'Bearer renewed-token');
    assert.equal(p.win.localStorage.getItem(draftKey), null);
  } finally { p.close(); }
});

test('another teacher cannot see or submit the previous account draft', async () => {
  const p = await portal({ loginAccount: { user: 'staff-b', name: 'Staff B', isAdmin: true } });
  try {
    await selectSymphonyPartTwo(p);
    p.input('R1', '99');
    await p.click('#logoutBtn');
    await p.signIn();
    assert.equal(p.saves().length, 0);
    assert.equal(p.win.document.querySelector('[data-roll="R1"][data-subj="AI"]').value, '10');
    assert.equal(JSON.parse(p.win.localStorage.getItem(draftKey)).marks.R1.AI, '99');
  } finally { p.close(); }
});

test('save acknowledgement keeps newer edits dirty and saves normalized values once', async () => {
  let finishSave;
  const p = await portal({ fetch: request => {
    if (request.body?.updates) return new Promise(resolve => { finishSave = resolve; });
  } });
  try {
    await p.click('[data-marks="50"]');
    p.input('R1', '25'); // normalized to 50/100
    const toggle = p.win.document.querySelector('#converterToggle');
    toggle.checked = true;
    toggle.dispatchEvent(new p.win.Event('change'));
    await p.click('#saveBtn');
    assert.equal(p.saves()[0].body.updates[0].marks.AI, '50');
    p.input('R1', '60'); // already a /100 mark with conversion display enabled
    finishSave(response(200, { success: true, count: 1 }));
    await settle();
    assert.equal(JSON.parse(p.win.localStorage.getItem(draftKey)).marks.R1.AI, '60');
    assert.ok(p.win.document.querySelector('[data-roll="R1"][data-subj="AI"]').classList.contains('changed'));
    await p.click('#saveBtn');
    assert.equal(p.saves()[1].body.updates[0].marks.AI, '60');
    finishSave(response(200, { success: true, count: 1 }));
    await settle();
    assert.equal(p.win.localStorage.getItem(draftKey), null);
  } finally { p.close(); }
});

test('a partial success leaves the draft and prevents changing gradebooks', async () => {
  const p = await portal({ fetch: request => request.body?.updates ? response(200, { success: true, count: 0 }) : undefined });
  try {
    await selectSymphonyPartTwo(p);
    p.input('R1', '18');
    await p.click('[data-stream="X Harmony"]');
    assert.ok(p.win.localStorage.getItem(draftKey));
    assert.match(p.win.document.querySelector('#tableTitle').textContent, /X Symphony/);
  } finally { p.close(); }
});
