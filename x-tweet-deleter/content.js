let isDeleting = false;
let deletedCount = 0;
let deleteTweetCount = 0;
let unrepostCount = 0;
let settings = {};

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

  while (isDeleting) {
    const tweets = findTweets();

    if (tweets.length === 0) {
      isDeleting = false;
      chrome.runtime.sendMessage({
        action: 'deleteComplete',
        count: deletedCount,
        deleteTweetCount,
        unrepostCount
      });
      break;
    }

    let progressInThisLoop = false;
    let skippedByFilterCount = 0;
    let actionAttemptCount = 0;

    for (const tweet of tweets) {
      if (!isDeleting) break;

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

      sendStatus(
        `処理中: 合計${deletedCount}件 (削除${deleteTweetCount} / RT解除${unrepostCount})`
      );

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

      // 日付モードで新しい投稿をスキップしているだけなら、下へ進んで探索を継続する
      if (settings.deleteMode === 'date' && skippedByFilterCount > 0 && actionAttemptCount === 0) {
        window.scrollBy(0, Math.max(window.innerHeight, 800));
        sendStatus('指定日付より新しい投稿をスキップ中... 下へスクロールして探索します');
        await sleep(1500);
        continue;
      }

      // 一時的な読み込み待ちやUI遅延の可能性があるため、数回はスクロールして再試行する
      if (idleLoopCount < 3) {
        window.scrollBy(0, Math.max(window.innerHeight, 800));
        await sleep(1500);
        continue;
      }

      sendStatus('操作可能な項目が見つかりませんでした（UI変更/対象外の投稿の可能性）', 'error');
      isDeleting = false;
      chrome.runtime.sendMessage({
        action: 'deleteComplete',
        count: deletedCount,
        deleteTweetCount,
        unrepostCount
      });
      break;
    }

    idleLoopCount = 0;
    await sleep(2000);
  }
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

  // XのUI差分で、直接解除される場合とメニュー/確認が出る場合がある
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

  // 何も出ずに解除済みの可能性があるので、少し待って状態を再確認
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
    /undo\s*(repost|retweet)/i.test(text) ||
    /undo\s*retweet/i.test(text) ||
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

  // XのUIでは data-testid が "retweet" のままでも、押下済み状態を aria-pressed で表すことがある
  if (retweetButton.getAttribute('aria-pressed') === 'true') {
    return retweetButton;
  }

  // 「あなたがリポストしました」等の文言が出ている場合は、RT済みとして扱う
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

  return true;
}

function sendStatus(text, type = 'info') {
  chrome.runtime.sendMessage({
    action: 'updateStatus',
    text,
    type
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
