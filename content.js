(() => {
  // Prevent duplicate script injection
  if (window.__fbDownloaderLoaded) return;
  window.__fbDownloaderLoaded = true;

  // State management
  let isPickerActive = false;
  let hoveredPost = null;
  let collectedPhotos = new Map(); // id -> { url, previewUrl, width, height }
  let isAutoCollecting = false;
  let autoCollectTimer = null;
  let autoCollectLoopDetectionSet = new Set();

  /* ==========================================================================
     1. PHOTO URL EXTRACTION & FILTERING HELPERS
     ========================================================================== */

  // Extract the highest resolution photo URL from an img element
  function extractBestPhotoUrl(img) {
    if (!img) return null;

    let bestUrl = img.currentSrc || img.src || '';
    let maxWidth = img.naturalWidth || img.width || 0;

    // 1. Inspect srcset (Facebook provides responsive sizes up to 2048w)
    if (img.srcset) {
      const candidates = img.srcset.split(/,\s*(?=https?:\/\/)/i);
      for (const entry of candidates) {
        const parts = entry.trim().split(/\s+/);
        const url = parts[0];
        const widthMatch = parts[1] ? parts[1].match(/(\d+)w/i) : null;
        const width = widthMatch ? parseInt(widthMatch[1], 10) : 0;

        if (width > maxWidth) {
          maxWidth = width;
          bestUrl = url;
        }
      }
    }

    return bestUrl;
  }

  // Filter to ensure image is a genuine post/event photo and not UI chrome
  function isEventPhoto(img) {
    if (!img || !img.src) return false;
    const src = img.src;

    // Must be http/https
    if (!src.startsWith('http')) return false;

    // Reject Facebook internal UI scripts, sprite sheets, emojis
    if (
      src.includes('rsrc.php') ||
      src.includes('emoji.php') ||
      src.includes('static.xx.fbcdn.net') ||
      src.includes('safe_image.php')
    ) {
      return false;
    }

    // Must be hosted on Facebook CDN
    if (!src.includes('fbcdn.net') && !src.includes('facebook.com')) {
      return false;
    }

    // Reject profile pictures and avatars
    const alt = (img.alt || '').toLowerCase();
    if (
      alt.includes('profile picture') ||
      alt.includes('profile photo') ||
      alt.includes('avatar')
    ) {
      return false;
    }

    // Check parent links for avatar indicators
    const parentLink = img.closest('a');
    if (parentLink) {
      const ariaLabel = (parentLink.getAttribute('aria-label') || '').toLowerCase();
      if (ariaLabel.includes('profile') || ariaLabel.includes('story by')) {
        // Small avatar in feed post header
        const w = img.naturalWidth || img.clientWidth || 0;
        if (w < 200) return false;
      }
    }

    // Check minimum dimensions (event photos are typically > 160px)
    const naturalW = img.naturalWidth || 0;
    const naturalH = img.naturalHeight || 0;
    const clientW = img.clientWidth || 0;
    const clientH = img.clientHeight || 0;

    const effectiveW = naturalW || clientW;
    const effectiveH = naturalH || clientH;

    // If rendered or natural size is known, enforce minimum threshold
    if (effectiveW > 0 && effectiveH > 0) {
      if (effectiveW < 160 || effectiveH < 160) return false;
    }

    return true;
  }

  // Generate a unique deduplication key for a photo URL
  function getPhotoKey(url) {
    try {
      const u = new URL(url);
      const fbid = u.searchParams.get('fbid');
      if (fbid) return 'fbid_' + fbid;

      // Extract filename stem from path (e.g. 123456_789012_n.jpg)
      const match = u.pathname.match(/\/([^\/?#]+\.(?:jpg|jpeg|png|webp))/i);
      if (match) {
        // Strip size prefixes like p200x200 or s960x960
        return match[1].replace(/^[sp]\d+x\d+_/i, '');
      }
      return u.pathname;
    } catch (e) {
      return url;
    }
  }

  /* ==========================================================================
     2. INTERACTIVE POST PICKER
     ========================================================================== */

  function startPostPicker() {
    if (isPickerActive) return;
    isPickerActive = true;

    // Inject top banner
    let banner = document.getElementById('fb-downloader-picker-bar');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'fb-downloader-picker-bar';
      banner.innerHTML = `
        <span><strong>Post Picker Active</strong>: Click any Facebook post to grab its photos</span>
        <button id="fb-picker-cancel-btn">Cancel (ESC)</button>
      `;
      document.body.appendChild(banner);

      document.getElementById('fb-picker-cancel-btn').addEventListener('click', stopPostPicker);
    }

    // Attach listeners
    document.addEventListener('mouseover', onPickerMouseOver, true);
    document.addEventListener('click', onPickerClick, true);
    document.addEventListener('keydown', onPickerKeyDown, true);
  }

  function stopPostPicker() {
    isPickerActive = false;

    // Remove banner
    const banner = document.getElementById('fb-downloader-picker-bar');
    if (banner) banner.remove();

    // Remove active highlight
    if (hoveredPost) {
      hoveredPost.classList.remove('fb-downloader-highlight');
      hoveredPost = null;
    }

    // Detach listeners
    document.removeEventListener('mouseover', onPickerMouseOver, true);
    document.removeEventListener('click', onPickerClick, true);
    document.removeEventListener('keydown', onPickerKeyDown, true);
  }

  function findPostElement(target) {
    if (!target) return null;
    // Look for standard Facebook post container
    let post = target.closest('div[role="article"], div[data-pagelet*="FeedUnit"]');
    if (post) return post;

    // Fallback: look for container with images
    let curr = target;
    while (curr && curr !== document.body) {
      const imgs = curr.querySelectorAll('img');
      if (imgs.length > 0 && Array.from(imgs).some(isEventPhoto)) {
        return curr;
      }
      curr = curr.parentElement;
    }
    return null;
  }

  function onPickerMouseOver(e) {
    if (!isPickerActive) return;
    const post = findPostElement(e.target);
    if (post && post !== hoveredPost) {
      if (hoveredPost) hoveredPost.classList.remove('fb-downloader-highlight');
      hoveredPost = post;
      hoveredPost.classList.add('fb-downloader-highlight');
    }
  }

  function onPickerKeyDown(e) {
    if (e.key === 'Escape') {
      stopPostPicker();
    }
  }

  function onPickerClick(e) {
    if (!isPickerActive) return;

    // If clicking cancel button inside banner, ignore here
    if (e.target.closest('#fb-downloader-picker-bar')) return;

    e.preventDefault();
    e.stopPropagation();

    const post = hoveredPost || findPostElement(e.target);
    stopPostPicker();

    if (!post) {
      alert('No post detected at that position. Please try again.');
      return;
    }

    // Scan photos inside the selected post
    const imgs = Array.from(post.querySelectorAll('img')).filter(isEventPhoto);
    const photosMap = new Map();

    for (const img of imgs) {
      const bestUrl = extractBestPhotoUrl(img);
      if (!bestUrl) continue;
      const key = getPhotoKey(bestUrl);
      if (!photosMap.has(key)) {
        photosMap.set(key, {
          id: key,
          url: bestUrl,
          previewUrl: img.currentSrc || img.src
        });
      }
    }

    const photos = Array.from(photosMap.values());
    if (photos.length === 0) {
      alert('No photos found in this post.');
      return;
    }

    // Check if post has a "+N" indicator (meaning more photos exist in album)
    const hasMoreIndicator = Boolean(
      post.textContent.match(/\+\d+/) ||
      post.querySelector('[aria-label*="more photos" i]')
    );

    // Show in-page post download modal
    showPostModal(photos, hasMoreIndicator);
  }

  /* ==========================================================================
     3. IN-PAGE POST DOWNLOAD MODAL
     ========================================================================== */

  function showPostModal(photos, hasMoreIndicator) {
    // Remove existing modal if any
    const existing = document.getElementById('fb-downloader-modal-backdrop');
    if (existing) existing.remove();

    const today = new Date().toISOString().slice(0, 10);
    const defaultFolder = `FB_Event_Photos_${today}`;

    const backdrop = document.createElement('div');
    backdrop.id = 'fb-downloader-modal-backdrop';

    backdrop.innerHTML = `
      <div id="fb-downloader-modal">
        <div class="fb-modal-header">
          <h3>Download Post Photos (${photos.length} found)</h3>
          <button id="fb-modal-close-btn" class="fb-btn fb-btn-secondary" style="flex:0; padding:4px 10px;">✕</button>
        </div>
        <div class="fb-modal-body">
          ${
            hasMoreIndicator
              ? `<div class="fb-tip-box">
                  <strong>More photos available:</strong> Facebook only renders the first few preview thumbnails in the feed.
                  To get all 10+ photos in full original quality, click one photo to open Facebook's full-screen viewer, then use our <strong>Lightbox Collector</strong>!
                </div>`
              : ''
          }
          <div class="fb-form-group">
            <label for="fb-modal-folder-input">Save to Folder (in Downloads):</label>
            <input type="text" id="fb-modal-folder-input" value="${defaultFolder}" />
          </div>
          <div class="fb-form-group">
            <label>Selected Photos (${photos.length}):</label>
            <div class="fb-thumb-grid">
              ${photos
                .map(
                  (p, idx) => `
                <div class="fb-thumb-item selected" data-url="${encodeURIComponent(p.url)}">
                  <input type="checkbox" checked />
                  <img src="${p.previewUrl}" alt="Photo ${idx + 1}" loading="lazy" />
                </div>
              `
                )
                .join('')}
            </div>
          </div>
          <div class="fb-progress-container" id="fb-modal-progress">
            <div class="fb-progress-bar-bg">
              <div class="fb-progress-bar-fill" id="fb-modal-progress-bar"></div>
            </div>
            <div class="fb-progress-text" id="fb-modal-progress-text">Downloading...</div>
          </div>
        </div>
        <div class="fb-modal-footer">
          <button id="fb-modal-cancel-btn" class="fb-btn fb-btn-secondary">Cancel</button>
          <button id="fb-modal-download-btn" class="fb-btn fb-btn-primary">Download All (${photos.length})</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    // Close handlers
    const closeModal = () => backdrop.remove();
    document.getElementById('fb-modal-close-btn').addEventListener('click', closeModal);
    document.getElementById('fb-modal-cancel-btn').addEventListener('click', closeModal);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    // Checkbox toggling
    const thumbItems = backdrop.querySelectorAll('.fb-thumb-item');
    const updateCount = () => {
      const selected = backdrop.querySelectorAll('.fb-thumb-item input[type="checkbox"]:checked');
      const downloadBtn = document.getElementById('fb-modal-download-btn');
      downloadBtn.textContent = `Download Selected (${selected.length})`;
      downloadBtn.disabled = selected.length === 0;
    };

    thumbItems.forEach((item) => {
      const checkbox = item.querySelector('input[type="checkbox"]');
      checkbox.addEventListener('change', () => {
        item.classList.toggle('selected', checkbox.checked);
        updateCount();
      });
    });

    // Download button handler
    document.getElementById('fb-modal-download-btn').addEventListener('click', () => {
      const selectedItems = Array.from(
        backdrop.querySelectorAll('.fb-thumb-item input[type="checkbox"]:checked')
      ).map((cb) => decodeURIComponent(cb.closest('.fb-thumb-item').dataset.url));

      if (selectedItems.length === 0) return;

      const folderName = document.getElementById('fb-modal-folder-input').value.trim() || defaultFolder;

      // Show progress
      const progressContainer = document.getElementById('fb-modal-progress');
      const progressBar = document.getElementById('fb-modal-progress-bar');
      const progressText = document.getElementById('fb-modal-progress-text');
      const downloadBtn = document.getElementById('fb-modal-download-btn');

      progressContainer.style.display = 'block';
      downloadBtn.disabled = true;
      downloadBtn.textContent = 'Downloading...';

      // Send to background service worker
      chrome.runtime.sendMessage(
        {
          type: 'START_DOWNLOAD',
          photos: selectedItems,
          folderName: folderName,
          prefix: 'event_photo'
        },
        (response) => {
          if (response && response.status === 'started') {
            progressText.textContent = `Queued ${selectedItems.length} photos...`;
          }
        }
      );

      // Listen for progress
      const progressListener = (msg) => {
        if (msg.type === 'DOWNLOAD_PROGRESS') {
          const pct = Math.round((msg.current / msg.total) * 100);
          progressBar.style.width = `${pct}%`;
          progressText.textContent = `Downloading ${msg.current} of ${msg.total} photos (${pct}%)...`;
        } else if (msg.type === 'DOWNLOAD_COMPLETE') {
          progressBar.style.width = '100%';
          progressText.innerHTML = `<strong>Completed!</strong> Saved ${msg.successCount} photos into Downloads/<strong>${msg.folder}</strong>`;
          downloadBtn.textContent = 'Done!';
          chrome.runtime.onMessage.removeListener(progressListener);
        }
      };
      chrome.runtime.onMessage.addListener(progressListener);
    });
  }

  /* ==========================================================================
     4. AUTO-COLLECTOR
     ========================================================================== */

  function getActiveViewerImage() {
    // 1. Look for Facebook's media viewer image attribute
    const mediaVc = document.querySelector(
      'div[role="dialog"] img[data-visualcompletion="media-vc-image"], div[data-pagelet="MediaViewer"] img[data-visualcompletion="media-vc-image"], img[data-visualcompletion="media-vc-image"]'
    );
    if (mediaVc && isEventPhoto(mediaVc)) return mediaVc;

    // 2. Largest image inside active dialog
    const dialog = document.querySelector('div[role="dialog"]');
    if (dialog) {
      const imgs = Array.from(dialog.querySelectorAll('img')).filter(isEventPhoto);
      if (imgs.length > 0) {
        imgs.sort(
          (a, b) =>
            (b.naturalWidth || b.clientWidth || 0) * (b.naturalHeight || b.clientHeight || 0) -
            (a.naturalWidth || a.clientWidth || 0) * (a.naturalHeight || a.clientHeight || 0)
        );
        return imgs[0];
      }
    }

    // 3. Fallback: largest image on page if in photo URL
    if (window.location.href.includes('/photo')) {
      const allImgs = Array.from(document.querySelectorAll('img')).filter(isEventPhoto);
      if (allImgs.length > 0) {
        allImgs.sort(
          (a, b) =>
            (b.naturalWidth || b.clientWidth || 0) * (b.naturalHeight || b.clientHeight || 0) -
            (a.naturalWidth || a.clientWidth || 0) * (a.naturalHeight || a.clientHeight || 0)
        );
        return allImgs[0];
      }
    }

    return null;
  }

  function triggerNextPhoto() {
    // Method A: Dispatch ArrowRight keyboard event
    const keyEvent = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      code: 'ArrowRight',
      keyCode: 39,
      which: 39,
      bubbles: true,
      cancelable: true
    });
    window.dispatchEvent(keyEvent);
    document.dispatchEvent(keyEvent);

    // Method B: Click Facebook next button if present
    const nextButtons = Array.from(
      document.querySelectorAll('div[role="dialog"] [role="button"], [role="button"]')
    ).filter((el) => {
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      return (
        label.includes('next photo') ||
        label.includes('next image') ||
        label === 'next' ||
        label === 'see next'
      );
    });
    if (nextButtons.length > 0) {
      nextButtons[0].click();
    }
  }

  function showLightboxCollectorCard() {
    let card = document.getElementById('fb-downloader-collector-card');
    if (card) {
      card.style.display = 'block';
      updateCollectorCardUI();
      return;
    }

    card = document.createElement('div');
    card.id = 'fb-downloader-collector-card';
    card.innerHTML = `
      <div class="fb-card-title">
        <span>Auto-Collector</span>
        <button id="fb-collector-close-btn" style="background:none; border:none; color:#b0b3b8; font-size:16px; cursor:pointer;">✕</button>
      </div>
      <div class="fb-card-stats" id="fb-collector-stats">
        Collected: <strong id="fb-collector-count">${collectedPhotos.size}</strong> photos<br/>
        <span id="fb-collector-status">Ready to collect high-res photos</span>
      </div>
      <div class="fb-btn-group">
        <button id="fb-collector-toggle-btn" class="fb-btn fb-btn-primary">Auto-Collect</button>
        <button id="fb-collector-download-btn" class="fb-btn fb-btn-secondary" ${collectedPhotos.size === 0 ? 'disabled' : ''}>Download</button>
      </div>
    `;

    document.body.appendChild(card);

    document.getElementById('fb-collector-close-btn').addEventListener('click', () => {
      stopAutoCollector();
      card.remove();
    });

    document.getElementById('fb-collector-toggle-btn').addEventListener('click', () => {
      if (isAutoCollecting) {
        stopAutoCollector();
      } else {
        startAutoCollector();
      }
    });

    document.getElementById('fb-collector-download-btn').addEventListener('click', () => {
      stopAutoCollector();
      const photos = Array.from(collectedPhotos.values());
      if (photos.length > 0) {
        showPostModal(photos, false);
      }
    });

    // Capture the first photo currently visible
    captureCurrentViewerPhoto();
  }

  function captureCurrentViewerPhoto() {
    const img = getActiveViewerImage();
    if (img) {
      const bestUrl = extractBestPhotoUrl(img);
      if (bestUrl) {
        const key = getPhotoKey(bestUrl);
        if (!collectedPhotos.has(key)) {
          collectedPhotos.set(key, {
            id: key,
            url: bestUrl,
            previewUrl: img.currentSrc || img.src
          });
          updateCollectorCardUI();
          return key;
        }
      }
    }
    return null;
  }

  function updateCollectorCardUI() {
    const countEl = document.getElementById('fb-collector-count');
    const downloadBtn = document.getElementById('fb-collector-download-btn');
    if (countEl) countEl.textContent = collectedPhotos.size;
    if (downloadBtn) downloadBtn.disabled = collectedPhotos.size === 0;
  }

  function startAutoCollector() {
    if (isAutoCollecting) return;
    isAutoCollecting = true;
    autoCollectLoopDetectionSet.clear();

    const toggleBtn = document.getElementById('fb-collector-toggle-btn');
    const statusEl = document.getElementById('fb-collector-status');
    if (toggleBtn) {
      toggleBtn.textContent = 'Stop';
      toggleBtn.className = 'fb-btn fb-btn-danger';
    }
    if (statusEl) statusEl.textContent = 'Cycling through photos...';

    let unchangedCount = 0;
    let lastUrl = '';

    const step = () => {
      if (!isAutoCollecting) return;

      const img = getActiveViewerImage();
      if (!img) {
        unchangedCount++;
        if (unchangedCount > 3) {
          stopAutoCollector('No photo viewer detected. Stopped.');
          return;
        }
      } else {
        const bestUrl = extractBestPhotoUrl(img);
        const key = getPhotoKey(bestUrl);

        if (bestUrl === lastUrl) {
          unchangedCount++;
          if (unchangedCount > 3) {
            stopAutoCollector('Reached the end of the album!');
            return;
          }
        } else {
          unchangedCount = 0;
          lastUrl = bestUrl;

          // Check if we already visited this photo in this auto-collect run (loop detected)
          if (autoCollectLoopDetectionSet.has(key)) {
            stopAutoCollector('All photos in album/post collected (loop completed)!');
            return;
          }

          autoCollectLoopDetectionSet.add(key);
          collectedPhotos.set(key, {
            id: key,
            url: bestUrl,
            previewUrl: img.currentSrc || img.src
          });
          updateCollectorCardUI();
        }
      }

      // Step to next photo
      triggerNextPhoto();

      // Schedule next step (800ms gives Facebook enough time to load the next photo)
      autoCollectTimer = setTimeout(step, 800);
    };

    step();
  }

  function stopAutoCollector(statusMessage) {
    isAutoCollecting = false;
    if (autoCollectTimer) {
      clearTimeout(autoCollectTimer);
      autoCollectTimer = null;
    }

    const toggleBtn = document.getElementById('fb-collector-toggle-btn');
    const statusEl = document.getElementById('fb-collector-status');
    if (toggleBtn) {
      toggleBtn.textContent = 'Auto-Collect';
      toggleBtn.className = 'fb-btn fb-btn-primary';
    }
    if (statusEl && statusMessage) {
      statusEl.textContent = statusMessage;
    }
  }

  /* ==========================================================================
     5. IN-PAGE FLOATING ACTION BUTTON (FAB) & QUICK MENU
     ========================================================================== */

  function injectFab() {
    if (document.getElementById('fb-downloader-fab')) return;

    const fab = document.createElement('div');
    fab.id = 'fb-downloader-fab';
    fab.title = 'FB Bulk Photo Downloader';
    fab.innerHTML = `
      <svg viewBox="0 0 24 24">
        <path d="M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM17 13l-5 5-5-5h3V9h4v4h3z"/>
      </svg>
    `;

    const menu = document.createElement('div');
    menu.id = 'fb-downloader-menu';
    menu.innerHTML = `
      <div class="fb-menu-header">
        <span>Facebook Photo Downloader</span>
        <button id="fb-menu-close" style="background:none; border:none; color:#b0b3b8; cursor:pointer;">✕</button>
      </div>
      <button class="fb-menu-item" id="fb-action-pick-post">
        <strong>Select Post on Page</strong>
      </button>
      <button class="fb-menu-item" id="fb-action-lightbox">
        <strong>Lightbox Collector</strong>
      </button>
    `;

    document.body.appendChild(fab);
    document.body.appendChild(menu);

    fab.addEventListener('click', (e) => {
      e.stopPropagation();
      menu.classList.toggle('visible');
    });

    document.getElementById('fb-menu-close').addEventListener('click', () => {
      menu.classList.remove('visible');
    });

    document.getElementById('fb-action-pick-post').addEventListener('click', () => {
      menu.classList.remove('visible');
      startPostPicker();
    });

    document.getElementById('fb-action-lightbox').addEventListener('click', () => {
      menu.classList.remove('visible');
      showLightboxCollectorCard();
    });

    document.addEventListener('click', (e) => {
      if (!menu.contains(e.target) && e.target !== fab) {
        menu.classList.remove('visible');
      }
    });
  }

  // Inject FAB once DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectFab);
  } else {
    injectFab();
  }

  /* ==========================================================================
     6. EXTENSION MESSAGE LISTENER
     ========================================================================== */

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.type === 'START_PICKER') {
      startPostPicker();
      sendResponse({ status: 'picker_started' });
      return true;
    }

    if (request.type === 'START_LIGHTBOX_COLLECTOR') {
      showLightboxCollectorCard();
      sendResponse({ status: 'collector_opened' });
      return true;
    }
  });
})();
