# Amazon Photo Downloader

A Windows app that downloads your Amazon Photos library, as original files, to a folder, external drive or network drive.

![The app window during a download, showing the account, destination and progress](docs/screenshot.png)

- Downloads photos, videos and any other files in your library
- Arranges them by date taken, by your Amazon folders, or all in one folder
- Checks every file against the size and checksum Amazon lists for it
- Picks up where it left off if you stop it or it is interrupted
- Never changes your Amazon library and never overwrites files you already have

> This is an unofficial app and is not connected with Amazon. Amazon has no public API for Photos, so the app uses the same private endpoints as the Amazon Photos website. Amazon can change them without notice.

## Requirements

- 64-bit Windows 10 or 11
- An Amazon account with Amazon Photos
- Enough free space for the library (the app checks before it starts)
- To run from source or build the app: [Node.js](https://nodejs.org/) 22.12 or later, and [Git](https://git-scm.com/)

## Install and run

### From source

```powershell
git clone https://github.com/Kokovec/Amazon_Photo_Downloader.git
cd Amazon_Photo_Downloader
npm install
npm start
```

In VS Code, you can open `Amazon_Photo_Downloader.code-workspace` and press F5 instead of running `npm start`.

### As a Windows app

After `npm install`, build it with:

```powershell
npm run dist
```

This creates two files in `dist/`. Use either one:

| File | Use it to |
| --- | --- |
| `AmazonPhotoDownloader-Setup-<version>.exe` | Install the app on a PC |
| `AmazonPhotoDownloader-Portable-<version>.exe` | Run the app without installing it |

The files are not code-signed, so Windows may show a warning when you open them. The PC you run them on does not need Node.js.

## Configure

All settings are in the app window. There are no configuration files to edit and no API keys to get.

| Setting | What to choose |
| --- | --- |
| **Amazon site** | The site your account belongs to: US, Canada, UK, Germany, France, Italy, Spain, Japan or Australia |
| **Sign in** | Opens Amazon's own sign-in page |
| **Save to** | The destination folder. Network folders such as `\\server\share\Photos` also work |
| **Arrange files by** | See the table below |
| **Include** | Photos, videos and other files. "Other files" is off by default |

| Arrange files by | Example result |
| --- | --- |
| Year and month taken | `2015\10\20151026_140429.jpg` |
| My Amazon Photos folders | `Trips\Rome\20151026_140429.jpg` |
| Everything in one folder | `20151026_140429.jpg` |

The app remembers the site, destination and arrangement.

## Download your library

1. Choose your Amazon site and click **Sign in**. The window closes by itself once you are signed in.
2. Click **Choose folder**, and pick how to arrange the files.
3. Click **Scan library** to see how many files you have and how much space they need.
4. Click **Download**.

Click **Stop** at any time. The next time you click **Download**, finished files are skipped and the rest are fetched. You can also run it again later to get only what is new.

Before you delete anything from Amazon, compare the counts with Amazon Photos, open a few files from different years, and make a second copy.

## How it works

1. **Sign-in.** You sign in on Amazon's page inside the app. The app does not read or store your password. It uses the resulting Amazon session cookies, which stay on your PC until you click **Sign out**.
2. **Listing.** Amazon returns at most 9,999 results for any search. For a larger library, the app splits the search by upload date until each part is small enough to read in full. It warns you if it receives fewer files than Amazon counted.
3. **Downloading.** Four files download at a time. Temporary problems, such as a dropped connection, are retried.
4. **Checking.** A file gets its final name only after its size and MD5 checksum match Amazon's. Its modified date is set to the date taken, or to the upload date if that is unknown.
5. **Recording.** Each finished file is noted in the destination folder, which is how the app knows what to skip.

If two files would have the same name, or a different file is already there, the new one gets its Amazon ID added to the name.

### Where things are stored

| Location | Contents |
| --- | --- |
| `<destination>\.amazon-photo-downloader\manifest.jsonl` | Record of finished files. Keep it, or the next run has to check existing files again |
| `<destination>\.amazon-photo-downloader\failed.txt` | Files that failed in the last run, if any |
| `<destination>\.amazon-photo-downloader\*.part` | Downloads in progress |
| `%APPDATA%\Amazon Photo Downloader` | App settings and the Amazon session. Do not share this folder |

## Limitations

- Trash, Family Vault and albums other people shared with you are not included.
- The app does not record which album a photo was in.
- If you change the arrangement later, files you already downloaded stay where they are.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| "Amazon sign-in has expired" | Click **Sign out**, sign in again, then click **Download** to resume |
| Some files failed | Click **Download** to retry them. `failed.txt` gives the reason for each one |
| "Not enough space" | Free up space or choose another drive |
| The scan lists fewer files than Amazon reported | Scan again before you treat the download as complete |
| Sign-in or scanning stops working altogether | Amazon may have changed its website. The code that would need updating is in `src/lib/client.js` |

## Development

| Command | Purpose |
| --- | --- |
| `npm start` | Run the app |
| `npm test` | Run the tests. They use a simulated Amazon, so no account is needed |
| `npm run dist` | Build the installer and portable app |

The app is built with [Electron](https://www.electronjs.org/).

| File | Purpose |
| --- | --- |
| `src/main.js` | Windows, sign-in, settings, and running scans and downloads |
| `src/preload.js` | Connects the interface to the main process |
| `src/renderer/` | The interface |
| `src/lib/client.js` | All requests to Amazon |
| `src/lib/lister.js` | Lists the whole library |
| `src/lib/downloader.js` | Downloads, checks and resumes |
| `src/lib/paths.js` | File names and folder arrangement |

## License

Free to use, change and share under the [MIT License](LICENSE).

## Credits

Details of Amazon's endpoints came from [trevorhobenshield/amazon_photos](https://github.com/trevorhobenshield/amazon_photos).
