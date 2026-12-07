/**
 * HexArena 3D — Auth REST API + Live Open-Rooms WebSocket Client
 */
const TOKEN_KEY = 'hexarena_auth_token_v1';

export class NetClient {
  constructor({ onRoomList, onRoomState, onMatchStart, onRemoteInput, onSnapshot, onError, onPing, onSwapRequest, onSwapDeclined } = {}) {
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

    this._pingTimer = null;
    this._connectPromise = null;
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

  connect() {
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
      case 'input':
        this.onRemoteInput?.(msg.from, msg.input);
        break;
      case 'snapshot':
        this.onSnapshot?.(msg);
        break;
      case 'swap_request':
        this.onSwapRequest?.(msg);
        break;
      case 'swap_declined':
        this.onSwapDeclined?.(msg);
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
    await this.connect();
    this._send({ type: 'join_room', code, name: playerName });
  }

  leaveRoom() {
    this.room = null;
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

  sendInput(input) {
    if (!this.connected || !this.room || !this.ws) return;
    // Mobil/yavaş bağlantıda kuyruk birikmesini (donma hissi) önle
    if (this.ws.bufferedAmount > 8192) return;
    this._send({ type: 'input', input });
  }

  sendSnapshot(snapshot) {
    if (!this.connected || !this.room || !this.ws) return;
    if (this.ws.bufferedAmount > 16384) return;
    this._send(snapshot);
  }

  disconnect() {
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
