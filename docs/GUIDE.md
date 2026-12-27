# How to use the Music Library

- [Listening](#listening): for everyone, nothing to install
- [Setting up](#setting-up): once, for the owner
- [Everyday use](#everyday-use): collect, check, listen and rate
- [Channels and bookmarks](#channels-and-bookmarks)
- [Duplicates](#duplicates)
- [On a phone](#on-a-phone)
- [All the tools](#all-the-tools)
- [When something doesn't work](#when-something-doesnt-work)
- [Who can see what](#who-can-see-what)
- [Making your own](#making-your-own)

## Listening

Open **https://proj-yeet.github.io/yt-music-library/**. No account needed.

1. Pick a category, stars or a length on the left. On a phone, ☰ opens the filters.
2. Press **▶ Play**, **🔀 Shuffle** or **✨ Shuffle unheard**, which leaves out what you heard in the
   last week.
3. **🔗 Share** copies a link with your filters in it.

Everything else is in the [README](../README.md#using-it).

## Setting up

This is for the owner, in the desktop browser that is signed in to YouTube and has the music
bookmarks (Brave here; other Chromium browsers should work the same way).

| | What | What it's for |
|---|---|---|
| 1 | [Tampermonkey](https://www.tampermonkey.net/) | runs the scripts below |
| 2 | [YouTube Channel Playlist Collector](https://github.com/ProJ-Yeet/yt-channel-playlist-collector#install), 3.68.0 or newer | all the work on YouTube |
| 3 | YCFP Library Bridge (`ytml-bridge.user.js`, same repo) | lets the script read and save the library |
| 4 | YCFP Bookmarks Bridge (`bookmarks-bridge.user.js`, same repo) | lets New songs read the bookmarks |
| 5 | YCFP Bookmarks Mover (`bookmarks-mover-extension` folder, same repo), 1.5.0 or newer | connects this site to YouTube and to the bookmarks |

1. Install the three scripts in Tampermonkey.
2. In `brave://extensions`, turn on **Developer mode**, press **Load unpacked** and pick the
   `bookmarks-mover-extension` folder. After an update, press the reload arrow on it there.
3. In `brave://extensions`, open Tampermonkey's **Details** and turn on **Allow access to file URLs**.
   New songs needs it to read the bookmarks file.
4. Open the site and **Sign in** with Google once. **📺 Channels**, **🧹 Duplicates** and **🧰 Tools**
   appear at the top.
5. Reload any YouTube tabs that were already open.

To check it: open **📺 Channels**. It should say *🟢 Live with this browser's bookmarks, and shared
with your other devices.*

### The bookmark folders

The site works on one folder, `Bookmarks bar / Music / Youtube`:

| Folder | Meaning |
|---|---|
| `Done` | waiting: **Pull batch** takes channels from here |
| `Done / Final` | watched: **New songs** checks these for new uploads |
| anything else | yours to use as you like |

## Everyday use

### 1. Collect

- **🧰 Tools → 🆕 New songs** finds what the channels in `Done / Final` uploaded since the last
  check. A channel seen for the first time is only noted: its next uploads are the first ones
  collected.
- **🧰 Tools → 📥 Pull batch** takes everything by the next channels in `Done` (10 unless you change
  it), then moves their bookmarks to `Done / Final`. It offers a review tab, where you accept or
  reject each channel, or **Skip review** to take the first ones.
- **🧰 Tools → ⊞ Collect channels** takes everything by the channels you name.

![New songs, running on the site](new-songs.jpg)

Leave **Into "New batch"** ticked. Songs already in the library are skipped. The first time, New
songs asks where the bookmarks file is; it remembers the answer.

The work happens in a background YouTube tab, so leave that tab open. **Hide** puts the tool away
while it runs and 🧰 Tools brings it back. The tool's own **×** stops it.

### 2. Check for duplicates

When songs were collected, **🧹 Check them for duplicates** compares them with the library.

### 3. Listen and rate

Press **🆕 New batch**. While a song plays:

- a **category** or **stars** adds it to the library
- **✕ Not this one** turns it down, and later collects skip it

New batch shows the newest 1,500 at a time. The rest follow as you work through them.

### 4. Let YouTube catch up

Ratings and deletions reach your YouTube playlists by themselves, about every 10 minutes while a
YouTube tab is in front. For right now, use **🧰 Tools → ⟳ Sync with YouTube now**.

### Moved something by mistake?

**📜 Log** at the top has every change, newest first. Press **↩ Undo** on it, or tick several and undo
them together. **↪ Redo** brings a change back. YouTube follows on the next sync.

## Channels and bookmarks

**📺 Channels** shows the bookmarks themselves. Move, add or remove a channel here and it happens in
the browser. Change a bookmark in the browser and it shows here at once.

- **Add** takes a channel link or an `@handle`.
- Tick channels to move, remove or collect them together.
- **↩ Undo removal** puts back what you last removed.
- **♫ 12** beside a channel means 12 of its songs are in the library. Click it to see them.

## Duplicates

![Duplicates](duplicates.jpg)

The library is scanned in the background, so **🧹 Duplicates** opens with results. A check runs every
3 hours. It scans when there are 100 or more new songs, or once a week. **Scan now** compares the
library as it is this minute.

| Match | Finds |
|---|---|
| Same title + length | sure matches, a good place to start |
| Similar title, same length | mostly re-uploads |
| Similar versions | official, lyric and audio variants: guesses, so listen first |

- The copy worth keeping is listed first: approved, then most stars, then the one you had longest.
- Only ticked songs are deleted, and only when you press **🗑 Delete ticked**. In the two "similar"
  modes nothing you rated is ticked for you; **Tick suggested** does that.
- **⚠ different channels** often means two songs that share a name.
- **Not duplicates** hides a group for good.

Deleted one by mistake? Once it is off YouTube, **🧰 Tools → 📜 History** can put it back with its
rating.

## On a phone

Sign in with the same Google account. You can listen, rate, find duplicates and arrange channels.

- Channel changes wait (⏳) and are made the next time the site is open in the browser that has the
  bookmarks.
- 🧰 Tools needs that browser, so collecting is not possible from the phone.

## All the tools

| Group | Tools |
|---|---|
| Collect | New songs, Pull batch, Collect channels |
| Clean up | Dedupe playlists, Unavailable, Dead videos, History |
| One playlist | Copy, Add / remove links, Remove Shorts, Remove a channel (pick the playlist first) |
| Bookmarks | Bookmark channels, Bookmark dupes, Sort bookmarks, Binge → Watch later |
| Library | Sync with YouTube now, Library, Collector settings |

**🧹 Duplicates** covers the library. **Dedupe playlists** covers any YouTube playlist, also ones
outside it.

## When something doesn't work

| What you see | What to do |
|---|---|
| No 📺 🧹 🧰 buttons | Sign in with the owner's Google account |
| The tools are greyed out | Reload the extension in `brave://extensions` (1.5.0 or newer), then this page |
| "The YouTube tab opened, but the … script did not answer" | Check that Tampermonkey is on and the script is 3.68.0 or newer |
| "You are not signed in to YouTube in this browser" | Sign in on YouTube, then try again |
| "The YouTube tab was closed, so this tool has stopped" | Start the tool again |
| New songs cannot read the bookmarks file | Turn on **Allow access to file URLs** for Tampermonkey and check the path in the form |
| "Another tool is still running in the YouTube tab" | Press **YouTube tab ↗** and close the tool there |
| YouTube says it is limiting requests | Wait 30 to 60 minutes, then run it again |
| Ratings don't reach the YouTube playlists | **🧰 Tools → ⟳ Sync with YouTube now** shows what is going wrong |
| The background scan looks old | On GitHub, **Actions → Duplicate scan**: enable it again if it was paused, or press **Run workflow** |

## Who can see what

| | Visitors | Owner |
|---|---|---|
| The library, its ratings and the duplicate scan | can see | can change |
| The copy of the channel bookmarks | no | yes |
| 📺 🧹 🧰 | not shown | yes |
| Reporting a video as dead | yes | reads and clears the reports |

The database itself enforces this ([`firestore.rules`](../firestore.rules)); hiding the buttons is only
tidiness. The tools use the owner's own YouTube sign-in, inside the owner's browser. The site never
receives it.

The key in `js/firebase-config.js` is public by design: it says which database to use and gives nobody
access.

## Making your own

The code is free to reuse, but it is built around one library. Besides the
[README's steps](../README.md#how-it-works) you need to change:

- `js/firebase-config.js`: your Firebase project
- `firestore.rules`: your email in place of `OWNER_EMAIL`. Publish them in the Firebase console, and
  don't commit your email.
- `js/channels.js`: `ROOT`, `INBOX` and `WATCHED`, if your bookmark folders differ
- `js/dupes.js`: `SAVED`, the address of your own scan results
- in the userscript repo: `LIB_SITE` and `LIB_STAGE` (your site and review playlists), the project and
  site address in `ytml-bridge.user.js`, and the site address in the extension's `background.js` and
  `manifest.json`
