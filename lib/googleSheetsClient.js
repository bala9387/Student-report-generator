const crypto = require('crypto');
const { google } = require('googleapis');

function configurationError(message, code = 'SHEETS_AUTH_ERROR') {
  const error = new Error(message);
  error.code = code;
  error.statusCode = 503;
  return error;
}

function normalizePrivateKey(raw) {
  let key = String(raw || '').trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1);
  }
  // Hosting dashboards can store PEM newlines as literal escape sequences.
  key = key.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\r\n/g, '\n');
  return key;
}

function readCredentials(env) {
  const email = String(env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim().replace(/^["']|["']$/g, '');
  const key = normalizePrivateKey(env.GOOGLE_PRIVATE_KEY);
  if (!email || !key) {
    throw configurationError('Google Sheets saving is not configured. Set GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY in the hosting environment, then redeploy.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw configurationError('GOOGLE_SERVICE_ACCOUNT_EMAIL is invalid. Use the client_email from the active Google service account JSON key.');
  }
  try {
    const parsed = crypto.createPrivateKey(key);
    if (parsed.asymmetricKeyType !== 'rsa') throw new Error('RSA key required');
  } catch (_) {
    throw configurationError('GOOGLE_PRIVATE_KEY is invalid. Copy the complete private_key from the same service account JSON key, including BEGIN and END PRIVATE KEY lines.');
  }
  return { email, key };
}

function explainGoogleSheetsError(error) {
  const message = String(error && error.message || '');
  const status = Number(error && (error.code || error.status || (error.response && error.response.status)));
  if (/account not found|account.*disabled|account.*deleted/i.test(message)) {
    return configurationError('Google Sheets authentication failed: the configured service account is missing or disabled. Configure an active GOOGLE_SERVICE_ACCOUNT_EMAIL and its matching GOOGLE_PRIVATE_KEY in the hosting environment, share the grade spreadsheet with that account as Editor, then redeploy.');
  }
  if (/invalid_grant|invalid.*signature|invalid_client|unauthorized_client/i.test(message) || status === 401) {
    return configurationError('Google Sheets authentication failed. Replace GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY with a matching, active service account JSON key in the hosting environment, then redeploy.');
  }
  if (status === 403 || /permission.denied|does not have permission/i.test(message)) {
    return configurationError('Google Sheets access was denied. Enable the Google Sheets API for the service account project and share this grade spreadsheet with GOOGLE_SERVICE_ACCOUNT_EMAIL as Editor.', 'SHEETS_PERMISSION_ERROR');
  }
  return configurationError('Could not connect to Google Sheets. Your marks have not been confirmed saved; retry when the connection is available.', 'SHEETS_UNAVAILABLE');
}

async function getSheetsClient({ env = process.env, googleApi = google } = {}) {
  const { email, key } = readCredentials(env);
  try {
    const auth = new googleApi.auth.JWT({
      email,
      key,
      scopes: ['https://www.googleapis.com/auth/spreadsheets']
    });
    await auth.authorize();
    return googleApi.sheets({ version: 'v4', auth });
  } catch (error) {
    throw explainGoogleSheetsError(error);
  }
}

module.exports = { getSheetsClient, normalizePrivateKey, readCredentials, explainGoogleSheetsError };
