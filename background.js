// Global state to track active downloads
let activeDownloadState = {
  inProgress: false,
  total: 0,
  current: 0,
  successCount: 0,
  failCount: 0,
  folderName: ''
};

// Helper to delay between sequential downloads to prevent Chrome throttling
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Sanitize folder names to prevent invalid OS paths
function sanitizeFolderName(name) {
  if (!name || typeof name !== 'string') return 'FB_Photos';
  // Remove illegal characters: < > : " / \ | ? *
  let clean = name.replace(/[<>:"/\\|?*]/g, '_').trim();
  // Remove trailing dots or spaces
  clean = clean.replace(/[\.\s]+$/, '');
  return clean || 'FB_Photos';
}

// Detect file extension from image URL or fallback to jpg
function getExtensionFromUrl(url) {
  try {
    const u = new URL(url);
    const pathname = u.pathname.toLowerCase();
    if (pathname.endsWith('.png') || u.search.includes('dst-png')) return 'png';
    if (pathname.endsWith('.webp') || u.search.includes('dst-webp')) return 'webp';
    if (pathname.endsWith('.jpeg')) return 'jpg';
  } catch (e) {
    // fallback
  }
  return 'jpg';
}

// Perform sequential downloads
async function processDownloadQueue(photos, folderName, prefix) {
  const cleanFolder = sanitizeFolderName(folderName);
  const cleanPrefix = (prefix || 'photo').replace(/[<>:"/\\|?*]/g, '_').trim() || 'photo';

  activeDownloadState = {
    inProgress: true,
    total: photos.length,
    current: 0,
    successCount: 0,
    failCount: 0,
    folderName: cleanFolder
  };

  const total = photos.length;
  const padLength = Math.max(3, String(total).length);

  for (let i = 0; i < total; i++) {
    const item = photos[i];
    const url = typeof item === 'string' ? item : item.url;
    if (!url) {
      activeDownloadState.failCount++;
      continue;
    }

    const ext = getExtensionFromUrl(url);
    const indexStr = String(i + 1).padStart(padLength, '0');
    const filename = `${cleanFolder}/${cleanPrefix}_${indexStr}.${ext}`;

    try {
      await new Promise((resolve) => {
        chrome.downloads.download(
          {
            url: url,
            filename: filename,
            conflictAction: 'uniquify',
            saveAs: false // Download automatically without prompting for every photo
          },
          (downloadId) => {
            if (chrome.runtime.lastError || !downloadId) {
              console.warn('Download error on photo', i + 1, chrome.runtime.lastError);
              activeDownloadState.failCount++;
            } else {
              activeDownloadState.successCount++;
            }
            resolve();
          }
        );
      });
    } catch (err) {
      console.error('Download exception on item', i, err);
      activeDownloadState.failCount++;
    }

    activeDownloadState.current = i + 1;

    // Broadcast progress to popup or content script
    chrome.runtime.sendMessage({
      type: 'DOWNLOAD_PROGRESS',
      current: activeDownloadState.current,
      total: activeDownloadState.total,
      folder: activeDownloadState.folderName,
      successCount: activeDownloadState.successCount,
      failCount: activeDownloadState.failCount
    }).catch(() => {
      // Ignore errors when popup is closed
    });

    // Polite pacing delay (180ms) between downloads
    if (i < total - 1) {
      await delay(180);
    }
  }

  activeDownloadState.inProgress = false;

  // Broadcast completion
  chrome.runtime.sendMessage({
    type: 'DOWNLOAD_COMPLETE',
    total: activeDownloadState.total,
    successCount: activeDownloadState.successCount,
    failCount: activeDownloadState.failCount,
    folder: activeDownloadState.folderName
  }).catch(() => {
    // Ignore errors when popup is closed
  });
}

// Message Router
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'START_DOWNLOAD') {
    const { photos, folderName, prefix } = message;
    if (!photos || !Array.isArray(photos) || photos.length === 0) {
      sendResponse({ status: 'error', message: 'No photos provided to download' });
      return true;
    }

    if (activeDownloadState.inProgress) {
      sendResponse({ status: 'busy', message: 'Another download is currently in progress' });
      return true;
    }

    processDownloadQueue(photos, folderName, prefix);
    sendResponse({ status: 'started', total: photos.length });
    return true;
  }

  if (message.type === 'GET_DOWNLOAD_STATUS') {
    sendResponse(activeDownloadState);
    return true;
  }
});
