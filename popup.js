const FREE_DAILY_LIMIT = 50;
const FREE_ALLOWED_SPEED = '3000';
const LICENSE_AUTH_CONFIG = {
  // 例: 'https://api.example.com'
  // 萓・ 'https://api.example.com'
  apiBaseUrl: 'https://x-tweet-deleter-license-api.yoshi1021y.workers.dev',
  activatePath: '/api/license/activate'
};
const STORAGE_KEYS = {
  licensePlan: 'xtd_license_plan',
  licenseKey: 'xtd_license_key',
  usageDate: 'xtd_usage_date',
  usageCount: 'xtd_usage_count'
};

const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const status = document.getElementById('status');
const deleteModeSelect = document.getElementById('deleteMode');
const dateSection = document.getElementById('dateSection');
const speedSelect = document.getElementById('speed');
const targetDateInput = document.getElementById('targetDate');
const keywordInput = document.getElementById('keywordInput');
const excludeKeywordInput = document.getElementById('excludeKeywordInput');
const licenseKeyInput = document.getElementById('licenseKey');
const activateLicenseBtn = document.getElementById('activateLicenseBtn');
const clearLicenseBtn = document.getElementById('clearLicenseBtn');
const planBadge = document.getElementById('planBadge');
const planStatus = document.getElementById('planStatus');
const dailyQuota = document.getElementById('dailyQuota');
const speedLockNote = document.getElementById('speedLockNote');
const dateLockNote = document.getElementById('dateLockNote');
const keywordLockNote = document.getElementById('keywordLockNote');
const keywordSection = document.getElementById('keywordSection');

let currentPlan = 'free';

deleteModeSelect.addEventListener('change', function onDeleteModeChange() {
  updateFilterSectionVisibility();
});

activateLicenseBtn.addEventListener('click', async () => {
  const key = licenseKeyInput.value.trim();
  const result = await activateLicenseKey(key);

  if (!result.ok) {
    showStatus(result.message, 'error');
    return;
  }

  showStatus('Proライセンスを有効化しました', 'info');
  await refreshPlanUI();
});

clearLicenseBtn.addEventListener('click', async () => {
  await storageSet({
    [STORAGE_KEYS.licensePlan]: 'free',
    [STORAGE_KEYS.licenseKey]: ''
  });
  licenseKeyInput.value = '';
  showStatus('ライセンスを解除しました（無料版に戻しました）', 'info');
  await refreshPlanUI();
});

startBtn.addEventListener('click', async () => {
  const licenseState = await getLicenseState();
  const usage = await getDailyUsage();
  const isPro = licenseState.plan === 'pro';

  const speed = speedSelect.value;
  const deleteMode = deleteModeSelect.value;
  const targetDate = targetDateInput.value;
  const keywords = parseKeywords(keywordInput.value);
  const excludeKeywords = parseKeywords(excludeKeywordInput.value);

  if (!isPro && usage.count >= FREE_DAILY_LIMIT) {
    showStatus('無料版の本日上限に達しました。日付が変わるまで待つか、Pro版をご利用ください。', 'error');
    await refreshPlanUI();
    return;
  }

  if (!isPro && speed !== FREE_ALLOWED_SPEED) {
    showStatus('無料版では標準速度のみ利用できます。', 'error');
    speedSelect.value = FREE_ALLOWED_SPEED;
    return;
  }

  if (!isPro && deleteMode === 'date') {
    showStatus('日付指定はPro版の機能です。', 'error');
    deleteModeSelect.value = 'all';
    updateFilterSectionVisibility();
    return;
  }

  if (!isPro && deleteMode === 'keyword') {
    showStatus('キーワード削除はPro版の機能です。', 'error');
    deleteModeSelect.value = 'all';
    updateFilterSectionVisibility();
    return;
  }

  if (deleteMode === 'date' && !targetDate) {
    showStatus('日付を指定してください', 'error');
    return;
  }

  if (deleteMode === 'keyword' && keywords.length === 0) {
    showStatus('キーワードを1つ以上入力してください', 'error');
    return;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || (!tab.url.includes('x.com') && !tab.url.includes('twitter.com'))) {
    showStatus('Xのページで実行してください', 'error');
    return;
  }

  chrome.tabs.sendMessage(
    tab.id,
    {
      action: 'startDelete',
      settings: {
        speed: Number.parseInt(speed, 10),
        deleteMode,
        targetDate,
        keywords,
        excludeKeywords,
        plan: licenseState.plan,
        freeDailyLimit: FREE_DAILY_LIMIT
      }
    },
    () => {
      if (chrome.runtime.lastError) {
        showStatus('エラー: ページを再読み込みしてから実行してください', 'error');
        startBtn.style.display = 'block';
        stopBtn.style.display = 'none';
        return;
      }

      startBtn.style.display = 'none';
      stopBtn.style.display = 'block';
      showStatus('削除を開始しています...', 'info');
    }
  );
});

stopBtn.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;

  chrome.tabs.sendMessage(tab.id, { action: 'stopDelete' }, () => {
    // 応答エラーは無視（停止操作のため）
  });

  startBtn.style.display = 'block';
  stopBtn.style.display = 'none';
  showStatus('削除を停止しました', 'info');
});

function showStatus(message, type = 'info') {
  status.textContent = message;
  status.style.display = 'block';

  if (type === 'error') {
    status.style.background = '#fee';
    status.style.color = '#c00';
    return;
  }

  status.style.background = '#f0f0f0';
  status.style.color = '#333';
}

chrome.runtime.onMessage.addListener(async (message) => {
  if (message.action === 'updateStatus') {
    showStatus(message.text, message.type || 'info');
    await refreshPlanUI();
  }

  if (message.action === 'deleteComplete') {
    startBtn.style.display = 'block';
    stopBtn.style.display = 'none';
    const total = Number(message.count ?? 0);
    const deleted = Number(message.deleteTweetCount ?? 0);
    const unreposted = Number(message.unrepostCount ?? 0);
    const suffix = message.reason === 'free_limit' ? ' / 無料版の本日上限に到達' : '';
    showStatus('完了: 合計' + total + '件 (削除' + deleted + ' / RT解除' + unreposted + ')' + suffix, 'info');
    await refreshPlanUI();
  }
});

async function initPopup() {
  const licenseState = await getLicenseState();
  currentPlan = licenseState.plan;
  if (licenseState.key) {
    licenseKeyInput.value = licenseState.key;
  }
  await refreshPlanUI();
}

async function refreshPlanUI() {
  const licenseState = await getLicenseState();
  const usage = await getDailyUsage();
  currentPlan = licenseState.plan;

  const isPro = currentPlan === 'pro';
  planBadge.textContent = isPro ? 'PRO' : 'FREE';
  planBadge.classList.toggle('pro', isPro);

  if (isPro) {
    planStatus.textContent = 'Pro版: 無制限 / 高速モード / 日付指定 / キーワード削除';
    dailyQuota.textContent = '本日の処理数: ' + usage.count + '件（参考表示）';
  } else {
    const remaining = Math.max(0, FREE_DAILY_LIMIT - usage.count);
    planStatus.textContent = '無料版: 1日50件まで / 標準速度のみ';
    dailyQuota.textContent = '本日の残り: ' + remaining + '件（使用 ' + usage.count + '/' + FREE_DAILY_LIMIT + '）';
  }

  applyFeatureLocks(isPro);
  updateFilterSectionVisibility();
}

function applyFeatureLocks(isPro) {
  for (const option of speedSelect.options) {
    option.disabled = !isPro && option.value !== FREE_ALLOWED_SPEED;
  }

  if (!isPro) {
    speedSelect.value = FREE_ALLOWED_SPEED;
  }
  speedLockNote.style.display = isPro ? 'none' : 'block';

  for (const option of deleteModeSelect.options) {
    if (option.value === 'date' || option.value === 'keyword') {
      option.disabled = !isPro;
    }
  }

  if (!isPro && (deleteModeSelect.value === 'date' || deleteModeSelect.value === 'keyword')) {
    deleteModeSelect.value = 'all';
  }
  dateLockNote.style.display = isPro ? 'none' : 'block';
  keywordLockNote.style.display = isPro ? 'none' : 'block';
}

function updateFilterSectionVisibility() {
  const isPro = currentPlan === 'pro';
  dateSection.style.display = deleteModeSelect.value === 'date' && isPro ? 'block' : 'none';
  keywordSection.style.display = deleteModeSelect.value === 'keyword' && isPro ? 'block' : 'none';
}

async function activateLicenseKey(key) {
  if (!key) {
    return { ok: false, message: 'ライセンスキーを入力してください' };
  }

  const normalized = key.toUpperCase();
  const result = await activateLicenseKeyRemote(normalized);




  if (!result.ok) {
    return result;
  }

  await storageSet({
    [STORAGE_KEYS.licensePlan]: result.plan || 'pro',
    [STORAGE_KEYS.licenseKey]: normalized
  });

  licenseKeyInput.value = normalized;
  return { ok: true };
}

async function activateLicenseKeyRemote(normalizedKey) {
  const baseUrl = String(LICENSE_AUTH_CONFIG.apiBaseUrl || '').trim();
  if (!baseUrl) {
    return { ok: false, message: 'ライセンスAPIのURLが未設定です' };
  }

  try {
    const response = await fetch(`${baseUrl}${LICENSE_AUTH_CONFIG.activatePath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseKey: normalizedKey,
        app: 'x-tweet-deleter',
        version: chrome.runtime.getManifest().version
      })
    });

    if (!response.ok) {
      return { ok: false, message: `認証に失敗しました (${response.status})` };
    }

    // 想定レスポンス: { valid: true, plan: "pro", message?: string, licenseId?: string }
    // { valid: true, plan: "pro", message?: string, licenseId?: string }
    const data = await response.json();
    if (!data?.valid) {
      return { ok: false, message: data?.message || 'ライセンスが無効です' };
    }

    return { ok: true, plan: data.plan === 'pro' ? 'pro' : 'free' };
  } catch (error) {
    console.error('License activation error:', error);
    return { ok: false, message: '認証サーバーに接続できませんでした' };
  }
}

async function getLicenseState() {
  const data = await storageGet([STORAGE_KEYS.licensePlan, STORAGE_KEYS.licenseKey]);
  const plan = data[STORAGE_KEYS.licensePlan] === 'pro' ? 'pro' : 'free';
  const key = typeof data[STORAGE_KEYS.licenseKey] === 'string' ? data[STORAGE_KEYS.licenseKey] : '';
  return { plan, key };
}

async function getDailyUsage() {
  const today = getTodayKey();
  const data = await storageGet([STORAGE_KEYS.usageDate, STORAGE_KEYS.usageCount]);
  const storedDate = data[STORAGE_KEYS.usageDate];
  const storedCount = Number(data[STORAGE_KEYS.usageCount] ?? 0);

  if (storedDate !== today) {
    await storageSet({
      [STORAGE_KEYS.usageDate]: today,
      [STORAGE_KEYS.usageCount]: 0
    });
    return { date: today, count: 0 };
  }

  return { date: today, count: Number.isFinite(storedCount) ? Math.max(0, storedCount) : 0 };
}

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseKeywords(rawText) {
  return String(rawText || '')
    .split(/[\n,]/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (items) => resolve(items || {}));
  });
}

function storageSet(items) {
  return new Promise((resolve) => {
    chrome.storage.local.set(items, () => resolve());
  });
}

initPopup();

