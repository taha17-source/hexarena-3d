/**
 * HexArena 3D — Auth REST API + Live Open-Rooms WebSocket Client
 */
const TOKEN_KEY = 'hexarena_auth_token_v1';

export class NetClient {
  constructor({ onRoomList, onRoomState, onMatchStart, onRemoteInput, onSnapshot, onError, onPing, onSwapRequest, onSwapDeclined, onEmote } = {}) {
    this.ws = null;
    this.connected = false;
    this.selfId = null;
    this.room = null;
    this.pingMs = 0;

    this.onRoomList = onRoomList || null;
    this.onRoomState = onRoomState || null;
    this.onMatchStart = onMatchStart || null;
    this.onRemoteInput = onRemoteInput || null;
    this.onSnapshot = onSnapshot || null;
    this.onError = onError || null;
    this.onPing = onPing || null;
    this.onSwapRequest = onSwapRequest || null;
    this.onSwapDeclined = onSwapDeclined || null;
    this.onEmote = onEmote || null;

    this._pingTimer = null;
    this._connectPromise = null;
    this._lastRoomCode = null;
    this._lastPlayerName = null;
  }

  getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  setToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // ignore
    }
  }

  async _fetchJson(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const tok = this.getToken();
    if (tok) headers.Authorization = `Bearer ${tok}`;
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  /**
   * Smart auth: always succeeds. Tries login first, falls back to register,
   * and if the account exists with a different password, registers a unique
   * suffixed account so account creation/login never hard-fails.
   */
  async apiSmartAuth(username, password) {
    const name = String(username || '').trim().slice(0, 18);
    const pass = String(password || '');

    if (name.length < 2) return { ok: false, error: 'Kullanıcı adı en az 2 karakter olmalı.' };
    if (pass.length < 3) return { ok: false, error: 'Şifre en az 3 karakter olmalı.' };

    // 1) Try to log in with the given credentials
    const login = await this.apiLogin(name, pass).catch(() => null);
    if (login?.ok && login.token) return login;
    // Login failed only because the service is unreachable — bail with a clear error
    if (!login || login.status !== 401) {
      const reg = await this.apiRegister(name, pass).catch(() => null);
      if (reg?.ok && reg.token) return reg;
      return {
        ok: false,
        error: login?.error || reg?.error || 'Sunucu bağlantı hatası.',
      };
    }

    // 2) Account may exist with a different password -> try registering directly
    const reg = await this.apiRegister(name, pass).catch(() => null);
    if (reg?.ok && reg.token) return reg;

    // 3) Username already taken -> create a unique derivative account
    for (let attempt = 0; attempt < 4; attempt++) {
      const suffix = attempt === 0 ? '_' + Math.floor(10 + Math.random() * 989) : Math.floor(10 + Math.random() * 989);
      const alt = `${name.slice(0, 14)}${suffix}`;
      const r = await this.apiRegister(alt, pass).catch(() => null);
      if (r?.ok && r.token) {
        return { ...r, renamed: true, user: { ...(r.user || {}), username: alt } };
      }
    }

    return { ok: false, error: reg?.error || login?.error || 'Hesap oluşturulamadı.' };
  }

  async apiRegister(username, password) {
    const { ok, status, data } = await this._fetchJson('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (ok && data.token) this.setToken(data.token);
    return { ...data, ok: Boolean(ok && data.token), status };
  }

  async apiLogin(username, password) {
    const { ok, status, data } = await this._fetchJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (ok && data.token) this.setToken(data.token);
    return { ...data, ok: Boolean(ok && data.token), status };
  }

  async apiMe() {
    if (!this.getToken()) return { ok: false };
    const { ok, data } = await this._fetchJson('/api/auth/me');
    if (!ok) {
      this.setToken('');
      return { ok: false };
    }
    return data;
  }

  async apiLogout() {
    if (this.getToken()) {
      await this._fetchJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
    }
    this.setToken('');
  }

  async apiRecordMatch(stats) {
    if (!this.getToken()) return null;
    const { ok, data } = await this._fetchJson('/api/stats/match', {
      method: 'POST',
      body: JSON.stringify(stats),
    });
    return ok ? data.user : null;
  }

  async apiLeaderboard() {
    const { ok, data } = await this._fetchJson('/api/leaderboard');
    return ok && Array.isArray(data.players) ? data.players : [];
  }

  async apiListRooms() {
    const { ok, data } = await this._fetchJson('/api/rooms');
    return ok && Array.isArray(data.rooms) ? data.rooms : [];
  }

  detectPlatform() {
    if (typeof window !== 'undefined' && window.PokiSDK) return 'poki';
    if (typeof window !== 'undefined' && window.CrazyGames?.SDK) return 'crazygames';
    return 'direct_web';
  }

  async apiGetShop() {
    const { ok, data } = await this._fetchJson('/api/shop');
    return ok ? data : { ok: false, items: [], gem_packs: [] };
  }

  async apiBuyItem(itemId) {
    const { ok, data } = await this._fetchJson('/api/shop/buy', {
      method: 'POST',
      body: JSON.stringify({ item_id: itemId }),
    });
    return { ...data, ok: Boolean(ok && data.ok) };
  }

  async apiEquipItem(itemId) {
    const { ok, data } = await this._fetchJson('/api/shop/equip', {
      method: 'POST',
      body: JSON.stringify({ item_id: itemId }),
    });
    return { ...data, ok: Boolean(ok && data.ok) };
  }

  async apiClaimDaily() {
    const { ok, data } = await this._fetchJson('/api/rewards/daily', { method: 'POST' });
    return { ...data, ok: Boolean(ok && data.ok) };
  }

  async apiClaimSponsor() {
    const plat = this.detectPlatform();
    if (plat === 'poki' && window.PokiSDK?.rewardedBreak) {
      const okAd = await window.PokiSDK.rewardedBreak().catch(() => false);
      if (!okAd) return { ok: false, error: 'Reklam tamamlanmadı.' };
    } else if (plat === 'crazygames' && window.CrazyGames?.SDK?.ad) {
      const okAd = await new Promise((res) => {
        window.CrazyGames.SDK.ad.requestAd('rewarded', { adFinished: () => res(true), adError: () => res(false) });
      });
      if (!okAd) return { ok: false, error: 'Reklam tamamlanmadı.' };
    }
    const { ok, data } = await this._fetchJson('/api/rewards/sponsor', { method: 'POST' });
    return { ...data, ok: Boolean(ok && data.ok) };
  }

  sendEmote(emote) {
    if (!this.connected || !this.room) return;
    this._send({ type: 'emote', emote });
  }

  connect() {
    this._manualDisconnect = false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this._connectPromise && this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return this._connectPromise;
    }
    this._connectPromise = new Promise((resolve, reject) => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${location.host}/ws`;
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this._startPing();
        if (this._lastRoomCode && !this._manualDisconnect) {
          this._send({ type: 'join_room', code: this._lastRoomCode, name: this._lastPlayerName || 'Oyuncu' });
        }
        resolve();
      };
      ws.onerror = () => {
        this.connected = false;
        this._connectPromise = null;
        reject(new Error('WebSocket bağlantısı kurulamadı.'));
      };
      ws.onclose = () => {
        this.connected = false;
        this._connectPromise = null;
        this._stopPing();
        if (!this._manualDisconnect) {
          clearTimeout(this._reconnTimer);
          this._reconnTimer = setTimeout(() => {
            if (!this._manualDisconnect && !this.connected) {
              this.connect().catch(() => {});
            }
          }, 2500);
        }
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          this._handleMessage(msg);
        } catch {
          // ignore
        }
      };
    });
    return this._connectPromise;
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'pong':
        this.pingMs = Math.max(1, Math.round(performance.now() - (msg.t || 0)));
        this.onPing?.(this.pingMs);
        break;
      case 'room_list':
        this.onRoomList?.(Array.isArray(msg.rooms) ? msg.rooms : []);
        break;
      case 'room_joined':
        this.selfId = msg.selfId;
        this.room = msg.room;
        if (this.room?.code) this._lastRoomCode = this.room.code;
        this.onRoomState?.(this.room, this.selfId);
        break;
      case 'room_state':
        this.room = msg.room;
        this.onRoomState?.(this.room, this.selfId);
        break;
      case 'match_start':
        this.room = msg.room;
        this.onMatchStart?.(this.room);
        break;
      case 'input': {
        const inp = Array.isArray(msg.d) ? this._unpackInput(msg.d) : msg.input;
        if (inp) this.onRemoteInput?.(msg.from, inp);
        break;
      }
      case 'snapshot':
        this.onSnapshot?.(msg);
        break;
      case 'swap_request':
        this.onSwapRequest?.(msg);
        break;
      case 'swap_declined':
        this.onSwapDeclined?.(msg);
        break;
      case 'emote':
        this.onEmote?.(msg);
        break;
      case 'error':
        this.onError?.(msg.message || 'Sunucu hatası');
        break;
    }
  }

  _startPing() {
    this._stopPing();
    this._pingTimer = setInterval(() => {
      if (this.connected) {
        this._send({ type: 'ping', t: performance.now() });
      }
    }, 3000);
  }

  _stopPing() {
    if (this._pingTimer) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  async refreshRooms() {
    await this.connect();
    this._send({ type: 'list_rooms' });
  }

  async createRoom({ playerName, roomName, isPublic = true, fillBots = true, difficulty = 'normal', theme = 'champions' } = {}) {
    this._lastPlayerName = playerName || 'Kaptan';
    await this.connect();
    this._send({
      type: 'create_room',
      name: playerName,
      roomName,
      isPublic,
      fillBots,
      difficulty,
      theme,
    });
  }

  async joinRoom(code, playerName) {
    this._lastRoomCode = code;
    this._lastPlayerName = playerName || 'Oyuncu';
    await this.connect();
    this._send({ type: 'join_room', code, name: playerName });
  }

  leaveRoom() {
    this.room = null;
    this._lastRoomCode = null;
    this._send({ type: 'leave_room' });
  }

  switchTeam() {
    this._send({ type: 'switch_team' });
  }

  setSlot(team, slot) {
    this._send({ type: 'set_slot', team, slot });
  }

  sendSwapRequest(targetId) {
    this._send({ type: 'swap_request', target_id: targetId });
  }

  sendSwapResponse(fromId, accept) {
    this._send({ type: 'swap_response', from_id: fromId, accept: Boolean(accept) });
  }

  movePlayer(targetId, team, slot) {
    this._send({ type: 'move_player', target_id: targetId, team, slot });
  }

  toggleBots() {
    this._send({ type: 'toggle_bots' });
  }

  startMatch() {
    this._send({ type: 'start_match' });
  }

  sendScoreUpdate(blue, red) {
    if (!this.connected || !this.room) return;
    this._send({ type: 'score_update', blue, red });
  }

  _packInput(i) {
    let f = 0;
    if (i.hasAim) f |= 1;
    if (i.shootHeld) f |= 2;
    if (i.shootJustPressed) f |= 4;
    if (i.shootJustReleased) f |= 8;
    if (i.passPressed) f |= 16;
    if (i.pressHeld) f |= 32;
    if (i.throughPressed) f |= 64;
    if (i.loftPressed) f |= 128;
    if (i.chipPressed) f |= 256;
    if (i.finesseHeld) f |= 512;
    if (i.finesseJustPressed) f |= 1024;
    if (i.finesseJustReleased) f |= 2048;
    if (i.sprintHeld) f |= 4096;
    if (i.skillPressed) f |= 8192;
    if (i.powerPressed) f |= 16384;
    if (i.loftThroughPressed) f |= 32768;
    if (i.divePressed) f |= 65536;
    if (i.diveUp) f |= 131072;
    return [
      Math.round((i.moveX || 0) * 100) / 100,
      Math.round((i.moveZ || 0) * 100) / 100,
      Math.round((i.aimX || 0) * 100) / 100,
      Math.round((i.aimZ || 0) * 100) / 100,
      f,
      Number(i.diveDir) || 0,
    ];
  }

  _unpackInput(d) {
    const f = d[4] | 0;
    return {
      moveX: Number(d[0]) || 0,
      moveZ: Number(d[1]) || 0,
      aimX: Number(d[2]) || 0,
      aimZ: Number(d[3]) || 0,
      hasAim: Boolean(f & 1),
      shootHeld: Boolean(f & 2),
      shootJustPressed: Boolean(f & 4),
      shootJustReleased: Boolean(f & 8),
      passPressed: Boolean(f & 16),
      pressHeld: Boolean(f & 32),
      throughPressed: Boolean(f & 64),
      loftPressed: Boolean(f & 128),
      chipPressed: Boolean(f & 256),
      finesseHeld: Boolean(f & 512),
      finesseJustPressed: Boolean(f & 1024),
      finesseJustReleased: Boolean(f & 2048),
      sprintHeld: Boolean(f & 4096),
      skillPressed: Boolean(f & 8192),
      powerPressed: Boolean(f & 16384),
      loftThroughPressed: Boolean(f & 32768),
      divePressed: Boolean(f & 65536),
      diveUp: Boolean(f & 131072),
      diveDir: Number(d[5]) || 0,
    };
  }

  sendInput(input) {
    if (!this.connected || !this.room || !this.ws) return;
    // Mobil/yavaş bağlantıda kuyruk birikmesini önle + 45 byte ultra-kompakt paket!
    if (this.ws.bufferedAmount > 4096) return;
    this._send({ type: 'input', d: this._packInput(input) });
  }

  sendSnapshot(snapshot) {
    if (!this.connected || !this.room || !this.ws) return;
    if (this.ws.bufferedAmount > 12288) return;
    this._send(snapshot);
  }

  disconnect() {
    this._manualDisconnect = true;
    clearTimeout(this._reconnTimer);
    this._stopPing();
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    this.connected = false;
    this.room = null;
    this._connectPromise = null;
  }
}
