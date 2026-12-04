# SocialSnap

A lightweight Chrome extension built specifically for downloading multi-photo posts from Facebook in bulk. Works 100% locally, and no data is collected. Project is not affiliated with Meta, and is intended for personal use cases like downloading event related photos.

## Ways to Download Photos

### Method 1: Select Post on Page (For feed posts with a few photos)
Use this when you are scrolling through an event page, group, or feed and see a post with photos:
1. Click the **SocialSnap** icon in your toolbar (or click the floating green download button on the bottom right of Facebook).
2. Click **"Select Post on Page"**.
3. Hover your mouse over the post that contains the photos (the post will highlight with a blue border).
4. Click the post.
5. A window pops up showing thumbnails of the photos found.
6. Enter a folder name and click **"Download All"**.

---

### Method 2: Auto-Collector (For downloading high-resolution photos)
1. Click on the first photo of the post or album to open Facebook's **full-screen photo viewer**.
2. Click the extension icon and select **"Viewer Auto-Collector"** (or use the floating in-page widget).
3. Click **"Auto-Collect"**.
4. The extension will automatically step through the photos using the Right Arrow key, record each unique high-resolution photo URL, and automatically stop when all photos have been collected!
5. Click **"Download"** to save all high-resolution photos into your designated subfolder.

---

## Where Do Downloaded Photos Go?

Photos are saved into your default Chrome Downloads directory inside the subfolder you specify:
```text
C:\Users\<YourUser>\Downloads\<FolderName>\event_photo_001.jpg
C:\Users\<YourUser>\Downloads\<FolderName>\event_photo_002.jpg
...
```

> If Chrome asks where to save every individual file, you can turn that off in:
> `chrome://settings/downloads` -> Toggle **OFF** *"Ask where to save each file before downloading"*.