// Thin wrapper over the YouTube IFrame Player API.

let apiReady = null;
function loadApi() {
  if (!apiReady) {
    apiReady = new Promise((resolve) => {
      if (window.YT && window.YT.Player) return resolve();
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.append(s);
    });
  }
  return apiReady;
}

// Error codes: 2 bad id, 5 HTML5 error, 100 removed/private,
// 101/150/151/152/153 embedding not allowed (often region or label restrictions).
export const UNPLAYABLE = new Set([2, 5, 100, 101, 150, 151, 152, 153]);

// A song that has not moved for this long while it should be playing is
// stuck: usually the embed waiting on an ad that an ad blocker removed (it
// spins at 0:00 forever and never reports an error).
const STUCK_MS = 20000;

export class Player {
  constructor(mount, { onEnded, onError, onState, onTick, onStuck } = {}) {
    this.mount = mount;
    this.cb = { onEnded, onError, onState, onTick, onStuck };
    this.yt = null;
    this.ready = null;
    this.timer = null;
    this.id = null;
    this.loads = 0;
    // Cut parts, [[start, end], …] in seconds, skipped while playing.
    // cutMode: 'skip', 'off', or 'edit' (the cut editor is open: a cut that
    // runs to the end pauses there instead of moving on to the next song).
    this.cuts = [];
    this.cutMode = 'skip';
    this.cutTimer = setInterval(() => this._skipCut(), 200);
  }

  setCuts(cuts) { this.cuts = cuts || []; }

  _skipCut() {
    if (this.cutMode === 'off' || !this.cuts.length || !this.yt || !this.yt.getCurrentTime) return;
    const s = this.yt.getPlayerState();
    if (s !== 1 && s !== 3) return;
    const t = this.yt.getCurrentTime() || 0;
    const c = this.cuts.find(([a, b]) => t >= a && t < b - 0.3);
    if (!c) return;
    const dur = this.yt.getDuration() || 0;
    if (dur > 0 && c[1] >= dur - 1) {
      // Cut to the end: the song is over. Paused first, so it cannot play on
      // into the cut while the next one loads (or when there is no next one).
      this.yt.pauseVideo();
      if (this.cutMode !== 'edit' && this.endedLoad !== this.loads && this.cb.onEnded) {
        this.endedLoad = this.loads;
        this.cb.onEnded();
      }
      return;
    }
    // A seek can land a hair short of where it was sent: try each target once a second at most.
    if (this.lastCut && this.lastCut.to === c[1] && Date.now() - this.lastCut.at < 1000) return;
    this.lastCut = { to: c[1], at: Date.now() };
    this.yt.seekTo(c[1], true);
  }

  play(videoId, start = 0) { return this._load(videoId, true, start); }
  // Load without playing: a queue restored after a reload waits for ▶.
  cue(videoId, start = 0) { return this._load(videoId, false, start); }

  async _load(videoId, autoplay, start) {
    this.id = videoId;
    this.loads++;
    this._startTimer();
    await loadApi();
    if (this.id !== videoId) return; // stopped or changed song while the API was loading
    start = Math.max(0, Math.floor(start || 0));
    if (!this.yt) {
      this.ready = new Promise((resolve) => {
        const el = document.createElement('div');
        this.mount.replaceChildren(el);
        this.yt = new window.YT.Player(el, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: { autoplay: autoplay ? 1 : 0, start, rel: 0, playsinline: 1, modestbranding: 1 },
          events: {
            onReady: () => { this._applyVolume(); if (autoplay) this.yt.playVideo(); resolve(); },
            onStateChange: (e) => this._state(e.data),
            onError: (e) => this.cb.onError && this.cb.onError(e.data),
          },
        });
      });
      await this.ready;
    } else {
      await this.ready;
      if (autoplay) this.yt.loadVideoById({ videoId, startSeconds: start });
      else this.yt.cueVideoById({ videoId, startSeconds: start });
    }
  }

  // Throw the embed away and load the current song in a fresh one.
  rebuild() {
    const id = this.id;
    this.stop();
    return this.play(id);
  }

  _state(s) {
    if (this.cb.onState) this.cb.onState(s);
    if (s === 0 && this.cb.onEnded) this.cb.onEnded();
  }

  _startTimer() {
    clearInterval(this.timer);
    let lastT = -1;
    let lastMove = Date.now();
    this.timer = setInterval(() => {
      const ok = this.yt && this.yt.getCurrentTime;
      const t = ok ? this.yt.getCurrentTime() || 0 : 0;
      const s = ok ? this.yt.getPlayerState() : -1;
      // Paused (2), ended (0) or cued (5) is not stuck; playing only counts when time moves.
      if (s === 2 || s === 0 || s === 5 || (s === 1 && t !== lastT)) lastMove = Date.now();
      // Some embeds (Shorts) loop back to 0:00 instead of reporting "ended": treat the wrap as the end.
      const dur = ok ? this.yt.getDuration() || 0 : 0;
      if (s === 1 && dur > 0 && lastT >= dur - 2 && t < 1.5 && this.cb.onEnded) {
        lastT = -1;
        this.cb.onEnded();
        return;
      }
      lastT = t;
      if (Date.now() - lastMove > STUCK_MS && this.cb.onStuck) {
        lastMove = Date.now();
        this.cb.onStuck();
      }
      if (ok && this.cb.onTick) this.cb.onTick(t, this.yt.getDuration() || 0);
    }, 1000);
  }

  toggle() {
    if (!this.yt || !this.yt.getPlayerState) return;
    if (this.yt.getPlayerState() === 1) this.yt.pauseVideo(); else this.yt.playVideo();
  }

  seekBy(sec) {
    if (!this.yt || !this.yt.getCurrentTime) return;
    this.yt.seekTo(Math.max(0, this.yt.getCurrentTime() + sec), true);
  }

  seekTo(sec) {
    if (this.yt && this.yt.seekTo) this.yt.seekTo(Math.max(0, sec), true);
  }

  duration() {
    return this.yt && this.yt.getDuration ? this.yt.getDuration() || 0 : 0;
  }

  seekFraction(f) {
    if (!this.yt || !this.yt.getDuration) return;
    this.yt.seekTo(this.yt.getDuration() * f, true);
  }

  stop() {
    clearInterval(this.timer);
    if (this.yt && this.yt.destroy) this.yt.destroy();
    this.yt = null;
    this.ready = null;
    this.id = null;
  }

  isPlaying() {
    return !!(this.yt && this.yt.getPlayerState && this.yt.getPlayerState() === 1);
  }

  // 0-100; kept here so a rebuilt embed starts at the same level.
  setVolume(v) {
    this.vol = v;
    this._applyVolume();
  }

  _applyVolume() {
    if (this.vol == null || !this.yt || !this.yt.setVolume) return;
    this.yt.setVolume(this.vol);
    if (this.vol === 0) this.yt.mute(); else this.yt.unMute();
  }

  pause() { if (this.yt && this.yt.pauseVideo) this.yt.pauseVideo(); }
  resume() { if (this.yt && this.yt.playVideo) this.yt.playVideo(); }
}
