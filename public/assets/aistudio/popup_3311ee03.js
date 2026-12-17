/**
 * Meta AI Auto Task — Popup Controller
 *
 * Manages:
 *  - Password setup / change (#auth-screen <-> #main-screen)
 *  - Bulk email line-by-line input (never auto-generated)
 *  - 2FA country selection sync (#country-select <-> #main-country-select)
 *  - Start / Stop commands to background service worker
 *  - Real-time live log rendering, task counter, and step display
 *  - Vault panel + XLSX export (xlsx.js) + modal-confirmed record deletion
 */

(() => {
  'use strict';

  const els = {
    headerStatus: document.getElementById('header-status'),

    authScreen: document.getElementById('auth-screen'),
    authSuccessPanel: document.getElementById('auth-success-panel'),
    authSuccessCount: document.getElementById('auth-success-count'),
    authSuccessDownloadBtn: document.getElementById('auth-success-download-btn'),
    authSuccessDeleteBtn: document.getElementById('auth-success-delete-btn'),
    authShowFormBtn: document.getElementById('auth-show-form-btn'),
    authFormFields: document.getElementById('auth-form-fields'),
    passwordInput: document.getElementById('password-input'),
    countrySelect: document.getElementById('country-select'),
    authBulkEmailsInput: document.getElementById('auth-bulk-emails-input'),
    authEmailCount: document.getElementById('auth-email-count'),
    authStartBtn: document.getElementById('auth-start-btn'),

    mainScreen: document.getElementById('main-screen'),
    taskCount: document.getElementById('task-count'),
    currentStep: document.getElementById('current-step'),
    mainSuccessPanel: document.getElementById('main-success-panel'),
    mainSuccessCount: document.getElementById('main-success-count'),
    mainSuccessDownloadBtn: document.getElementById('main-success-download-btn'),
    mainSuccessDeleteBtn: document.getElementById('main-success-delete-btn'),
    mainShowRunBtn: document.getElementById('main-show-run-btn'),
    mainRunFields: document.getElementById('main-run-fields'),
    mainCountrySelect: document.getElementById('main-country-select'),
    bulkEmailsInput: document.getElementById('bulk-emails-input'),
    mainEmailCount: document.getElementById('main-email-count'),
    startBtn: document.getElementById('start-btn'),
    stopBtn: document.getElementById('stop-btn'),
    logArea: document.getElementById('log-area'),
    downloadBtn: document.getElementById('download-credentials-btn'),
    deleteBtn: document.getElementById('delete-credentials-btn'),
    changePasswordBtn: document.getElementById('change-password-btn'),

    modalOverlay: document.getElementById('modal-overlay'),
    modalTitle: document.getElementById('modal-title'),
    modalMessage: document.getElementById('modal-message'),
    modalCancelBtn: document.getElementById('modal-cancel-btn'),
    modalConfirmBtn: document.getElementById('modal-confirm-btn')
  };

  let modalConfirmHandler = null;
  let forceShowAuthForm = false;
  let forceShowMainRunFields = true;

  // ==========================================================================
  // Helpers
  // ==========================================================================

  function countValidEmails(raw) {
    if (!raw) return 0;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const seen = new Set();
    for (const line of raw.split(/\r?\n/)) {
      const cleaned = line.trim();
      if (!cleaned) continue;
      const email = cleaned.split(/[|,\t;:]+/)[0].trim().toLowerCase();
      if (emailRegex.test(email)) {
        seen.add(email);
      }
    }
    return seen.size;
  }

  function updateEmailCounters(raw) {
    const count = countValidEmails(raw);
    const label = `${count} loaded`;
    if (els.authEmailCount) els.authEmailCount.textContent = label;
    if (els.mainEmailCount) els.mainEmailCount.textContent = label;
  }

  function openModal({ title, message, confirmLabel = 'Confirm', confirmTone = 'danger', onConfirm }) {
    els.modalTitle.textContent = title;
    els.modalMessage.textContent = message;
    els.modalConfirmBtn.textContent = confirmLabel;
    els.modalConfirmBtn.className =
      confirmTone === 'green'
        ? 'modal-btn modal-btn-confirm-green'
        : 'modal-btn modal-btn-confirm-danger';
    modalConfirmHandler = onConfirm;
    els.modalOverlay.classList.remove('hidden');
  }

  function closeModal() {
    els.modalOverlay.classList.add('hidden');
    modalConfirmHandler = null;
  }

  function renderLogs(logs = []) {
    if (!logs || logs.length === 0) {
      els.logArea.innerHTML = '<div class="log-empty">Waiting for logs...</div>';
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of logs) {
      const row = document.createElement('div');
      row.className = 'log-entry';
      if (item.level === 'error') row.classList.add('log-entry-error');
      else if (item.level === 'success') row.classList.add('log-entry-success');
      else if (item.level === 'warn') row.classList.add('log-entry-warn');

      const timeSpan = document.createElement('span');
      timeSpan.className = 'log-time';
      timeSpan.textContent = `[${item.time || '--:--:--'}]`;

      const msgSpan = document.createElement('span');
      msgSpan.textContent = item.message || '';

      row.appendChild(timeSpan);
      row.appendChild(msgSpan);
      fragment.appendChild(row);
    }

    els.logArea.innerHTML = '';
    els.logArea.appendChild(fragment);
    els.logArea.scrollTop = els.logArea.scrollHeight;
  }

  function renderState(state) {
    const hasPassword = Boolean(state.accountPassword && state.accountPassword.trim().length > 0);
    const records = Array.isArray(state.vaultRecords) ? state.vaultRecords : [];
    const savedCount = records.length;
    const completedCount =
      typeof state.completedCount === 'number'
        ? state.completedCount
        : records.filter((r) => r.status === 'Completed').length;

    const isRunning = Boolean(state.isRunning);
    const country = state.country || 'US';
    const bulkRaw = state.bulkEmailsRaw || '';

    // Header status
    if (!hasPassword) {
      els.headerStatus.textContent = 'Locked';
    } else if (isRunning) {
      els.headerStatus.textContent = 'Running';
    } else {
      els.headerStatus.textContent = 'Ready';
    }

    // Screen visibility
    if (!hasPassword || forceShowAuthForm) {
      els.authScreen.classList.remove('hidden');
      els.mainScreen.classList.add('hidden');
    } else {
      els.authScreen.classList.add('hidden');
      els.mainScreen.classList.remove('hidden');
    }

    // Success / Vault panels
    if (savedCount > 0 && !forceShowAuthForm) {
      els.authSuccessPanel.classList.remove('hidden');
    } else {
      els.authSuccessPanel.classList.add('hidden');
    }

    if (savedCount > 0 && !isRunning && !forceShowMainRunFields) {
      els.mainSuccessPanel.classList.remove('hidden');
      els.mainRunFields.classList.add('hidden');
    } else {
      els.mainSuccessPanel.classList.add('hidden');
      els.mainRunFields.classList.remove('hidden');
    }

    // Counters & labels
    els.taskCount.textContent = `Completed: ${completedCount}`;
    els.currentStep.textContent = state.currentStep || 'idle';
    els.currentStep.title = state.currentStep || 'idle';

    const savedText = `${savedCount} Saved`;
    const downloadText = `Download XLSX (${savedCount})`;
    els.authSuccessCount.textContent = savedText;
    els.mainSuccessCount.textContent = savedText;
    els.authSuccessDownloadBtn.textContent = downloadText;
    els.mainSuccessDownloadBtn.textContent = downloadText;
    els.downloadBtn.textContent = downloadText;

    const hasRecords = savedCount > 0;
    els.downloadBtn.disabled = !hasRecords;
    els.deleteBtn.disabled = !hasRecords || isRunning;
    els.authSuccessDownloadBtn.disabled = !hasRecords;
    els.authSuccessDeleteBtn.disabled = !hasRecords || isRunning;
    els.mainSuccessDownloadBtn.disabled = !hasRecords;
    els.mainSuccessDeleteBtn.disabled = !hasRecords || isRunning;

    // Sync inputs without overwriting active typing focus
    if (document.activeElement !== els.countrySelect) {
      els.countrySelect.value = country;
    }
    if (document.activeElement !== els.mainCountrySelect) {
      els.mainCountrySelect.value = country;
    }
    if (document.activeElement !== els.authBulkEmailsInput) {
      els.authBulkEmailsInput.value = bulkRaw;
    }
    if (document.activeElement !== els.bulkEmailsInput) {
      els.bulkEmailsInput.value = bulkRaw;
    }
    updateEmailCounters(bulkRaw);

    // Controls
    els.startBtn.disabled = isRunning;
    els.stopBtn.disabled = !isRunning;
    els.mainCountrySelect.disabled = isRunning;
    els.bulkEmailsInput.disabled = isRunning;
    els.changePasswordBtn.disabled = isRunning;

    renderLogs(state.logs || []);
  }

  async function loadAndRender() {
    const res = await chrome.runtime.sendMessage({ type: 'GET_STATE' });
    if (res && res.ok && res.state) {
      renderState(res.state);
    }
  }

  // ==========================================================================
  // Export XLSX & Delete Vault
  // ==========================================================================

  async function handleDownloadXlsx() {
    const { vaultRecords = [] } = await chrome.storage.local.get(['vaultRecords']);
    if (!vaultRecords.length) {
      openModal({
        title: 'No Records',
        message: 'There are no completed or saved account records to export yet.',
        confirmLabel: 'OK',
        confirmTone: 'green',
        onConfirm: closeModal
      });
      return;
    }

    const rows = vaultRecords.map((r, idx) => ({
      '#': idx + 1,
      Email: r.email || '',
      Password: r.password || '',
      Country: r.country || '',
      Phone: r.phone || '',
      '2FA Status': r.twoFactorStatus || '',
      '2FA Secret': r.twoFactorSecret || '',
      'Email Deleted': r.emailDeletedStatus || '',
      Status: r.status || '',
      Error: r.error || '',
      Timestamp: r.timestamp || ''
    }));

    const ws = window.XLSX.utils.json_to_sheet(rows);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Accounts');

    const dateTag = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    window.XLSX.writeFile(wb, `meta-ai-accounts-${dateTag}.xlsx`);
  }

  function handleDeleteVault() {
    openModal({
      title: 'Delete All Saved Records',
      message: 'This will permanently clear all saved account credentials, 2FA secrets, and task counts from local storage.',
      confirmLabel: 'Delete All',
      confirmTone: 'danger',
      onConfirm: async () => {
        await chrome.storage.local.set({
          vaultRecords: [],
          completedCount: 0
        });
        closeModal();
        await loadAndRender();
      }
    });
  }

  // ==========================================================================
  // Event Bindings
  // ==========================================================================

  els.authBulkEmailsInput.addEventListener('input', async (e) => {
    const val = e.target.value;
    els.bulkEmailsInput.value = val;
    updateEmailCounters(val);
    await chrome.storage.local.set({ bulkEmailsRaw: val });
  });

  els.bulkEmailsInput.addEventListener('input', async (e) => {
    const val = e.target.value;
    els.authBulkEmailsInput.value = val;
    updateEmailCounters(val);
    await chrome.storage.local.set({ bulkEmailsRaw: val });
  });

  els.countrySelect.addEventListener('change', async (e) => {
    const country = e.target.value;
    els.mainCountrySelect.value = country;
    await chrome.storage.local.set({ country });
  });

  els.mainCountrySelect.addEventListener('change', async (e) => {
    const country = e.target.value;
    els.countrySelect.value = country;
    await chrome.storage.local.set({ country });
  });

  els.authStartBtn.addEventListener('click', async () => {
    const password = els.passwordInput.value.trim();
    if (!password || password.length < 6) {
      openModal({
        title: 'Password Required',
        message: 'Please enter an Account Password (at least 6 characters) to use across accounts.',
        confirmLabel: 'OK',
        confirmTone: 'green',
        onConfirm: closeModal
      });
      return;
    }

    const country = els.countrySelect.value || 'US';
    const bulkEmailsRaw = els.authBulkEmailsInput.value || els.bulkEmailsInput.value || '';

    await chrome.storage.local.set({
      accountPassword: password,
      country,
      bulkEmailsRaw
    });

    forceShowAuthForm = false;
    forceShowMainRunFields = true;
    els.passwordInput.value = '';

    const emailCount = countValidEmails(bulkEmailsRaw);
    await loadAndRender();

    if (emailCount > 0) {
      await chrome.runtime.sendMessage({ type: 'START_TASK' });
      await loadAndRender();
    }
  });

  els.startBtn.addEventListener('click', async () => {
    const bulkEmailsRaw = els.bulkEmailsInput.value || '';
    const country = els.mainCountrySelect.value || 'US';
    await chrome.storage.local.set({ bulkEmailsRaw, country });

    const emailCount = countValidEmails(bulkEmailsRaw);
    if (emailCount === 0) {
      openModal({
        title: 'Bulk Emails Required',
        message: 'Please paste at least one valid pre-created email address (line by line). The extension does not auto-generate emails.',
        confirmLabel: 'OK',
        confirmTone: 'green',
        onConfirm: closeModal
      });
      return;
    }

    await chrome.runtime.sendMessage({ type: 'START_TASK' });
    await loadAndRender();
  });

  els.stopBtn.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'STOP_TASK' });
    await loadAndRender();
  });

  els.changePasswordBtn.addEventListener('click', () => {
    forceShowAuthForm = true;
    els.authScreen.classList.remove('hidden');
    els.mainScreen.classList.add('hidden');
    els.headerStatus.textContent = 'Locked';
    els.passwordInput.focus();
  });

  els.authShowFormBtn.addEventListener('click', () => {
    forceShowAuthForm = true;
    els.authSuccessPanel.classList.add('hidden');
    els.authFormFields.classList.remove('hidden');
    els.passwordInput.focus();
  });

  els.mainShowRunBtn.addEventListener('click', () => {
    forceShowMainRunFields = true;
    els.mainSuccessPanel.classList.add('hidden');
    els.mainRunFields.classList.remove('hidden');
  });

  els.downloadBtn.addEventListener('click', handleDownloadXlsx);
  els.authSuccessDownloadBtn.addEventListener('click', handleDownloadXlsx);
  els.mainSuccessDownloadBtn.addEventListener('click', handleDownloadXlsx);

  els.deleteBtn.addEventListener('click', handleDeleteVault);
  els.authSuccessDeleteBtn.addEventListener('click', handleDeleteVault);
  els.mainSuccessDeleteBtn.addEventListener('click', handleDeleteVault);

  els.modalCancelBtn.addEventListener('click', closeModal);
  els.modalOverlay.addEventListener('click', (e) => {
    if (e.target === els.modalOverlay) closeModal();
  });
  els.modalConfirmBtn.addEventListener('click', () => {
    if (typeof modalConfirmHandler === 'function') {
      modalConfirmHandler();
    } else {
      closeModal();
    }
  });

  // Live storage & background push sync
  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === 'local') {
      loadAndRender();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && (msg.type === 'LOG_APPENDED' || msg.type === 'STEP_UPDATED')) {
      loadAndRender();
    }
  });

  // Initial load
  loadAndRender();
})();
