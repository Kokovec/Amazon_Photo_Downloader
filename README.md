# Amazon Photo Downloader

A Windows app that signs in to your Amazon Photos library and downloads the original files to a folder or drive you choose.

## Run

```
npm install
npm start
```

Or open `Amazon_Photo_Downloader.code-workspace` in VS Code and press F5.

`npm test` runs the tests. `npm run dist` builds an installer and a portable `.exe` into `dist/`.

## Use

1. Pick your Amazon site and sign in. This is Amazon's own page: the app never sees your password.
2. Choose a folder and how to arrange the files.
3. **Scan library** shows what is there. **Download** fetches it.

You can stop at any time. The next download skips files that are already complete.

## How it behaves

- Each file is checked against Amazon's size and MD5 checksum before it gets its final name.
- Files already in the folder are never overwritten. The app only reads from Amazon.
- Your progress is recorded in `.amazon-photo-downloader` inside the download folder. Files that failed are listed there in `failed.txt`.
- The file's modified date is set to the date taken, or to the upload date if that is unknown.

## Limits

- Amazon has no public API for Photos. The app uses the website's private endpoints, which can change without notice. All of them are in `src/lib/client.js`.
- It covers your own library. Trash, Family Vault and albums shared by other people are not included.
- Album membership is not saved.

## Code

| File | Purpose |
| --- | --- |
| `src/main.js` | Windows, sign-in, settings, running jobs |
| `src/lib/client.js` | Amazon requests |
| `src/lib/lister.js` | Lists the whole library, past Amazon's 9,999-result limit |
| `src/lib/downloader.js` | Downloads, verification, resume |
| `src/lib/paths.js` | File names and folder layout |
| `src/renderer/` | The interface |

The endpoint details were learned from [trevorhobenshield/amazon_photos](https://github.com/trevorhobenshield/amazon_photos).
