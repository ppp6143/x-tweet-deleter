let isDeleting = false;
let deletedCount = 0;
let deleteTweetCount = 0;
let unrepostCount = 0;
let settings = {};
const STORAGE_KEYS = {
  usageDate: 'xtd_usage_date',
  usageCount: 'xtd_usage_count'
};

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'startDelete') {
    settings = message.settings || {};

    if (isDeleting) {
      sendStatus('削除処理はすでに実行中です', 'info');
      return;
    }

    isDeleting = true;
    deletedCount = 0;
    deleteTweetCount = 0;
    unrepostCount = 0;
    startDeletion();
  }

  if (message.action === 'stopDelete') {
    isDeleting = false;
  }

});

async function startDeletion() {
  const url = window.location.href;
  if (!url.includes('x.com/') && !url.includes('twitter.com/')) {
    sendStatus('Xのページで実行してください', 'error');
    isDeleting = false;
    return;
  }

  sendStatus('削除を開始しました...');
  let idleLoopCount = 0;
  const isPro = settings.plan === 'pro';
  const freeDailyLimit = Number(settings.freeDailyLimit) > 0 ? Number(settings.freeDailyLimit) : 50;
  let freeRemaining = Infinity;
  let freeStartUsageCount = 0;

  if (!isPro) {
    const usageCount = await getDailyUsageCount();
    freeStartUsageCount = usageCount;
    freeRemaining = Math.max(0, freeDailyLimit - usageCount);

    if (freeRemaining <= 0) {
      sendStatus('無料版の本日上限（' + freeDailyLimit + '件）に達しています', 'error');
      isDeleting = false;
      sendDeleteComplete('free_limit');
      return;
    }
  }

  while (isDeleting) {
    const tweets = findTweets();

    if (tweets.length === 0) {
      isDeleting = false;
      sendDeleteComplete();
      break;
    }

    let progressInThisLoop = false;
    let skippedByFilterCount = 0;
    let actionAttemptCount = 0;

    for (const tweet of tweets) {
      if (!isDeleting) break;

      if (!isPro) {
        const latestUsageCount = await getDailyUsageCount();
        const sessionRemaining = Math.max(0, freeDailyLimit - freeStartUsageCount - deletedCount);
        if (sessionRemaining <= 0) {
          sendStatus('無料版の本日上限に到達したため停止しました', 'info');
          isDeleting = false;
          sendDeleteComplete('free_limit');
          break;
        }
        freeRemaining = Math.max(0, freeDailyLimit - latestUsageCount);
        if (freeRemaining <= 0) {
          sendStatus('無料版の本日上限（' + freeDailyLimit + '件）に到達したため停止しました', 'info');
          isDeleting = false;
          sendDeleteComplete('free_limit');
          break;
        }
      }

      if (!shouldDeleteTweet(tweet)) {
        skippedByFilterCount++;
        continue;
      }

      actionAttemptCount++;
      const result = await removeTweetOrRepost(tweet);
      if (!result.success) {
        continue;
      }

      progressInThisLoop = true;
      deletedCount++;
      if (result.action === 'unrepost') {
        unrepostCount++;
      } else {
        deleteTweetCount++;
      }

      if (!isPro) {
        await incrementDailyUsageCount(1);
        const latestUsageCountAfterIncrement = await getDailyUsageCount();
        freeRemaining = Math.max(0, freeDailyLimit - latestUsageCountAfterIncrement);
      }

      sendStatus(
        '処理中: 合計' + deletedCount + '件 (削除' + deleteTweetCount + ' / RT解除' + unrepostCount + ')' +
          (!isPro ? ' / 無料版残り' + freeRemaining + '件' : '')
      );

      if (!isPro && freeRemaining <= 0) {
        sendStatus('無料版の本日上限（' + freeDailyLimit + '件）に到達したため停止しました', 'info');
        isDeleting = false;
        sendDeleteComplete('free_limit');
        break;
      }

      window.scrollBy(0, 200);
      await sleep(500);

      const baseDelay = Number(settings.speed) || 3000;
      const randomDelay = baseDelay + Math.random() * baseDelay;
      await sleep(randomDelay);
    }

    if (!isDeleting) {
      break;
    }

    if (!progressInThisLoop) {
      idleLoopCount++;

      // 日付モードでは新しい投稿をスキップし続けることがあるため、下へスクロールして探索を継続する
      if (settings.deleteMode === 'date' && skippedByFilterCount > 0 && actionAttemptCount === 0) {
        window.scrollBy(0, Math.max(window.innerHeight, 800));
        sendStatus('指定日付より新しい投稿をスキップ中... 下へスクロールして探索します');
        await sleep(1500);
        continue;
      }

      // 一時的な読み込み待ちの可能性があるため、数回はスクロールして再試行する
      if (idleLoopCount < 3) {
        window.scrollBy(0, Math.max(window.innerHeight, 800));
        await sleep(1500);
        continue;
      }

      sendStatus('操作可能な項目が見つかりませんでした（UI変更/対象外の投稿の可能性）', 'error');
      isDeleting = false;
      sendDeleteComplete();
      break;
    }

    idleLoopCount = 0;
    await sleep(2000);

  }
}
function sendDeleteComplete(reason = null) {
  chrome.runtime.sendMessage({
    action: 'deleteComplete',
    count: deletedCount,
    deleteTweetCount,
    unrepostCount,
    reason
  });
}

function findTweets() {
  return Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
}

async function removeTweetOrRepost(tweetElement) {
  try {
    const unrepostResult = await tryUndoRepostFromActionBar(tweetElement);
    if (unrepostResult.success) {
      return unrepostResult;
    }

    const moreButton = tweetElement.querySelector('[data-testid="caret"]');
    if (!moreButton) {
      return { success: false, action: null };
    }

    moreButton.click();

    const menu = await waitForElement('[data-testid="Dropdown"]', 2000);
    if (!menu) {
      return { success: false, action: null };
    }

    const menuItems = Array.from(menu.querySelectorAll('[role="menuitem"]'));
    if (menuItems.length === 0) {
      closeOpenMenu();
      return { success: false, action: null };
    }

    const actionButton = findDeleteOrUnrepostMenuItem(menuItems);
    if (!actionButton) {
      closeOpenMenu();
      return { success: false, action: null };
    }

    const actionType = classifyMenuAction(actionButton);
    actionButton.click();

    const confirmButton = await waitForElement('[data-testid="confirmationSheetConfirm"]', 1500);
    if (confirmButton) {
      confirmButton.click();
    }

    await sleep(1000);
    return { success: true, action: actionType };
  } catch (error) {
    console.error('削除処理エラー:', error);
    closeOpenMenu();
    return { success: false, action: null };
  }
}

async function tryUndoRepostFromActionBar(tweetElement) {
  const actionBarUnrepostButton = findActiveRepostButton(tweetElement);

  if (!actionBarUnrepostButton) {
    return { success: false, action: null };
  }

  actionBarUnrepostButton.click();

  // XのUI変更により、確認ダイアログまたはメニューが出る場合がある
  const directConfirmButton = await waitForElement('[data-testid="confirmationSheetConfirm"]', 800);
  if (directConfirmButton) {
    directConfirmButton.click();
    await sleep(800);
    return { success: true, action: 'unrepost' };
  }

  const undoMenuItem = await waitForMenuItemByText(isUnrepostActionText, 1200);
  if (undoMenuItem) {
    undoMenuItem.click();

    const confirmButton = await waitForElement('[data-testid="confirmationSheetConfirm"]', 800);
    if (confirmButton) {
      confirmButton.click();
    }

    await sleep(800);
    return { success: true, action: 'unrepost' };
  }

  // 画面変化待ち。解除成功の判定前に少し待つ
  await sleep(500);
  const stillReposted =
    tweetElement.querySelector('[data-testid="unretweet"]') ||
    tweetElement.querySelector('[data-testid="unrepost"]');

  if (!stillReposted) {
    return { success: true, action: 'unrepost' };
  }

  closeOpenMenu();
  return { success: false, action: null };
}

function findDeleteOrUnrepostMenuItem(menuItems) {
  return (
    menuItems.find((item) => isDeleteActionText(getNormalizedText(item))) ||
    menuItems.find((item) => isUnrepostActionText(getNormalizedText(item)))
  );
}

function classifyMenuAction(menuItem) {
  const text = getNormalizedText(menuItem);
  return isUnrepostActionText(text) ? 'unrepost' : 'delete';
}

function isDeleteActionText(text) {
  return /delete/i.test(text) || text.includes('削除');
}

function isUnrepostActionText(text) {
  return (
    /undo\\s*(repost|retweet)/i.test(text) ||
    /undo\\s*retweet/i.test(text) ||
    text.includes('ポストを取り消す') ||
    text.includes('リポストを取り消') ||
    text.includes('リツイートを取り消')
  );
}

function getNormalizedText(element) {
  return (element?.textContent || '').replace(/\s+/g, ' ').trim();
}

function closeOpenMenu() {
  document.body.click();
}

function findActiveRepostButton(tweetElement) {
  const explicitUndoButton =
    tweetElement.querySelector('[data-testid="unretweet"]') ||
    tweetElement.querySelector('[data-testid="unrepost"]');
  if (explicitUndoButton) {
    return explicitUndoButton;
  }

  const retweetButton = tweetElement.querySelector('[data-testid="retweet"]');
  if (!retweetButton) {
    return null;
  }

  // XのUIでは data-testid が retweet のままでも aria-pressed=true で既にリポスト済みを表すことがある
  if (retweetButton.getAttribute('aria-pressed') === 'true') {
    return retweetButton;
  }

  // 表示文言からも判定（日本語/英語UIのフォールバック）
  const articleText = getNormalizedText(tweetElement);
  if (
    articleText.includes('あなたがリポストしました') ||
    articleText.includes('You reposted') ||
    articleText.includes('You reposted this')
  ) {
    return retweetButton;
  }

  return null;
}

function shouldDeleteTweet(tweetElement) {
  if (settings.deleteMode === 'all') {
    return true;
  }

  if (settings.deleteMode === 'date') {
    const timeElement = tweetElement.querySelector('time');
    if (!timeElement) return true;

    const rawDate = timeElement.getAttribute('datetime');
    if (!rawDate) return true;

    const tweetDate = new Date(rawDate);
    const targetDate = new Date(settings.targetDate);

    if (Number.isNaN(tweetDate.getTime()) || Number.isNaN(targetDate.getTime())) {
      return true;
    }

    return tweetDate <= targetDate;
  }

  if (settings.deleteMode === 'keyword') {
    const keywords = Array.isArray(settings.keywords)
      ? settings.keywords.map((v) => String(v).trim()).filter(Boolean)
      : [];
    const excludeKeywords = Array.isArray(settings.excludeKeywords)
      ? settings.excludeKeywords.map((v) => String(v).trim()).filter(Boolean)
      : [];

    if (keywords.length === 0) {
      return false;
    }

    const tweetText = extractTweetText(tweetElement).toLowerCase();
    if (!tweetText) {
      return false;
    }

    const includeMatched = keywords.some((keyword) => tweetText.includes(keyword.toLowerCase()));
    if (!includeMatched) {
      return false;
    }

    const hasExcluded = excludeKeywords.some((keyword) => tweetText.includes(keyword.toLowerCase()));
    return !hasExcluded;
  }

  return true;
}

function extractTweetText(tweetElement) {
  const textNodes = Array.from(tweetElement.querySelectorAll('[data-testid="tweetText"]'));
  if (textNodes.length > 0) {
    return textNodes.map((node) => getNormalizedText(node)).join(' ');
  }

  // フォールバック: 記事全体テキストを使用
  return getNormalizedText(tweetElement);
}

function sendStatus(text, type = 'info') {
  chrome.runtime.sendMessage({
    action: 'updateStatus',
    text,
    type
  });
}

async function getDailyUsageCount() {
  const today = getTodayKey();
  const data = await storageGet([STORAGE_KEYS.usageDate, STORAGE_KEYS.usageCount]);
  const storedDate = data[STORAGE_KEYS.usageDate];
  const storedCount = Number(data[STORAGE_KEYS.usageCount] ?? 0);

  if (storedDate !== today) {
    await storageSet({
      [STORAGE_KEYS.usageDate]: today,
      [STORAGE_KEYS.usageCount]: 0
    });
    return 0;
  }

  return Number.isFinite(storedCount) ? Math.max(0, storedCount) : 0;
}

async function incrementDailyUsageCount(delta) {
  const current = await getDailyUsageCount();
  await storageSet({
    [STORAGE_KEYS.usageDate]: getTodayKey(),
    [STORAGE_KEYS.usageCount]: current + Math.max(0, Number(delta) || 0)
  });
}

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForElement(selector, timeoutMs = 2000, intervalMs = 100) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const el = document.querySelector(selector);
    if (el) {
      return el;
    }
    await sleep(intervalMs);
  }

  return null;
}

async function waitForMenuItemByText(matcher, timeoutMs = 1500, intervalMs = 100) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'));
    const target = menuItems.find((item) => matcher(getNormalizedText(item)));
    if (target) {
      return target;
    }
    await sleep(intervalMs);
  }

  return null;
}
