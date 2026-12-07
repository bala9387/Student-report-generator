const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { getSheetsClient, normalizePrivateKey, explainGoogleSheetsError } = require('../lib/googleSheetsClient');

// Generated for this test process only; no real service account is used.
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const credentials = { GOOGLE_SERVICE_ACCOUNT_EMAIL: 'test@example.iam.gserviceaccount.com', GOOGLE_PRIVATE_KEY: pem };

function fakeGoogle(failure) {
  const calls = [];
  const client = { testClient: true };
  return {
    calls,
    client,
    auth: { JWT: class {
      constructor(options) { calls.push(options); }
      async authorize() { if (failure) throw failure; }
    } },
    sheets(options) { assert.equal(options.version, 'v4'); return client; }
  };
}

test('configured service account authorizes and returns a Sheets client', async () => {
  const googleApi = fakeGoogle();
  assert.equal(await getSheetsClient({ env: credentials, googleApi }), googleApi.client);
  assert.equal(googleApi.calls.length, 1);
  assert.equal(googleApi.calls[0].email, credentials.GOOGLE_SERVICE_ACCOUNT_EMAIL);
  assert.equal(googleApi.calls[0].key.trim(), pem.trim());
  assert.deepEqual(googleApi.calls[0].scopes, ['https://www.googleapis.com/auth/spreadsheets']);
});

test('quoted PEM and dashboard escaped newlines remain usable', async () => {
  const googleApi = fakeGoogle();
  const escaped = '"' + pem.replace(/\n/g, '\\n') + '"';
  await getSheetsClient({ env: { ...credentials, GOOGLE_PRIVATE_KEY: escaped }, googleApi });
  assert.equal(googleApi.calls[0].key.trim(), pem.trim());
  assert.equal(normalizePrivateKey(pem.replace(/\n/g, '\r\n')).trim(), pem.trim());
});

test('missing or malformed credentials fail without contacting Google or falling back', async () => {
  for (const env of [{}, { ...credentials, GOOGLE_PRIVATE_KEY: '' }, { ...credentials, GOOGLE_SERVICE_ACCOUNT_EMAIL: 'invalid' }, { ...credentials, GOOGLE_PRIVATE_KEY: 'invalid' }]) {
    const googleApi = fakeGoogle();
    await assert.rejects(getSheetsClient({ env, googleApi }), error => {
      assert.equal(error.code, 'SHEETS_AUTH_ERROR');
      assert.equal(error.statusCode, 503);
      assert.match(error.message, /GOOGLE_/);
      return true;
    });
    assert.equal(googleApi.calls.length, 0);
  }
});

test('deleted service account returns an actionable storage error and never retries another identity', async () => {
  const googleApi = fakeGoogle(new Error('invalid_grant: Invalid grant: account not found'));
  await assert.rejects(getSheetsClient({ env: credentials, googleApi }), error => {
    assert.equal(error.code, 'SHEETS_AUTH_ERROR');
    assert.equal(error.statusCode, 503);
    assert.match(error.message, /missing or disabled/);
    assert.match(error.message, /Editor/);
    assert.ok(!error.message.includes(pem));
    return true;
  });
  assert.equal(googleApi.calls.length, 1);
});

test('invalid signature, permissions and connection failures have distinct storage errors', async () => {
  assert.equal(explainGoogleSheetsError(new Error('invalid_grant: Invalid JWT Signature.')).code, 'SHEETS_AUTH_ERROR');
  const denied = explainGoogleSheetsError({ code: 403, message: 'The caller does not have permission' });
  assert.equal(denied.code, 'SHEETS_PERMISSION_ERROR');
  assert.match(denied.message, /Editor/);
  assert.equal(explainGoogleSheetsError(new Error('ETIMEDOUT')).code, 'SHEETS_UNAVAILABLE');
});
