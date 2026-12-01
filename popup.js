document.addEventListener('DOMContentLoaded', async () => {
  const statusBanner = document.getElementById('status-banner');
  const statusText = document.getElementById('status-text');
  const btnPickPost = document.getElementById('btn-pick-post');
  const btnLightbox = document.getElementById('btn-lightbox');
  const folderInput = document.getElementById('folder-input');

  const progressContainer = document.getElementById('progress-container');
  const progressBarFill = document.getElementById('progress-bar-fill');
  const progressStatusText = document.getElementById('progress-status-text');

  let activeTab = null;

  // Default folder name with current date
  const today = new Date().toISOString().slice(0, 10);
  const defaultFolder = `FB_Event_Photos_${today}`;

  // Restore saved folder name or set default
  chrome.storage.local.get(['preferredFolder'], (result) => {
    folderInput.value = result.preferredFolder || defaultFolder;
  });

  folderInput.addEventListener('change', () => {
    const val = folderInput.value.trim() || defaultFolder;
    chrome.storage.local.set({ preferredFolder: val });
  });

  // Check active tab
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tabs[0];

  const isFacebook = activeTab && activeTab.url && activeTab.url.includes('facebook.com');

  if (!isFacebook) {
    statusBanner.className = 'status-banner not-connected';
    statusText.textContent = 'Please open a Facebook page or post to use';
    btnPickPost.disabled = true;
    btnLightbox.disabled = true;
    return;
  }

  statusBanner.className = 'status-banner connected';
  statusText.textContent = 'Connected to Facebook tab';

  // Ensure content script is injected (in case user installed extension while tab was already open)
  try {
    await chrome.scripting.executeScript({
      target: { tabId: activeTab.id },
      files: ['content.js']
    });
    await chrome.scripting.insertCSS({
      target: { tabId: activeTab.id },
      files: ['content.css']
    });
  } catch (e) {
    // Already injected or restricted page
  }

  // Check if background download is currently in progress
  chrome.runtime.sendMessage({ type: 'GET_DOWNLOAD_STATUS' }, (state) => {
    if (state && state.inProgress) {
      progressContainer.style.display = 'block';
      const pct = Math.round((state.current / state.total) * 100);
      progressBarFill.style.width = `${pct}%`;
      progressStatusText.textContent = `Downloading ${state.current} of ${state.total} photos (${pct}%)...`;
    }
  });

  // Action 1: Select Post on Page
  btnPickPost.addEventListener('click', () => {
    chrome.tabs.sendMessage(activeTab.id, { type: 'START_PICKER' }, () => {
      window.close(); // Close popup so user can click on Facebook
    });
  });

  // Action 2: Auto-Collector
  btnLightbox.addEventListener('click', () => {
    chrome.tabs.sendMessage(activeTab.id, { type: 'START_LIGHTBOX_COLLECTOR' }, () => {
      window.close(); // Close popup so user can see floating collector widget
    });
  });

  // Listen for progress events from background
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'DOWNLOAD_PROGRESS') {
      const pct = Math.round((msg.current / msg.total) * 100);
      progressBarFill.style.width = `${pct}%`;
      progressStatusText.textContent = `Downloaded ${msg.current} of ${msg.total} photos (${pct}%)...`;
    } else if (msg.type === 'DOWNLOAD_COMPLETE') {
      progressBarFill.style.width = '100%';
      progressStatusText.innerHTML = `Saved ${msg.successCount} photos in Downloads/<strong>${msg.folder}</strong>`;
    }
  });
});
