# Music Library

<p>
  <a href="https://proj-yeet.github.io/yt-music-library/"><img alt="Open the site" src="https://img.shields.io/badge/open-the%20library-e0457b?style=for-the-badge"></a>
  <a href="https://github.com/ProJ-Yeet/yt-channel-playlist-collector"><img alt="Companion userscript" src="https://img.shields.io/badge/userscript-collector-e8743b?style=for-the-badge"></a>
  <a href="https://ko-fi.com/projyeet"><img alt="Support me on Ko-fi" src="https://ko-fi.com/img/githubbutton_sm.svg" height="28"></a>
</p>
<p>
  <a href="https://www.youtube.com/@proj-yeet"><img alt="YouTube" src="https://img.shields.io/badge/youtube-ProJ--Yeet-ff0000?style=for-the-badge&logo=youtube&logoColor=white"></a>
  <a href="https://discord.gg/htkpNjk5yq"><img alt="Discord" src="https://img.shields.io/badge/discord-join%20us-5865f2?style=for-the-badge&logo=discord&logoColor=white"></a>
</p>

My YouTube music collection as a website anyone can open. Every song has a category, a 1–5
star rating and a couple of flairs. Pick what you're in the mood for and it plays right there.

**https://proj-yeet.github.io/yt-music-library/**

![The library: filters on the left, songs with their category letter and stars](docs/site.jpg)

The ratings come from the **[YouTube Channel Playlist Collector](https://github.com/ProJ-Yeet/yt-channel-playlist-collector)**
userscript. Rate a song on YouTube and it appears here a second later, already sorted into its
playlist.

### Why support it

It's free and will stay free, written by one person in spare time. If you've found some good
music through it, a coffee on [Ko-fi](https://ko-fi.com/projyeet) is appreciated, never
required. Suggestions are welcome on [Discord](https://discord.gg/htkpNjk5yq).

**New here, or setting it up? Read the [guide](docs/GUIDE.md).**

## Using it

- **Filter** by category, stars, Long (over 15 min), Secondary, length or a search. The numbers
  on the chips tell you how many songs each choice adds.
- **Sort** by date added, date listened, views, stars, title, channel or length, each both ways, or
  at random. Listened dates are the songs you played here in this browser. View counts come from the
  userscript (3.71.0+, with Library Bridge 1.4.0+), which refreshes them every few days.
- **▶ Play** goes in order, **🔀 Shuffle** is a plain shuffle, and **✨ Shuffle unheard** is
  explained below.
- **🔗 Share** copies a link with your filters in it. Your friend opens exactly that playlist.
- **Open on YouTube** opens the first 50 songs as a temporary YouTube playlist.
- Keys: Space to pause, ← → for previous/next, Ctrl + ← → to seek 5 s, 0–9 to jump.

Some videos aren't allowed to play outside YouTube. Those are skipped.

Close the tab with something playing and open the site again (without a link): the same queue and
filters come back, on the song you were at and paused there. Press ▶ to carry on. Closing the
player with ✕ ends it for good.

**On a phone** the music keeps going when you switch apps or turn the screen off, with play,
pause and next on the lock screen. Phones normally pause a page's video in the background, so the
site keeps itself awake with a silent audio track and restarts the song if the phone pauses it. If
your browser still stops it (iOS Safari does), use Brave and turn on background play in its media
settings.

**🎧 Review run** (owner only) is for going over the ratings by ear. It shuffles the songs shown
once and plays each one once, skipping ones already approved. The player shows the song's letter
and stars so you can fix them as it plays, and **✅ Approve** ticks off everything you heard in one
go. Your place in the run is kept in the browser and the approvals in the library, so you can stop
and pick it up days later. The **Reviewed** filter shows how far you are.

**✏️ Bulk edit** (owner only) turns on selecting. Click songs (shift-click for a range), take
every song the filters match with **Select all shown**, or add whole channels with **By channel…**.
The selection stays when you change the filters, so criteria can be combined (all 3★ Relax plus
two channels, say). Then set stars, category, Long / Secondary, **✅ Approve** or **🗑 Delete** them
all at once. Edits keep approvals. The selection clears once a change is saved.

**📜 Log** (owner only) lists every rating change, add and delete, single or in bulk, made here or on
YouTube. Search it by title, channel or rating, or filter by kind, single or bulk, from, to, date and
undone or not. **↩ Undo** and **↪ Redo** work on one change or on all the ticked ones, and
**✏️ Change** shows the songs with their rating now, to change one or all of them together. A song you
changed again later is left alone unless you say otherwise. Approvals and cut parts aren't logged. The
log is in `private/`, which only the owner can read. Changes made on YouTube need userscript 3.69.0
and Library Bridge 1.3.0.

**🗑 Delete from library** (owner only, in a song's letter menu, or in bulk) removes a song. It
disappears from the site at once; the userscript takes it out of its YouTube playlist on its next
sync and then drops the record (needs userscript 3.65.0 and Library Bridge 1.2.0).

**🧰 Tools** (owner only) runs the userscript's tools from here: **🆕 New songs** and **📥 Pull
batch** collect into New batch, where you listen and rate, and the rest clean up playlists, undo
removals, tidy bookmarks and sync. They need your YouTube session, so they run in a background
YouTube tab and only in the browser that has the userscript (3.68.0+) and its Bookmarks Mover
extension (1.5.0+). Hiding a tool leaves it running.

**🧹 Duplicates** (owner only) finds the same song twice in the library and in the songs waiting
for review. It works on any device. The library is scanned in the background on GitHub, so the
results are there when you open it: the [scan](.github/workflows/dupes.yml) looks every 3 hours
and runs after 100 or more new songs, or once a week. **Scan now** compares it on the spot. The best copy of each is listed first; in the similar-title
modes nothing you rated is ticked for you. **Not duplicates** is remembered, and shared with the
userscript's own Dedupe.

**📺 Channels** (owner only) is the music folder of your browser's bookmarks. In the browser that
has them it works on the bookmarks themselves, both ways and at once. Elsewhere it shows a private
copy; changes made there are carried out the next time the site is open in that browser. The copy
is in `private/bookmarks`, which only the owner can read, and needs the `private` rule in
[`firestore.rules`](firestore.rules) to be published.

**🪦 Dead videos** lists songs that died on YouTube (deleted, private, blocked). They're out of
their playlist but kept here with the date, the reason and where they were, plus a link to search
for another upload. **📋 Copy report** gives the list as text. When your browser finds a video that looks dead (a blank thumbnail, or the
player refuses it), the site quietly reports it; the owner's userscript checks each report before
anything is removed. Reports can be filed by anyone but only read by the owner (see
[`firestore.rules`](firestore.rules)).

### Shuffle unheard

Songs you heard in the last 7 days (change it in ⚙) wait until everything else has played.
After that, the longer it's been since you heard a song, the more likely it is to come up.
Each song's wait is also stretched by a random 0–50%, so a batch you heard together on Monday
doesn't come back together the next Monday. What you've heard is kept in your own browser, so
everyone gets their own.

## Categories

| Vocal | Instrumental | Misc |
|---|---|---|
| **S** Song: normal songs | **M** Music: instrumental | **Mc** Minecraft: Minecraft parodies |
| **Sl** Slow: slow tempo songs | **R** Relax: instrumental BGM | **H** Hololive: Hololive (any VTuber) originals/covers |
| **So** Soft: soothing songs without a beat | **Lo** Lofi: instrumental BGM with beats | **V** Vocaloid: Vocaloid originals/covers |
| **A** Acoustic: songs with acoustic instruments, like guitar or piano | **E** Electric: EDM | **C** Classical: classical music |
| | **Ep** Epic: epic music | **Ro** Rock: heavy electric guitars |

Flairs: **Long** (automatic past 15 minutes), **2nd** (Secondary: has parts most listeners might not
enjoy, an acquired taste) and **Pop** (really popular pop songs). Long and Secondary pick the YouTube
playlist; Pop only shows and filters.

## How it works

A static page (plain JS, no build) on GitHub Pages, reading a Firestore database in real time.
Anyone can read it. Only my Google account can change it, which is enforced by
[`firestore.rules`](firestore.rules).

The library is split over 32 documents, so a visit costs about 33 reads, and Firebase's free
tier allows 50,000 a day. A song record is short: title, channel, duration, category, stars,
flairs, and which YouTube playlist it sits in.

Want your own? Make a Firebase project (Firestore + Google sign-in, with your Pages domain
authorised). Put its config in `js/firebase-config.js` and your email in `firestore.rules`,
then host the folder anywhere. Tests: `npm test`.

## Credits

- The idea of a better shuffle for YouTube playlists in a web player, and the keyboard
  shortcuts, come from [playlistShuffle](https://github.com/imagevars/playlistShuffle) by
  imagevars. No code was copied.
- [YouTube IFrame Player API](https://developers.google.com/youtube/iframe_api_reference) and
  [Firebase](https://firebase.google.com/).
- Built with help from Claude (Anthropic).

Licensed under [MIT](LICENSE).
