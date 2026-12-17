/**
 * Meta AI Auto Task — Background Service Worker (Manifest V3)
 *
 * Orchestrates the bulk email automation pipeline:
 *  1. Reads pre-created bulk emails from storage (NEVER auto-generates random emails)
 *  2. Drives Meta AI / Muse flow via content.js step commands + retry/timeout guard
 *  3. Polls tempmail.plus API endpoints (per plus.txt) for exact 8-digit OTP (\b\d{8}\b)
 *  4. Sets account password, adds country-matched phone, configures TOTP 2FA (RFC 6238),
 *     and deletes the email address with security password re-entry
 *  5. Logs every action in real time and saves completed records for XLSX export
 */

'use strict';

// ============================================================================
// Constants & Country Presets
// ============================================================================

const ENTRY_URLS = [
  'https://muse.ai/#weblink',
  'https://www.meta.ai/',
  'https://auth.meta.com/'
];

const ACCOUNT_CENTER_URLS = {
  twoFactor: 'https://accountscenter.meta.com/password_and_security/two_factor',
  loginAndSecurity: 'https://accountscenter.meta.com/password_and_security',
  contactPoints: 'https://accountscenter.meta.com/youraccount/contact_points/'
};

function isMetaQuestUrl(url = '') {
  const u = String(url).toLowerCase();
  return (
    u.includes('auth.meta.com/language') ||
    u.includes('meta.com/quest') ||
    u.includes('metaquest') ||
    /^https:\/\/auth\.meta\.com\/?(\?|$|#)/i.test(u)
  );
}

const TEMPMAIL_ENDPOINTS = {
  listPrimary: (email, epin = '') =>
    `https://tempmail.plus/api/mails/?email=${encodeURIComponent(email)}&limit=20&epin=${encodeURIComponent(epin)}`,
  detailPrimary: (mailId, email, epin = '') =>
    `https://tempmail.plus/api/mails/${encodeURIComponent(mailId)}?email=${encodeURIComponent(email)}&epin=${encodeURIComponent(epin)}`,
  listFallback: (email) =>
    `https://tempmail.plus/en/?action=getMessages&email=${encodeURIComponent(email)}`,
  detailFallbackA: (mailId, email) =>
    `https://tempmail.plus/en/?action=getMessage&id=${encodeURIComponent(mailId)}&email=${encodeURIComponent(email)}`,
  detailFallbackB: (mailId, email) =>
    `https://tempmail.plus/en/?action=readMessage&id=${encodeURIComponent(mailId)}&email=${encodeURIComponent(email)}`
};

const COUNTRY_CONFIG = {
  US: {
    code: 'US',
    name: 'United States',
    dialCode: '+1',
    searchTerms: ['United States (+1)', 'United States', '+1']
  },
  CA: {
    code: 'CA',
    name: 'Canada',
    dialCode: '+1',
    searchTerms: ['Canada (+1)', 'Canada', '+1']
  },
  BD: {
    code: 'BD',
    name: 'Bangladesh',
    dialCode: '+880',
    searchTerms: ['Bangladesh (+880)', 'Bangladesh', '+880']
  },
  JP: {
    code: 'JP',
    name: 'Japan',
    dialCode: '+81',
    searchTerms: ['Japan (+81)', 'Japan', '+81']
  }
};

const DEFAULT_STATE = {
  accountPassword: '',
  country: 'US',
  bulkEmailsRaw: '',
  epin: '',
  deviceName: 'OJANTHA',
  isRunning: false,
  shouldStop: false,
  currentStep: 'idle',
  completedCount: 0,
  logs: [],
  vaultRecords: [],
  activeTabId: null
};

let runLoopActive = false;

// ============================================================================
// Storage & Logging Utilities
// ============================================================================

async function getState() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STATE));
  return { ...DEFAULT_STATE, ...stored };
}

async function setState(patch) {
  await chrome.storage.local.set(patch);
}

function formatLogTime(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function appendLog(message, level = 'info') {
  const state = await getState();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: formatLogTime(),
    level,
    message: String(message)
  };
  const nextLogs = [...(state.logs || []), entry].slice(-250);
  await setState({ logs: nextLogs });
  try {
    chrome.runtime.sendMessage({ type: 'LOG_APPENDED', entry }).catch(() => {});
  } catch {
    // Popup might be closed
  }
}

async function updateStep(step) {
  await setState({ currentStep: step });
  try {
    chrome.runtime.sendMessage({ type: 'STEP_UPDATED', step }).catch(() => {});
  } catch {
    // Popup might be closed
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkShouldStop() {
  const { shouldStop, isRunning } = await getState();
  if (shouldStop || !isRunning) {
    throw new Error('STOP_REQUESTED');
  }
}

// ============================================================================
// Bulk Input Parser (Zero Auto-Generation)
// ============================================================================

/**
 * Parses bulk lines provided by the user in popup.
 * Supports:
 *   user@mailto.plus
 *   user@mailto.plus|01712345678
 *   user@mailto.plus,01712345678
 *   user@mailto.plus:01712345678
 * Never creates or invents random email addresses.
 */
function parseBulkEntries(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return [];
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const entries = [];
  const seen = new Set();

  for (const line of lines) {
    const parts = line.split(/[|,\t;:]+/).map((p) => p.trim()).filter(Boolean);
    const email = (parts[0] || '').toLowerCase();
    const customPhone = parts[1] ? parts[1].replace(/[^\d+]/g, '') : '';

    if (!emailRegex.test(email)) {
      continue;
    }
    if (seen.has(email)) {
      continue;
    }
    seen.add(email);
    entries.push({ email, customPhone });
  }

  return entries;
}

/**
 * Builds a realistic country-valid local phone number when user did not supply
 * an explicit phone per line.
 */
function formatPhoneForCountry(countryCode, customPhone = '') {
  const cfg = COUNTRY_CONFIG[countryCode] || COUNTRY_CONFIG.US;
  if (customPhone) {
    return {
      country: cfg.code,
      countryName: cfg.name,
      dialCode: cfg.dialCode,
      localNumber: customPhone.replace(/^\+?/, ''),
      fullNumber: customPhone.startsWith('+') ? customPhone : `${cfg.dialCode}${customPhone.replace(/^0+/, '')}`
    };
  }

  const randDigits = (len) => {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += Math.floor(Math.random() * 10);
    }
    return out;
  };

  let localNumber = '';
  if (cfg.code === 'BD') {
    const prefixes = ['013', '014', '015', '016', '017', '018', '019'];
    const p = prefixes[Math.floor(Math.random() * prefixes.length)];
    localNumber = `${p}${randDigits(8)}`; // 11 digits, e.g. 01623456512
  } else if (cfg.code === 'US') {
    const areaCodes = ['310', '415', '646', '312', '404', '206', '512'];
    const area = areaCodes[Math.floor(Math.random() * areaCodes.length)];
    localNumber = `${area}555${randDigits(4)}`;
  } else if (cfg.code === 'CA') {
    const areaCodes = ['416', '647', '514', '604', '403', '587'];
    const area = areaCodes[Math.floor(Math.random() * areaCodes.length)];
    localNumber = `${area}555${randDigits(4)}`;
  } else if (cfg.code === 'JP') {
    const prefixes = ['070', '080', '090'];
    const p = prefixes[Math.floor(Math.random() * prefixes.length)];
    localNumber = `${p}${randDigits(8)}`;
  } else {
    localNumber = `555${randDigits(7)}`;
  }

  return {
    country: cfg.code,
    countryName: cfg.name,
    dialCode: cfg.dialCode,
    localNumber,
    fullNumber: `${cfg.dialCode}${localNumber.replace(/^0+/, '')}`
  };
}

// ============================================================================
// TempMail.plus API Client & Strict 8-Digit OTP Extractor
// ============================================================================

function stripHtmlToText(html) {
  if (!html || typeof html !== 'string') return '';
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts exact 8-digit confirmation OTP (\b\d{8}\b) from email subject/body.
 */
function extractEightDigitOtp(subject = '', textBody = '', htmlBody = '') {
  const combinedText = [
    subject || '',
    textBody || '',
    stripHtmlToText(htmlBody || '')
  ].join('\n');

  // 1. High-confidence contextual match (like video: "Confirmation code 65127766")
  const contextualPatterns = [
    /confirmation\s*code[^0-9]{0,30}(\b\d{8}\b)/i,
    /password\s*reset[^0-9]{0,60}(\b\d{8}\b)/i,
    /enter\s*(?:the\s*)?(?:following\s*)?(?:confirmation\s*)?code[^0-9]{0,30}(\b\d{8}\b)/i,
    /code[^0-9]{0,20}(\b\d{8}\b)/i
  ];

  for (const regex of contextualPatterns) {
    const match = combinedText.match(regex);
    if (match && match[1]) {
      return match[1];
    }
  }

  // 2. General strict 8-digit fallback (ignoring obvious YYYYMMDD dates)
  const allMatches = combinedText.match(/\b\d{8}\b/g) || [];
  for (const candidate of allMatches) {
    if (/^(19|20)\d{6}$/.test(candidate)) {
      continue;
    }
    return candidate;
  }

  return null;
}

async function fetchJsonSafe(url) {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json, text/plain, */*',
      'X-Requested-With': 'XMLHttpRequest'
    },
    cache: 'no-store'
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }

  const rawText = await response.text();
  try {
    return JSON.parse(rawText);
  } catch {
    return { rawHtml: rawText };
  }
}

async function listTempMailInbox(email, epin = '') {
  // Primary JSON API endpoint from plus.txt
  try {
    const data = await fetchJsonSafe(TEMPMAIL_ENDPOINTS.listPrimary(email, epin));
    if (data && Array.isArray(data.mail_list)) {
      return data.mail_list;
    }
    if (Array.isArray(data)) {
      return data;
    }
  } catch (err) {
    await appendLog(`Primary inbox endpoint error: ${err.message}`, 'warn');
  }

  // Fallback endpoint from plus.txt
  try {
    const fb = await fetchJsonSafe(TEMPMAIL_ENDPOINTS.listFallback(email));
    if (fb && Array.isArray(fb.mail_list)) {
      return fb.mail_list;
    }
    if (Array.isArray(fb)) {
      return fb;
    }
  } catch {
    // Ignore fallback failure
  }

  return [];
}

async function readTempMailMessage(mailId, email, epin = '') {
  const endpoints = [
    TEMPMAIL_ENDPOINTS.detailPrimary(mailId, email, epin),
    TEMPMAIL_ENDPOINTS.detailFallbackA(mailId, email),
    TEMPMAIL_ENDPOINTS.detailFallbackB(mailId, email)
  ];

  for (const url of endpoints) {
    try {
      const data = await fetchJsonSafe(url);
      if (data && (data.text || data.html || data.subject || data.rawHtml)) {
        return data;
      }
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

function isRelevantMetaEmail(mailMeta) {
  const from = `${mailMeta.from_mail || ''} ${mailMeta.from_name || ''} ${mailMeta.from || ''}`.toLowerCase();
  const subject = `${mailMeta.subject || ''}`.toLowerCase();
  return (
    from.includes('meta') ||
    subject.includes('password reset') ||
    subject.includes('confirmation') ||
    subject.includes('security') ||
    subject.includes('code')
  );
}

async function snapshotSeenMailIds(email, epin = '') {
  const list = await listTempMailInbox(email, epin);
  return new Set(list.map((m) => String(m.mail_id ?? m.id ?? '')));
}

async function pollTempMailFor8DigitOtp(email, seenIds = new Set(), epin = '', timeoutMs = 65000) {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (Date.now() < deadline) {
    await checkShouldStop();
    attempt += 1;

    const mails = await listTempMailInbox(email, epin);
    // Prefer unseen mails first, newest first
    const unseen = mails.filter((m) => !seenIds.has(String(m.mail_id ?? m.id ?? '')));
    const ordered = [...unseen, ...mails.filter((m) => !unseen.includes(m))];

    // Sort Meta-relevant emails to top
    ordered.sort((a, b) => Number(isRelevantMetaEmail(b)) - Number(isRelevantMetaEmail(a)));

    for (const item of ordered) {
      const mailId = String(item.mail_id ?? item.id ?? '');
      if (!mailId) continue;

      // Skip already-seen non-Meta mail unless it's brand new
      const isNew = !seenIds.has(mailId);
      if (!isNew && !isRelevantMetaEmail(item)) continue;

      // Try extracting from preview/subject first, then full message API
      const detail = await readTempMailMessage(mailId, email, epin);
      const subject = detail?.subject || item.subject || '';
      const textBody = detail?.text || detail?.body || item.text || '';
      const htmlBody = detail?.html || detail?.rawHtml || item.html || '';

      const otp = extractEightDigitOtp(subject, textBody, htmlBody);
      if (otp) {
        if (!isNew && unseen.length === 0) {
          // If no unseen messages arrived yet, keep polling a bit on early attempts
          if (attempt < 4) continue;
        }
        return { otp, mailId, subject };
      }
    }

    await appendLog(`Waiting for 8-digit OTP at ${email} (poll #${attempt})...`, 'info');
    await sleep(2500);
  }

  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for 8-digit OTP at ${email}`);
}

// ============================================================================
// RFC 6238 TOTP Generator (HMAC-SHA1 via Web Crypto)
// ============================================================================

function base32ToBytes(base32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = String(base32 || '')
    .toUpperCase()
    .replace(/[\s\-=]+/g, '');

  let bits = '';
  for (const char of cleaned) {
    const val = alphabet.indexOf(char);
    if (val === -1) {
      throw new Error(`Invalid Base32 character in TOTP secret: "${char}"`);
    }
    bits += val.toString(2).padStart(5, '0');
  }

  const bytes = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  }
  return bytes;
}

async function generateTotpCode(base32Secret, waitFreshWindow = true) {
  if (waitFreshWindow) {
    const secInWindow = Math.floor(Date.now() / 1000) % 30;
    const remaining = 30 - secInWindow;
    if (remaining <= 4) {
      await appendLog(`TOTP window expiring in ${remaining}s; waiting for fresh code...`, 'info');
      await sleep((remaining + 1) * 1000);
    }
  }

  const keyBytes = base32ToBytes(base32Secret);
  const epochSeconds = Math.floor(Date.now() / 1000);
  let counter = Math.floor(epochSeconds / 30);

  const counterBuf = new ArrayBuffer(8);
  const view = new DataView(counterBuf);
  for (let i = 7; i >= 0; i -= 1) {
    view.setUint8(i, counter & 0xff);
    counter = Math.floor(counter / 256);
  }

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: { name: 'SHA-1' } },
    false,
    ['sign']
  );

  const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, counterBuf));
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(binary % 1000000).padStart(6, '0');
}

// ============================================================================
// Tab Management & Content Script RPC
// ============================================================================

async function clearMetaSessionCookies() {
  if (!chrome.cookies) return;
  try {
    const domains = ['muse.ai', 'meta.ai', 'meta.com'];
    for (const domain of domains) {
      const cookies = await chrome.cookies.getAll({ domain });
      for (const c of cookies) {
        const protocol = c.secure ? 'https:' : 'http:';
        const host = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
        const url = `${protocol}//${host}${c.path || '/'}`;
        await chrome.cookies.remove({ url, name: c.name }).catch(() => {});
      }
    }
  } catch (err) {
    await appendLog(`Cookie cleanup warning: ${err.message}`, 'warn');
  }
}

async function getOrCreateWorkTab() {
  const state = await getState();
  if (state.activeTabId) {
    try {
      const existing = await chrome.tabs.get(state.activeTabId);
      if (existing && existing.id) {
        return existing;
      }
    } catch {
      // Tab closed
    }
  }

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && activeTab.url && /(muse\.ai|meta\.(ai|com))/i.test(activeTab.url)) {
    await setState({ activeTabId: activeTab.id });
    return activeTab;
  }

  const tab = await chrome.tabs.create({ url: ENTRY_URLS[0], active: true });
  await setState({ activeTabId: tab.id });
  await waitForTabLoad(tab.id, 25000);
  return tab;
}

async function navigateTab(tabId, url) {
  await chrome.tabs.update(tabId, { url, active: true });
  await waitForTabLoad(tabId, 25000);
}

function waitForTabLoad(tabId, timeoutMs = 25000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }, timeoutMs);

    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        if (!done) {
          done = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then((t) => {
      if (t && t.status === 'complete' && !done) {
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }).catch(() => {});
  });
}

async function ensureContentScript(tabId) {
  try {
    const ping = await chrome.tabs.sendMessage(tabId, { action: 'PING' });
    if (ping && ping.ok) return true;
  } catch {
    // Inject manually if page was loaded before extension install/reload
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ['content.js']
      });
      await sleep(300);
      return true;
    } catch {
      return false;
    }
  }
  return true;
}

async function sendTabStep(tabId, action, payload = {}, timeoutMs = 45000, pollMs = 300, recoveryUrl = '') {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;

  while (Date.now() < deadline) {
    await checkShouldStop();

    // Guard: if browser drifted into Meta Quest / auth.meta.com/language, bounce back immediately
    if (recoveryUrl) {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab && tab.url && isMetaQuestUrl(tab.url)) {
          await appendLog(`Blocked Meta Quest URL (${tab.url}) -> redirecting back to ${recoveryUrl}`, 'warn');
          await navigateTab(tabId, recoveryUrl);
          await sleep(400);
          continue;
        }
      } catch {
        // Ignore tab query transient error
      }
    }

    await ensureContentScript(tabId);

    try {
      const response = await chrome.tabs.sendMessage(tabId, {
        action,
        payload
      });

      if (!response) {
        lastError = new Error('No response from content script');
      } else if (response.ok) {
        return response;
      } else if (response.redirectTo) {
        const target = recoveryUrl || response.redirectTo;
        await appendLog(`Detected Meta Quest page -> redirecting to ${target}`, 'warn');
        await navigateTab(tabId, target);
        await sleep(400);
        continue;
      } else if (response.fatal) {
        throw new Error(response.error || `Fatal error on ${action}`);
      } else {
        lastError = new Error(response.error || `Retrying ${action}`);
      }
    } catch (err) {
      if (err.message === 'STOP_REQUESTED') throw err;
      if (err.message && err.message.startsWith('FATAL:')) throw err;
      lastError = err;
    }

    await sleep(pollMs);
  }

  throw lastError || new Error(`Step "${action}" timed out after ${Math.round(timeoutMs / 1000)}s`);
}

// ============================================================================
// Full Account Automation Pipeline (Matches Video Flow)
// ============================================================================

async function runSingleAccount(tabId, entry, index, total, state) {
  const { email, customPhone } = entry;
  const password = state.accountPassword;
  const phoneInfo = formatPhoneForCountry(state.country, customPhone);
  const deviceName = state.deviceName || 'OJANTHA';

  const record = {
    email,
    password,
    country: `${phoneInfo.countryName} (${phoneInfo.dialCode})`,
    dialCode: phoneInfo.dialCode,
    phone: phoneInfo.fullNumber,
    twoFactorStatus: 'Pending',
    twoFactorSecret: '',
    deviceName,
    emailDeletedStatus: 'No',
    status: 'Running',
    error: '',
    timestamp: new Date().toISOString()
  };

  await appendLog(`--- [${index + 1}/${total}] Starting ${email} (${phoneInfo.country} ${phoneInfo.dialCode}) ---`, 'info');

  // Snapshot existing messages before requesting OTP
  const seenMailIds = await snapshotSeenMailIds(email, state.epin).catch(() => new Set());

  // 1. Navigate to fresh Meta AI / Muse login
  await updateStep(`(${index + 1}/${total}) Opening login`);
  await clearMetaSessionCookies();
  await navigateTab(tabId, ENTRY_URLS[0]);
  await sleep(1200);

  // 2. Enter email on "Log in or create an account" -> Continue
  await updateStep(`(${index + 1}/${total}) Submitting email`);
  await appendLog(`Entering email: ${email}`, 'info');
  await sendTabStep(tabId, 'STEP_SUBMIT_EMAIL', { email }, 35000);

  // 3. Handle "Enter your code to sign up" -> "Try another way" -> "Get code via email" -> "Continue"
  await updateStep(`(${index + 1}/${total}) Try another way`);
  await appendLog('Clicking "Try another way" & choosing "Get code via email"...', 'info');
  await sendTabStep(tabId, 'STEP_TRY_ANOTHER_WAY', { email }, 35000);

  // 4. Poll tempmail.plus API for 8-digit OTP & submit on "Confirm your account"
  await updateStep(`(${index + 1}/${total}) Polling 8-digit OTP`);
  const { otp, subject } = await pollTempMailFor8DigitOtp(email, seenMailIds, state.epin, 65000);
  await appendLog(`Received 8-digit OTP: ${otp} (${subject || 'Meta'})`, 'success');

  await updateStep(`(${index + 1}/${total}) Confirming OTP`);
  await sendTabStep(tabId, 'STEP_SUBMIT_OTP', { otp }, 30000);

  // 5. "Create a new password" -> Enter Account Password -> Reset password -> Wait for "Join the waitlist"
  await updateStep(`(${index + 1}/${total}) Setting password`);
  await appendLog('Setting new account password...', 'info');
  await sendTabStep(tabId, 'STEP_SET_PASSWORD', { password }, 35000, 250);

  await updateStep(`(${index + 1}/${total}) Detecting waitlist`);
  await sendTabStep(tabId, 'STEP_WAIT_WAITLIST', {}, 25000, 200);
  await appendLog('Waitlist detected -> opening 2FA URL within 1s...', 'info');
  await sleep(300);

  // 6. Immediately open 2FA URL -> Fast click "Get started" -> "SMS or WhatsApp" -> enter phone number -> Next
  await updateStep(`(${index + 1}/${total}) 2FA SMS phone prime`);
  await navigateTab(tabId, ACCOUNT_CENTER_URLS.twoFactor);
  await appendLog(`Priming ${phoneInfo.country} phone (${phoneInfo.localNumber}) via SMS or WhatsApp...`, 'info');
  await sendTabStep(tabId, 'STEP_2FA_PRIME_SMS_PHONE', {
    countryCode: phoneInfo.country,
    countryName: phoneInfo.countryName,
    dialCode: phoneInfo.dialCode,
    searchTerms: COUNTRY_CONFIG[phoneInfo.country]?.searchTerms || [phoneInfo.countryName, phoneInfo.dialCode],
    localNumber: phoneInfo.localNumber
  }, 45000, 250, ACCOUNT_CENTER_URLS.twoFactor);

  // 7. Within 1s -> Open Contact points URL -> Add new contact info -> Add mobile number (same 2FA phone)
  await sleep(350);
  await updateStep(`(${index + 1}/${total}) Adding ${phoneInfo.country} phone`);
  await appendLog(`Opening Contact info (${ACCOUNT_CENTER_URLS.contactPoints}) to add phone...`, 'info');
  await navigateTab(tabId, ACCOUNT_CENTER_URLS.contactPoints);
  await sendTabStep(tabId, 'STEP_ADD_PHONE_NUMBER', {
    countryCode: phoneInfo.country,
    countryName: phoneInfo.countryName,
    dialCode: phoneInfo.dialCode,
    searchTerms: COUNTRY_CONFIG[phoneInfo.country]?.searchTerms || [phoneInfo.countryName, phoneInfo.dialCode],
    localNumber: phoneInfo.localNumber
  }, 45000, 250, ACCOUNT_CENTER_URLS.loginAndSecurity);

  // 8. Within 1s -> Open 2FA URL -> Authentication app -> Copy 2FA key -> Enter code -> OJANTHA -> 6-digit TOTP -> Done
  await sleep(350);
  await updateStep(`(${index + 1}/${total}) Opening 2FA URL`);
  await appendLog(`Opening 2FA URL: ${ACCOUNT_CENTER_URLS.twoFactor}`, 'info');
  await navigateTab(tabId, ACCOUNT_CENTER_URLS.twoFactor);

  await updateStep(`(${index + 1}/${total}) Setting up 2FA`);
  await appendLog('Selecting Authentication app & copying 2FA secret key...', 'info');
  const keyResp = await sendTabStep(tabId, 'STEP_2FA_GET_SECRET', {}, 45000, 250, ACCOUNT_CENTER_URLS.twoFactor);
  const base32Secret = keyResp.secret;
  record.twoFactorSecret = base32Secret;
  await appendLog(`Copied 2FA Base32 key: ${base32Secret}`, 'success');

  const totpCode = await generateTotpCode(base32Secret, true);
  await appendLog(`Generated 6-digit TOTP: ${totpCode} (Device: ${deviceName})`, 'info');

  await sendTabStep(tabId, 'STEP_2FA_COMPLETE', {
    deviceName,
    totpCode
  }, 45000, 250, ACCOUNT_CENTER_URLS.twoFactor);
  record.twoFactorStatus = 'ON (Authenticator App)';
  await appendLog('Two-factor authentication set up & Done clicked!', 'success');

  // 9. Within 1s -> Open Contact points URL -> Delete email & auto-fill password when prompted
  await sleep(350);
  await updateStep(`(${index + 1}/${total}) Deleting email`);
  await appendLog(`Opening Contact info (${ACCOUNT_CENTER_URLS.contactPoints}) to delete ${email}...`, 'info');
  await navigateTab(tabId, ACCOUNT_CENTER_URLS.contactPoints);
  await sendTabStep(tabId, 'STEP_DELETE_EMAIL', {
    email,
    password
  }, 45000, 250, ACCOUNT_CENTER_URLS.loginAndSecurity);
  record.emailDeletedStatus = 'Deleted';
  record.status = 'Completed';
  record.timestamp = new Date().toISOString();

  await appendLog(`Completed ${email} | Phone: ${record.phone} | 2FA: ON | Email Deleted`, 'success');
  return record;
}

// ============================================================================
// Queue Runner
// ============================================================================

async function startAutomationQueue() {
  if (runLoopActive) {
    await appendLog('Automation queue is already running.', 'warn');
    return;
  }

  const state = await getState();
  if (!state.accountPassword) {
    await appendLog('Account Password is required before starting.', 'error');
    await setState({ isRunning: false, currentStep: 'error' });
    return;
  }

  const entries = parseBulkEntries(state.bulkEmailsRaw);
  if (entries.length === 0) {
    await appendLog('Bulk email list is empty. Paste pre-created emails (line by line) first.', 'error');
    await setState({ isRunning: false, currentStep: 'error' });
    return;
  }

  runLoopActive = true;
  await setState({ isRunning: true, shouldStop: false, currentStep: 'starting' });
  await appendLog(`Queue started with ${entries.length} bulk email(s). Country: ${state.country}`, 'info');

  try {
    const tab = await getOrCreateWorkTab();

    for (let i = 0; i < entries.length; i += 1) {
      await checkShouldStop();
      const latestState = await getState();
      const entry = entries[i];

      try {
        const resultRecord = await runSingleAccount(tab.id, entry, i, entries.length, latestState);
        const curr = await getState();
        const updatedVault = [...(curr.vaultRecords || []), resultRecord];
        await setState({
          vaultRecords: updatedVault,
          completedCount: updatedVault.filter((r) => r.status === 'Completed').length
        });
      } catch (err) {
        if (err.message === 'STOP_REQUESTED') {
          throw err;
        }
        await appendLog(`[ERROR] ${entry.email} failed: ${err.message}. Moving to next email...`, 'error');
        const curr = await getState();
        const phoneInfo = formatPhoneForCountry(curr.country, entry.customPhone);
        const failedRecord = {
          email: entry.email,
          password: curr.accountPassword,
          country: `${phoneInfo.countryName} (${phoneInfo.dialCode})`,
          dialCode: phoneInfo.dialCode,
          phone: phoneInfo.fullNumber,
          twoFactorStatus: 'Failed',
          twoFactorSecret: '',
          deviceName: curr.deviceName || 'OJANTHA',
          emailDeletedStatus: 'No',
          status: 'Failed',
          error: err.message,
          timestamp: new Date().toISOString()
        };
        await setState({
          vaultRecords: [...(curr.vaultRecords || []), failedRecord]
        });
      }
    }

    await updateStep('completed');
    await appendLog('All bulk emails processed.', 'success');
  } catch (err) {
    if (err.message === 'STOP_REQUESTED') {
      await updateStep('stopped');
      await appendLog('Automation stopped by user.', 'warn');
    } else {
      await updateStep('error');
      await appendLog(`Queue terminated with error: ${err.message}`, 'error');
    }
  } finally {
    runLoopActive = false;
    await setState({ isRunning: false, shouldStop: false });
  }
}

// ============================================================================
// Message Listeners (Popup <-> Background)
// ============================================================================

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === 'START_TASK') {
    startAutomationQueue();
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === 'STOP_TASK') {
    setState({ shouldStop: true, isRunning: false, currentStep: 'stopping' }).then(() => {
      appendLog('Stop signal sent. Halting current task...', 'warn');
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'GET_STATE') {
    getState().then((state) => sendResponse({ ok: true, state }));
    return true;
  }

  if (message.type === 'TEST_TEMPMAIL') {
    listTempMailInbox(message.email, message.epin || '').then(
      (mails) => sendResponse({ ok: true, mails }),
      (err) => sendResponse({ ok: false, error: err.message })
    );
    return true;
  }

  return false;
});
