import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { VodPlayInfo } from '../types/media';
import type { VodPlayerMode } from './vod/SplitPlayButton';
import { Bridge } from '../services/tauri-bridge';
import './TVBoxPage.css';
import './YouTubePage.css';

/** Bigger forward buffer for YouTube so 快进 / short forward seeks land in
 *  already-downloaded data instead of waiting on a new request. */
async function boostYoutubeBuffer() {
  try {
    await Bridge.setProperty('demuxer-readahead-secs', 120);
    await Bridge.setProperty('cache-secs', 120);
    const cur = Number(await Bridge.getProperty('demuxer-max-bytes').catch(() => 0)) || 0;
    if (cur < 400 * 1024 * 1024) await Bridge.setProperty('demuxer-max-bytes', '400MiB');
  } catch { /* player not ready; best effort */ }
}

/**
 * YouTube section: search (or paste a channel / playlist / video URL) through the
 * bundled yt-dlp, then play the watch URL. The embedded mpv player resolves
 * YouTube itself via its ytdl hook, so no stream URL extraction happens here.
 */

interface YoutubeItem {
  id: string;
  title: string;
  url: string;
  channel?: string | null;
  duration?: number | null;
  thumbnail?: string | null;
  viewCount?: number | null;
  timestamp?: number | null;
  isLive: boolean;
}

interface YoutubeChannel {
  id: string;
  title: string;
  url: string;
  avatar?: string | null;
}

interface YouTubePageProps {
  onPlay: (info: VodPlayInfo, targetMode?: VodPlayerMode) => void;
  onClose: () => void;
}

const HISTORY_KEY = 'ynotv.youtube.history.v1';
const QUICK = ['热门音乐', '新闻直播', '纪录片', 'lofi live', '电影解说', 'NHK'];

function loadHistory(): string[] {
  try {
    const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((s) => typeof s === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

function fmtDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return '';
  const s = Math.floor(sec % 60);
  const m = Math.floor((sec / 60) % 60);
  const h = Math.floor(sec / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function fmtViews(n?: number | null): string {
  if (!n) return '';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿次观看`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万次观看`;
  return `${n}次观看`;
}

function fmtAgo(ts?: number | null): string {
  if (!ts) return '';
  const d = Math.max(0, Date.now() / 1000 - ts);
  if (d < 3600) return `${Math.max(1, Math.floor(d / 60))}分钟前`;
  if (d < 86400) return `${Math.floor(d / 3600)}小时前`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)}天前`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400 / 7)}周前`;
  if (d < 86400 * 365) return `${Math.floor(d / 86400 / 30)}个月前`;
  return `${Math.floor(d / 86400 / 365)}年前`;
}

function describeYtError(msg: string, what: string): string {
  if (msg.startsWith('BOTCHECK|') || /not a bot|sign in/i.test(msg)) {
    return 'YouTube 要求登录验证（当前网络被判为机器人）。点搜索按钮旁的“登录 YouTube”，在弹出窗口登录后点“保存登录”，再点视频即可。'+
      '若已保存过仍出现，说明登录已过期，重新登录保存一次。' +
      `\n详细信息：${msg.replace(/^BOTCHECK\|/, '').replace(/\|/g, ' ; ')}`;
  }
  return `${what}：${msg}。yt-dlp 每次启动会自动更新；如果反复超时，多半是网络或代理太慢。`;
}

const FEEDS = [
  { key: ':ytrec', label: '推荐' },
  { key: ':ytsubs', label: '订阅' },
  { key: ':ythis', label: '历史' },
];

export function YouTubePage({ onPlay, onClose }: YouTubePageProps) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<YoutubeItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastQuery, setLastQuery] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>(() => loadHistory());

  // Only the newest request may fill the list; a slow earlier one (e.g. the 300-item subscriptions feed) is dropped when it lands.
  const reqSeq = useRef(0);
  const search = useCallback(async (query: string) => {
    const term = query.trim();
    if (!term) return;
    const my = ++reqSeq.current;
    setQ(term);
    setFeed(null);
    setLoading(true);
    setError(null);
    setLastQuery(term);
    try {
      const res = await invoke<YoutubeItem[]>('youtube_search', { query: term, limit: 40 });
      if (my !== reqSeq.current) return;
      setItems(res);
      if (res.length === 0) setError('没有结果');
      setHistory((h) => {
        const next = [term, ...h.filter((x) => x !== term)].slice(0, 12);
        try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });
    } catch (e) {
      if (my !== reqSeq.current) return;
      setItems([]);
      const msg = e instanceof Error ? e.message : String(e);
      setError(describeYtError(msg, '搜索失败'));
    } finally {
      if (my === reqSeq.current) setLoading(false);
    }
  }, []);

  const [feed, setFeed] = useState<string | null>(null);
  const [channels, setChannels] = useState<YoutubeChannel[] | null>(null);
  const [channelsErr, setChannelsErr] = useState<string | null>(null);
  const [channel, setChannel] = useState<YoutubeChannel | null>(null);
  const loadChannels = useCallback(async () => {
    setChannelsErr(null);
    try {
      const res = await invoke<YoutubeChannel[]>('youtube_subscriptions');
      setChannels(res);
      if (res.length === 0) setChannelsErr('没读到订阅的频道');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setChannels([]);
      setChannelsErr(msg.includes('NEEDLOGIN') ? '需要先登录 YouTube' : msg);
    }
  }, []);
  const openChannel = useCallback(async (c: YoutubeChannel) => {
    const my = ++reqSeq.current;
    setChannel(c);
    setItems([]);
    setLoading(true);
    setError(null);
    setLastQuery(c.title);
    try {
      const res = await invoke<YoutubeItem[]>('youtube_search', { query: `${c.url.replace(/\/$/, '')}/videos`, limit: 2000 });
      if (my !== reqSeq.current) return;
      setItems(res);
      if (res.length === 0) setError('这个频道暂时没有视频');
    } catch (e) {
      if (my !== reqSeq.current) return;
      setItems([]);
      const msg = e instanceof Error ? e.message : String(e);
      setError(describeYtError(msg, '加载频道失败'));
    } finally {
      if (my === reqSeq.current) setLoading(false);
    }
  }, []);
  const loadFeed = useCallback(async (kind: string, quiet = false) => {
    const my = ++reqSeq.current;
    setFeed(kind);
    setChannel(null);
    if (kind === ':ytsubs' && channels === null) void loadChannels();
    setLoading(true);
    setError(null);
    setLastQuery(FEEDS.find((f) => f.key === kind)?.label ?? kind);
    try {
      const lim = kind === ':ytsubs' ? 300 : 60;
      let res: YoutubeItem[];
      try {
        res = await invoke<YoutubeItem[]>('youtube_search', { query: kind, limit: lim });
      } catch (e1) {
        // first call after launch can be slow (cold yt-dlp, fresh update); retry once
        if (!String(e1).includes('timed out')) throw e1;
        res = await invoke<YoutubeItem[]>('youtube_search', { query: kind, limit: lim });
      }
      if (my !== reqSeq.current) return;
      setItems(res);
      if (res.length === 0 && !quiet) setError('这里暂时没有内容');
    } catch (e) {
      if (my !== reqSeq.current) return;
      setItems([]);
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('NEEDLOGIN')) {
        if (!quiet) setError('推荐和订阅需要先登录：点右上“登录 YouTube”，登录后点“保存登录”。');
      } else {
        setError(describeYtError(msg, '加载失败'));
      }
    } finally {
      if (my === reqSeq.current) setLoading(false);
    }
  }, [channels, loadChannels]);
  useEffect(() => { void loadFeed(':ytrec', true); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [resolving, setResolving] = useState<string | null>(null);
  const [cookies, setCookies] = useState<string>(() => {
    try { return localStorage.getItem('youtube-cookies') || 'auto'; } catch { return 'auto'; }
  });
  const changeCookies = (v: string) => {
    setCookies(v);
    try { localStorage.setItem('youtube-cookies', v); } catch { /* ignore */ }
  };

  // 画质: max height for yt-dlp (9999 = 最高, 0 = 兼容 HLS 旧方式)
  const [quality, setQuality] = useState<number>(() => {
    try { const v = localStorage.getItem('youtube-quality'); return v == null ? 1080 : Number(v) || 0; } catch { return 1080; }
  });
  const changeQuality = (v: number) => {
    setQuality(v);
    try { localStorage.setItem('youtube-quality', String(v)); } catch { /* ignore */ }
  };

  const [loginOpen, setLoginOpen] = useState(false);
  const [zhSubs, setZhSubs] = useState<boolean>(() => {
    try { return localStorage.getItem('youtube-zh-subs') !== 'off'; } catch { return true; }
  });
  useEffect(() => { try { localStorage.removeItem('groq-api-key'); } catch { /* ignore */ } }, []);
  const [localWhisper, setLocalWhisper] = useState<boolean>(() => {
    try { return localStorage.getItem('youtube-local-whisper') !== 'off'; } catch { return true; }
  });
  const toggleLocalWhisper = () => {
    const next = !localWhisper;
    setLocalWhisper(next);
    try { localStorage.setItem('youtube-local-whisper', next ? 'on' : 'off'); } catch { /* ignore */ }
  };
  const toggleZhSubs = () => {
    const next = !zhSubs;
    setZhSubs(next);
    try { localStorage.setItem('youtube-zh-subs', next ? 'on' : 'off'); } catch { /* ignore */ }
  };
  const [notice, setNotice] = useState<string | null>(null);
  const openLogin = async () => {
    setError(null);
    setNotice(null);
    try {
      await invoke('youtube_login_open');
      setLoginOpen(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const saveLogin = async () => {
    setError(null);
    try {
      const n = await invoke<number>('youtube_login_save');
      setLoginOpen(false);
      changeCookies('auto');
      setNotice(`已保存 YouTube 登录（${n} 个 cookie）。`);
      void loadFeed(':ytrec');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const play = useCallback(async (it: YoutubeItem, mode?: VodPlayerMode) => {
    // A channel or playlist entry: open it as a list instead of playing.
    if (/youtube\.com\/(@|channel\/|c\/|user\/|playlist\?)/.test(it.url)) {
      void search(it.url);
      return;
    }
    if (resolving) return;
    setResolving(it.id);
    setError(null);
    try {
      // Resolve to a direct stream (HLS) so every player mode can open it,
      // instead of relying on mpv's ytdl hook.
      let direct: string;
      try {
        direct = await invoke<string>('youtube_resolve', { url: it.url, cookies, quality });
      } catch (e) {
        if (!quality) throw e;
        // Picked quality failed (e.g. formats blocked): fall back to the old HLS route.
        direct = await invoke<string>('youtube_resolve', { url: it.url, cookies, quality: 0 });
      }
      void boostYoutubeBuffer();
      setTimeout(() => { void boostYoutubeBuffer(); }, 2000);
      onPlay({
        url: direct,
        title: it.title,
        type: 'movie',
        source_id: 'youtube',
        mediaId: `youtube:${it.id}`,
        posterUrl: it.thumbnail || undefined,
      } as VodPlayInfo, mode);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(describeYtError(msg, '播放解析失败'));
    } finally {
      setResolving(null);
    }
  }, [onPlay, search, resolving, cookies, quality]);

  return (
    <div className="tvbox-page youtube-page">
      <div className="tvbox-header">
        <button className="tvbox-back" onClick={onClose} title="返回">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m15 18-6-6 6-6" /></svg>
        </button>
        <h2 className="tvbox-title">YouTube</h2>
      </div>

      <form
        className="tvbox-search-form"
        onSubmit={(e) => { e.preventDefault(); void search(q); }}
      >
        <input
          className="tvbox-input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索 YouTube，或粘贴视频 / 频道 / 播放列表链接"
          autoFocus
        />
        <select
          className="tvbox-input"
          style={{ maxWidth: 170, flex: '0 0 auto' }}
          value={cookies}
          onChange={(e) => changeCookies(e.target.value)}
          title="遇到“确认你不是机器人”时，从哪个浏览器读取 YouTube 登录 cookie"
        >
          <option value="auto">登录来源：自动</option>
          <option value="firefox">Firefox</option>
          <option value="edge">Edge</option>
          <option value="chrome">Chrome</option>
          <option value="brave">Brave</option>
          <option value="none">不使用</option>
        </select>
        <select
          className="tvbox-input"
          style={{ maxWidth: 130, flex: '0 0 auto' }}
          value={quality}
          onChange={(e) => changeQuality(Number(e.target.value))}
          title="播放画质（下一条视频生效）"
        >
          <option value={9999}>画质：最高</option>
          <option value={2160}>画质：4K</option>
          <option value={1440}>画质：1440p</option>
          <option value={1080}>画质：1080p</option>
          <option value={720}>画质：720p</option>
          <option value={480}>画质：480p</option>
          <option value={0}>画质：兼容</option>
        </select>
        <button className="tvbox-btn" type="submit" disabled={loading || !q.trim()}>
          {loading ? '搜索中…' : '搜索'}
        </button>
        <button
          className="tvbox-btn"
          type="button"
          onClick={() => void (loginOpen ? saveLogin() : openLogin())}
          title="在内置窗口登录 YouTube，保存后播放时自动使用"
        >
          {loginOpen ? '保存登录' : '登录 YouTube'}
        </button>
        <button
          className="tvbox-btn"
          type="button"
          onClick={toggleZhSubs}
          style={zhSubs ? { background: '#e33', color: '#fff', borderColor: '#e33' } : undefined}
          title="播放时自动加载中文字幕：有官方中文用官方的，没有就用 YouTube 的 AI 机翻"
        >
          {zhSubs ? '中文字幕：开' : '中文字幕：关'}
        </button>
        <button
          className="tvbox-btn"
          type="button"
          onClick={toggleLocalWhisper}
          style={localWhisper ? { background: '#e33', color: '#fff', borderColor: '#e33' } : undefined}
          title="没有字幕的视频，在本机用 Whisper 听语音生成中文字幕（首次会下载约 160MB）"
        >
          {localWhisper ? '本地语音识别：开' : '本地语音识别：关'}
        </button>
      </form>
      {loginOpen && (
        <div className="tvbox-hint" style={{ padding: '6px 2px', opacity: 0.85 }}>
          在弹出的窗口里登录，看到 YouTube 首页后，回来点“保存登录”。
        </div>
      )}
      {notice && (
        <div className="tvbox-hint" style={{ padding: '6px 2px', color: '#7fd18b' }}>{notice}</div>
      )}

      <div className="youtube-chips">
        {FEEDS.map((f) => (
          <button
            key={f.key}
            className="youtube-chip"
            style={feed === f.key ? { background: '#e33', color: '#fff', borderColor: '#e33' } : undefined}
            onClick={() => void loadFeed(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="youtube-chips">
        {(history.length ? history : QUICK).map((t) => (
          <button key={t} className="youtube-chip" onClick={() => void search(t)} title={t}>
            {t.length > 28 ? `${t.slice(0, 28)}…` : t}
          </button>
        ))}
        {history.length > 0 && (
          <button
            className="youtube-chip youtube-chip--muted"
            onClick={() => { setHistory([]); try { localStorage.removeItem(HISTORY_KEY); } catch { /* ignore */ } }}
          >
            清除记录
          </button>
        )}
      </div>

      <div className={feed === ':ytsubs' ? 'youtube-subs-layout' : undefined}>
      {feed === ':ytsubs' && (
        <aside className="youtube-subs-side">
          <button
            className={`youtube-sub-item youtube-sub-head${channel ? '' : ' youtube-sub-item--active'}`}
            onClick={() => void loadFeed(':ytsubs')}
          >
            订阅 · 最新视频
          </button>
          {channels === null && <div className="youtube-sub-note">正在读取订阅频道…</div>}
          {channelsErr && <div className="youtube-sub-note">{channelsErr}</div>}
          {(channels || []).map((c) => (
            <button
              key={c.id}
              className={`youtube-sub-item${channel?.id === c.id ? ' youtube-sub-item--active' : ''}`}
              onClick={() => void openChannel(c)}
              title={c.title}
            >
              {c.avatar
                ? <img className="youtube-sub-avatar" src={c.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" />
                : <span className="youtube-sub-avatar" />}
              <span className="youtube-sub-name">{c.title}</span>
            </button>
          ))}
        </aside>
      )}
      <div className="youtube-subs-main">
      {error && <div className="tvbox-error" style={{ whiteSpace: 'pre-wrap', userSelect: 'text' }}>{error}</div>}
      {loading && <div className="tvbox-loading">{feed ? `正在加载${lastQuery}…` : `正在用 yt-dlp 搜索「${lastQuery}」…`}</div>}

      {!loading && items.length > 0 && (
        <div className="youtube-grid">
          {items.map((it) => (
            <button key={it.id} className="youtube-card" onClick={() => void play(it)} disabled={!!resolving}>
              <div className="youtube-thumb-wrap">
                {it.thumbnail
                  ? <img className="youtube-thumb" src={it.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" />
                  : <div className="youtube-thumb youtube-thumb--empty" />}
                {it.isLive
                  ? <span className="youtube-badge youtube-badge--live">直播</span>
                  : it.duration ? <span className="youtube-badge">{fmtDuration(it.duration)}</span> : null}
              </div>
              <div className="youtube-info">
                <div className="youtube-title" title={it.title}>{resolving === it.id ? '解析中… ' : ''}{it.title}</div>
                <div className="youtube-meta">
                  {[it.channel, fmtViews(it.viewCount), fmtAgo(it.timestamp)].filter(Boolean).join(' · ')}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      </div>
      </div>
      {!loading && items.length === 0 && !error && (
        <div className="tvbox-hint">
          用内置 yt-dlp 搜索，点视频就用播放器打开（画质可在搜索栏旁选择）。国内网络需要系统代理。
        </div>
      )}
    </div>
  );
}
