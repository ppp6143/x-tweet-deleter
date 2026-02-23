const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const status = document.getElementById('status');
const deleteModeSelect = document.getElementById('deleteMode');
const dateSection = document.getElementById('dateSection');

deleteModeSelect.addEventListener('change', function onDeleteModeChange() {
  dateSection.style.display = this.value === 'date' ? 'block' : 'none';
});

startBtn.addEventListener('click', async () => {
  const speed = document.getElementById('speed').value;
  const deleteMode = deleteModeSelect.value;
  const targetDate = document.getElementById('targetDate').value;

  if (deleteMode === 'date' && !targetDate) {
    showStatus('日付を指定してください', 'error');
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
        targetDate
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
    // 受信側がいなくてもUIは停止状態に戻す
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

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'updateStatus') {
    showStatus(message.text, message.type || 'info');
  }

  if (message.action === 'deleteComplete') {
    startBtn.style.display = 'block';
    stopBtn.style.display = 'none';
    const total = Number(message.count ?? 0);
    const deleted = Number(message.deleteTweetCount ?? 0);
    const unreposted = Number(message.unrepostCount ?? 0);
    showStatus(`完了: 合計${total}件 (削除${deleted} / RT解除${unreposted})`, 'info');
  }
});
