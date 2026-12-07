const test = require('node:test');
const assert = require('node:assert/strict');
const authToken = require('../lib/authToken');
const accounts = require('../lib/teacherAccounts');
const authHandler = require('../api/teacher/auth');

test('staff tokens reject expired, tampered and nonfinite expiry values', () => {
  const valid = authToken.sign(Date.now() + 60000, 'test@example.com');
  assert.deepEqual(authToken.verify(valid), { valid: true, user: 'test@example.com' });
  assert.equal(authToken.verify(authToken.sign(Date.now() - 1, 'test@example.com')), false);
  assert.equal(authToken.verify(authToken.sign(NaN, 'test@example.com')), false);
  assert.equal(authToken.verify(authToken.sign(Infinity, 'test@example.com')), false);
  const raw = Buffer.from(valid, 'base64').toString('utf8').replace('test@example.com', 'other@example.com');
  assert.equal(authToken.verify(Buffer.from(raw).toString('base64')), false);
});

test('password change verifies and updates the authenticated username', async () => {
  const verify = accounts.verifyTeacherLogin;
  const update = accounts.updateTeacherPassword;
  const calls = [];
  accounts.verifyTeacherLogin = (user, pass) => { calls.push(['verify', user, pass]); return { ok: true }; };
  accounts.updateTeacherPassword = (user, pass) => { calls.push(['update', user, pass]); return true; };
  try {
    const req = {
      method: 'POST', query: { action: 'change-password' }, url: '/api/teacher/change-password',
      headers: { authorization: 'Bearer ' + authToken.sign(Date.now() + 60000, 'test@example.com') },
      body: { currentPassword: 'old-test-password', newPassword: 'new-test-password' }
    };
    const res = { status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
    await authHandler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.deepEqual(calls, [['verify', 'test@example.com', 'old-test-password'], ['update', 'test@example.com', 'new-test-password']]);
  } finally {
    accounts.verifyTeacherLogin = verify;
    accounts.updateTeacherPassword = update;
  }
});
