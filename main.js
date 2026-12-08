/**
 * HexArena 3D v2 — Application Entrypoint
 * Wires Auth Gate, Live Open-Rooms WebSocket Lobby, HUD, and PES-Style 3v3 Game.
 */
import { Game } from './core/Game.js';
import { HUD } from './ui/HUD.js';
import { NetClient } from './systems/NetClient.js';

const canvas = document.getElementById('game');

let game = null;
let netClient = null;
let currentUser = null;
let pendingInviteRoom = (() => {
  try {
    const code = new URLSearchParams(location.search).get('room');
    return code ? code.trim().toUpperCase().slice(0, 5) : '';
  } catch { return ''; }
})();

function enterLobby(user = null) {
  currentUser = user;
  hud.setProfile(user);
  if (user) game?.applyCosmetics?.(user);
  hud.showAuth(false);
  hud.showHud(false);
  hud.showLobby(true);
  hud.showRoomLobby(null, null);
  if (user?.username) {
    game?.setPlayerName(user.username);
  }
  netClient?.connect().then(() => {
    if (pendingInviteRoom) {
      const code = pendingInviteRoom;
      pendingInviteRoom = '';
      hud.showToast?.(`🔗 Davet odasına katılınıyor: ${code}`, 'info', 2000);
      netClient.joinRoom(code, user?.username || hud.getSettings().playerName || 'Misafir').catch(() => {});
    }
  }).catch(() => {});
}

const hud = new HUD({
  async onAuthLogin(username, password) {
    hud.setAuthStatus('Giriş yapılıyor…', false);
    const res = await netClient.apiSmartAuth(username, password).catch(() => ({ ok: false, error: 'Sunucu bağlantı hatası.' }));
    if (!res.ok) {
      hud.setAuthStatus(res.error || 'Giriş yapılamadı.', true);
      return;
    }
    hud.setAuthStatus(res.renamed ? `✅ Yeni hesap oluşturuldu: ${res.user?.username || username}` : '');
    enterLobby(res.user);
  },

  async onAuthRegister(username, password) {
    hud.setAuthStatus('Hesap oluşturuluyor…', false);
    const res = await netClient.apiSmartAuth(username, password).catch(() => ({ ok: false, error: 'Sunucu bağlantı hatası.' }));
    if (!res.ok) {
      hud.setAuthStatus(res.error || 'Kayıt oluşturulamadı.', true);
      return;
    }
    hud.setAuthStatus(res.renamed ? `✅ Yeni hesap oluşturuldu: ${res.user?.username || username}` : '');
    enterLobby(res.user);
  },

  onGuestContinue() {
    enterLobby(null);
  },

  async onAuthLogout() {
    await netClient.apiLogout();
    netClient.leaveRoom();
    currentUser = null;
    hud.showLobby(false);
    hud.showAuth(true);
  },

  async onOpenLeaderboard() {
    const players = await netClient.apiLeaderboard().catch(() => []);
    hud.showLeaderboard(players);
  },

  async onOpenShop() {
    const shopData = await netClient.apiGetShop().catch(() => null);
    hud.showShop(true, shopData, netClient.detectPlatform() === 'direct_web');
  },

  async onBuyItem(itemId) {
    const res = await netClient.apiBuyItem(itemId).catch(() => ({ ok: false, error: 'Bağlantı hatası.' }));
    if (!res.ok) {
      hud.showToast?.(res.error || 'Satın alınamadı.', 'error', 2400);
      return;
    }
    currentUser = res.user;
    hud.setProfile(currentUser);
    game?.applyCosmetics?.(currentUser);
    hud.showToast?.(`🎉 ${res.item?.name || 'Ürün'} açıldı ve kuşanıldı!`, 'success', 2600);
  },

  async onEquipItem(itemId) {
    const res = await netClient.apiEquipItem(itemId).catch(() => ({ ok: false, error: 'Kuşanılamadı.' }));
    if (!res.ok) {
      hud.showToast?.(res.error || 'Kuşanılamadı.', 'error', 2000);
      return;
    }
    currentUser = res.user;
    hud.setProfile(currentUser);
    game?.applyCosmetics?.(currentUser);
    hud.showToast?.('✅ Kozmetik kuşanıldı!', 'success', 1600);
  },

  async onClaimDaily() {
    const res = await netClient.apiClaimDaily().catch(() => ({ ok: false, error: 'Ödül alınamadı.' }));
    if (!res.ok) {
      hud.showToast?.(res.error || 'Günlük ödül hazır değil.', 'info', 2200);
      return;
    }
    currentUser = res.user;
    hud.setProfile(currentUser);
    const rw = res.reward || {};
    hud.showToast?.(`🎁 Günlük Ödül (${rw.streak || 1}. gün): +${rw.coins || 0}🪙 +${rw.gems || 0}💎`, 'gold', 3000);
  },

  async onClaimSponsor() {
    const res = await netClient.apiClaimSponsor().catch(() => ({ ok: false, error: 'Sandık açılamadı.' }));
    if (!res.ok) {
      hud.showToast?.(res.error || 'Sponsor sandığı beklemede.', 'info', 2200);
      return;
    }
    currentUser = res.user;
    hud.setProfile(currentUser);
    const rw = res.reward || {};
    hud.showToast?.(`🎬 Sponsor Sandığı: +${rw.coins || 0}🪙 +${rw.gems || 0}💎`, 'gold', 2800);
  },

  onSendEmote(emote) {
    if (game?.isOnline) {
      netClient?.sendEmote(emote);
    } else {
      hud.showToast?.(`${currentUser?.username || 'Sen'}: ${emote}`, 'info', 1600);
    }
  },

  onQuickMatch(settings) {
    netClient?.leaveRoom();
    game?.startQuickMatch(settings);
  },

  onFreePlay(settings) {
    netClient?.leaveRoom();
    game?.startFreePlay(settings);
  },

  async onCreateRoom(opts) {
    if (!netClient) return;
    try {
      hud.setLobbyStatus('Oda oluşturuluyor…', false);
      await netClient.createRoom({
        playerName: currentUser?.username || opts.playerName || 'Kaptan',
        roomName: opts.roomName || '',
        isPublic: opts.isPublic !== false,
        fillBots: true,
        difficulty: opts.difficulty,
        theme: opts.theme,
      });
    } catch (err) {
      hud.setLobbyStatus(err?.message || 'Sunucuya bağlanılamadı.', true);
    }
  },

  async onJoinRoom(code, settings) {
    if (!netClient) return;
    try {
      hud.setLobbyStatus(`${code} odasına bağlanılıyor…`, false);
      await netClient.joinRoom(code, currentUser?.username || settings.playerName || 'Kaptan');
    } catch (err) {
      hud.setLobbyStatus(err?.message || 'Odaya katılınamadı.', true);
    }
  },

  async onRefreshRooms() {
    if (!netClient) return;
    try {
      await netClient.refreshRooms();
    } catch {
      const rooms = await netClient.apiListRooms().catch(() => []);
      hud.renderOpenRooms(rooms);
    }
  },

  onSwitchTeam() {
    netClient?.switchTeam();
  },

  onLeaveRoomLobby() {
    netClient?.leaveRoom();
    hud.showRoomLobby(null, null);
    hud.setLobbyStatus('');
  },

  onStartRoomMatch() {
    netClient?.startMatch();
  },

  onPlayerNameChange(name) {
    game?.setPlayerName(name);
  },

  onDifficultyChange(diff) {
    game?.setDifficulty(diff);
  },

  onQualityChange(quality) {
    game?.setQuality(quality);
  },

  onThemeChange(theme) {
    game?.setTheme(theme);
  },

  onTouchModeChange(mode) {
    game?.setTouchMode(mode);
  },

  onCameraModeChange(mode) {
    game?.setCameraMode(mode);
  },

  onSettingsChange(isOpen) {
    game?.onSettingsOverlayChanged(isOpen);
  },

  onLeaveMatch() {
    netClient?.leaveRoom();
    hud.showRoomLobby(null, null);
    game?.leaveMatch();
  },

  onRematch() {
    if (game?.isOnline) {
      if (game.isHost) {
        netClient?.startMatch();
      } else {
        hud.showToast?.('Rövanşı oda kurucusu başlatabilir.', 'info', 2200);
      }
      return;
    }
    game?.rematch();
  },

  onBackToLobby() {
    netClient?.leaveRoom();
    hud.showRoomLobby(null, null);
    game?.leaveMatch();
  },

  onHowToOpen() {
    hud.showHowTo(true);
  },

  onHowToSeen() {
    try { localStorage.setItem('hexarena_seen_howto', '1'); } catch { /* yoksay */ }
  },

  onHowToPractice() {
    try { localStorage.setItem('hexarena_seen_howto', '1'); } catch { /* yoksay */ }
    netClient?.leaveRoom();
    game?.startFreePlay({ ...hud.getSettings(), withDrill: true });
  },

  onFkPower(power) {
    game?.setFkPower?.(power);
  },

  onFkShoot() {
    game?.shootFk?.();
  },

  onFkStyleChange(style) {
    game?._setFkStyle?.(style);
  },

  onSelfSlot(team, slot) {
    netClient?.setSlot(team, slot);
  },

  onSwapRequest(targetId) {
    netClient?.sendSwapRequest(targetId);
  },

  onHostMove(targetId, team, slot) {
    netClient?.movePlayer(targetId, team, slot);
  },

  onSwapResponse(fromId, accept) {
    netClient?.sendSwapResponse(fromId, accept);
  },

  onPractice(kind) {
    netClient?.leaveRoom();
    game?.startPractice({ ...hud.getSettings(), kind });
  },

  onPracticeNext() {
    game?.nextPracticeSetup?.();
  },

  onPracticeExit() {
    netClient?.leaveRoom();
    hud.showRoomLobby(null, null);
    game?.leaveMatch();
  },
});

netClient = new NetClient({
  onRoomList(rooms) {
    hud.renderOpenRooms(rooms);
  },

  onRoomState(room, selfId) {
    if (!room) return;
    hud.setLobbyStatus('');
    if (game && game.phase === 'lobby') {
      hud.showRoomLobby(room, selfId);
    } else if (game && game.isOnline) {
      game.onOnlineRoomUpdate?.(room, selfId);
    }
  },

  onMatchStart(room) {
    const settings = hud.getSettings();
    hud.showRoomLobby(null, null);
    game?.startOnlineMatch(room, netClient.selfId, settings);
  },

  onRemoteInput(fromId, input) {
    game?.applyRemoteInput(fromId, input);
  },

  onSnapshot(msg) {
    game?.applyNetSnapshot(msg);
  },

  onError(message) {
    hud.setLobbyStatus(message, true);
    hud.showToast?.(message, 'error', 2600);
  },

  onSwapRequest(msg) {
    hud.showSwapRequest?.(msg.fromName || 'Bir oyuncu', msg.from);
  },

  onSwapDeclined() {
    hud.showToast?.('🔄 Yer değişimi reddedildi', 'info', 2200);
  },

  onEmote(msg) {
    hud.showToast?.(`${msg.name || 'Oyuncu'}: ${msg.emote || '🔥'}`, 'info', 1800);
  },
});

game = new Game({
  canvas,
  hud,
  netClient,
  initialSettings: hud.getSettings(),
  async onMatchComplete(summary) {
    if (!currentUser) return;
    const updated = await netClient.apiRecordMatch(summary).catch(() => null);
    if (updated) {
      currentUser = updated;
      hud.setProfile(updated);
      if (updated.last_reward) {
        hud.showToast?.(`🏆 Maç Ödülü: +${updated.last_reward.coins}🪙 · +${updated.last_reward.xp} XP`, 'gold', 3000);
      }
    }
  },
});

// Boot sequence: check saved auth token -> Lobby or Auth Gate
(async function boot() {
  document.getElementById('bootLoader')?.classList.add('done');
  hud.showHud(false);
  hud.showLobby(false);
  hud.showAuth(true);
  // Dokunmatik olmayan cihazda (PC) oyun mobil için engellenir
  hud.showDesktopBlockIfNeeded();
  // İlk girişte öğretici ekranı bir kez göster (yalnızca dokunmatik cihazda)
  try {
    const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    if (isTouch && !localStorage.getItem('hexarena_seen_howto')) hud.showHowTo(true);
  } catch { /* yoksay */ }
  try {
    const me = await netClient.apiMe();
    if (me?.ok && me.user) {
      enterLobby(me.user);
      return;
    }
  } catch {
    // stay on auth gate
  }
  if (pendingInviteRoom) {
    enterLobby(null);
  }
})();
