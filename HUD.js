import { Sfx, setMute, setVolume, unlockAudio } from '../systems/Sfx.js';
import {
  initViewport,
  toggleFullscreen,
  enterFullscreen,
  isFullscreen,
  canUseFullscreenApi,
  isIOS,
  isStandalone,
} from '../systems/Viewport.js';

const STORAGE_KEY = 'hexarena_prefs_v2';
const CAMERA_MODES = ['broadcast', 'follow', 'top'];
const CAMERA_LABELS = {
  broadcast: 'Yayın',
  follow: 'Takip',
  top: 'Kuşbakışı',
};

const DEFAULT_PREFS = {
  playerName: 'Kaptan',
  difficulty: 'normal',
  quality: 'auto',
  theme: 'champions',
  touchMode: 'auto',
  cameraMode: 'broadcast',
  autoFullscreen: 'on',
  volume: 0.85,
  muted: false,
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export class HUD {
  constructor(handlers = {}) {
    this.handlers = { ...handlers };
    this.prefs = loadPrefs();
    this.roomVisibility = 'public';
    this.authMode = 'login'; // 'login' | 'register'

    setVolume(this.prefs.volume);
    setMute(this.prefs.muted);

    this._el = this._cacheElements();
    this._dirty = {
      scoreBlue: -1,
      scoreRed: -1,
      clockStr: '',
      phaseStr: '',
      golden: false,
      staminaPct: -1,
      chargePct: -1,
      fpsStr: '',
      msStr: '',
      pingStr: '',
      scaleStr: '',
      dotState: '',
      roomCode: '',
      countdown: '',
    };
    this._lastPerfTs = 0;
    this._settingsOpen = false;

    this._applyPrefsToDom();
    this._bindEvents();
    this._initFullscreen();
  }

  _cacheElements() {
    const $ = (id) => document.getElementById(id);
    return {
      hud: $('hud'),
      fpsBadge: $('fpsBadge'),
      fpsDot: $('fpsDot'),
      fpsVal: $('fpsVal'),
      frameTimeVal: $('frameTimeVal'),
      pingSep: $('pingSep'),
      pingVal: $('pingVal'),
      scaleVal: $('scaleVal'),

      roomBadge: $('roomBadge'),
      roomCodeText: $('roomCodeText'),
      scoreBlue: $('scoreBlue'),
      scoreRed: $('scoreRed'),
      clockPill: document.querySelector('.clock-pill'),
      matchClock: $('matchClock'),
      matchPhase: $('matchPhase'),

      btnCamera: $('btnCamera'),
      btnCameraLabel: $('btnCameraLabel'),
      btnMute: $('btnMute'),
      btnMuteIcon: $('btnMuteIcon'),
      btnFullscreen: $('btnFullscreen'),
      btnFullscreenIcon: $('btnFullscreenIcon'),
      btnFullscreenGlobal: $('btnFullscreenGlobal'),
      btnFullscreenGlobalIcon: $('btnFullscreenGlobalIcon'),
      btnSettings: $('btnSettings'),
      btnHowTo: $('btnHowTo'),
      howtoOverlay: $('howtoOverlay'),
      btnHowToClose: $('btnHowToClose'),
      btnHowToPractice: $('btnHowToPractice'),
      drillPanel: $('drillPanel'),
      drillSteps: $('drillSteps'),
      desktopBlock: $('desktopBlock'),
      fkPowerWrap: $('fkPowerWrap'),
      fkPowerFill: $('fkPowerFill'),
      fkPowerPct: $('fkPowerPct'),
      btnFkShoot: $('btnFkShoot'),
      fkStyleBar: $('fkStyleBar'),
      setPieceTimerBar: $('setPieceTimerBar'),
      setPieceTimerFill: $('setPieceTimerFill'),
      swapModal: $('swapModal'),
      swapFromName: $('swapFromName'),
      btnSwapAccept: $('btnSwapAccept'),
      btnSwapDecline: $('btnSwapDecline'),
      practicePanel: $('practicePanel'),
      practiceInfo: $('practiceInfo'),
      btnPracticeNext: $('btnPracticeNext'),
      btnPracticeExit: $('btnPracticeExit'),
      btnPracticeFk: $('btnPracticeFk'),
      btnPracticePen: $('btnPracticePen'),
      btnPracticeGk: $('btnPracticeGk'),

      toastArea: $('toastArea'),
      countdownOverlay: $('countdownOverlay'),
      countdownText: $('countdownText'),

      staminaFill: $('staminaFill'),
      staminaPct: $('staminaPct'),
      chargeFill: $('chargeFill'),
      chargePct: $('chargePct'),
      controlsHint: $('controlsHint'),

      goalBanner: $('goalBanner'),
      goalTag: $('goalTag'),
      goalTitle: $('goalTitle'),
      goalSub: $('goalSub'),

      // Auth Gate
      authOverlay: $('authOverlay'),
      tabAuthLogin: $('tabAuthLogin'),
      tabAuthRegister: $('tabAuthRegister'),
      authForm: $('authForm'),
      authUsername: $('authUsername'),
      authPassword: $('authPassword'),
      authStatus: $('authStatus'),
      authSubmitLabel: $('authSubmitLabel'),
      btnGuestContinue: $('btnGuestContinue'),

      // Lobby & Profile & Open Rooms
      lobbyOverlay: $('lobbyOverlay'),
      profName: $('profName'),
      profRank: $('profRank'),
      profElo: $('profElo'),
      profStatsLine: $('profStatsLine'),
      btnShowLeaderboard: $('btnShowLeaderboard'),
      btnAuthLogout: $('btnAuthLogout'),

      lobbyMainGrid: $('lobbyMainGrid'),
      btnQuickMatch: $('btnQuickMatch'),
      inputRoomName: $('inputRoomName'),
      selRoomVisibility: $('selRoomVisibility'),
      btnCreateRoom: $('btnCreateRoom'),
      inputRoomCode: $('inputRoomCode'),
      btnJoinRoom: $('btnJoinRoom'),
      btnFreePlay: $('btnFreePlay'),
      selDifficulty: $('selDifficulty'),
      selQuality: $('selQuality'),
      selTheme: $('selTheme'),
      btnRefreshRooms: $('btnRefreshRooms'),
      openRoomsList: $('openRoomsList'),
      lobbyStatus: $('lobbyStatus'),

      // Room Waiting Panel
      roomLobbyPanel: $('roomLobbyPanel'),
      rlRoomName: $('rlRoomName'),
      rlRoomCode: $('rlRoomCode'),
      btnCopyRoomCode: $('btnCopyRoomCode'),
      btnShareInvite: $('btnShareInvite'),
      walletCoins: $('walletCoins'),
      walletGems: $('walletGems'),
      walletLevel: $('walletLevel'),
      btnDailyReward: $('btnDailyReward'),
      btnOpenShop: $('btnOpenShop'),
      shopOverlay: $('shopOverlay'),
      btnCloseShop: $('btnCloseShop'),
      shopTabs: $('shopTabs'),
      shopGrid: $('shopGrid'),
      btnSponsorChest: $('btnSponsorChest'),
      gemPacksSection: $('gemPacksSection'),
      gemPacksRow: $('gemPacksRow'),
      emoteBar: $('emoteBar'),
      miniRadar: $('miniRadar'),
      btnShareScoreCard: $('btnShareScoreCard'),
      btnSwitchTeam: $('btnSwitchTeam'),
      btnLeaveRoomLobby: $('btnLeaveRoomLobby'),
      rlBlueSlots: $('rlBlueSlots'),
      rlRedSlots: $('rlRedSlots'),
      rlBotNotice: $('rlBotNotice'),
      btnStartRoomMatch: $('btnStartRoomMatch'),

      // Leaderboard
      leaderboardModal: $('leaderboardModal'),
      btnCloseLeaderboard: $('btnCloseLeaderboard'),
      leaderboardBody: $('leaderboardBody'),

      // Post-match
      postMatchOverlay: $('postMatchOverlay'),
      pmResultBadge: $('pmResultBadge'),
      pmHeadline: $('pmHeadline'),
      pmFinalScore: $('pmFinalScore'),
      pmMvpName: $('pmMvpName'),
      pmMvpSummary: $('pmMvpSummary'),
      statGoals: $('statGoals'),
      statAssists: $('statAssists'),
      statShots: $('statShots'),
      statSaves: $('statSaves'),
      statPasses: $('statPasses'),
      statPossession: $('statPossession'),
      btnRematch: $('btnRematch'),
      btnBackToLobby: $('btnBackToLobby'),

      // Settings Drawer
      settingsDrawer: $('settingsDrawer'),
      btnCloseSettings: $('btnCloseSettings'),
      setQuality: $('setQuality'),
      setTouchMode: $('setTouchMode'),
      setAutoFullscreen: $('setAutoFullscreen'),
      setCameraMode: $('setCameraMode'),
      setVolumeSlider: $('setVolumeSlider'),
      setVolumePct: $('setVolumePct'),
      setMuteBtn: $('setMuteBtn'),
      btnLeaveMatch: $('btnLeaveMatch'),
      btnResumeMatch: $('btnResumeMatch'),
    };
  }

  setHandlers(handlers) {
    Object.assign(this.handlers, handlers);
  }

  getSettings() {
    return { ...this.prefs };
  }

  _applyPrefsToDom() {
    const e = this._el;
    this._syncSegGroup(e.selDifficulty, this.prefs.difficulty);
    this._syncSegGroup(e.selQuality, this.prefs.quality);
    this._syncSegGroup(e.selTheme, this.prefs.theme);

    this._syncSegGroup(e.setQuality, this.prefs.quality);
    this._syncSegGroup(e.setTouchMode, this.prefs.touchMode);
    this._syncSegGroup(e.setAutoFullscreen, this.prefs.autoFullscreen || 'on');
    this._syncSegGroup(e.setCameraMode, this.prefs.cameraMode);

    this._syncAudioDom();
    this._syncCameraLabel();
    this._syncControlHint();
  }

  _syncSegGroup(groupEl, val) {
    if (!groupEl) return;
    const btns = groupEl.querySelectorAll('.seg-btn');
    for (let i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].dataset.val === val);
    }
  }

  _syncAudioDom() {
    const e = this._el;
    const pct = Math.round(this.prefs.volume * 100);
    if (e.setVolumeSlider) e.setVolumeSlider.value = String(pct);
    if (e.setVolumePct) e.setVolumePct.textContent = `${pct}%`;
    if (e.btnMuteIcon) e.btnMuteIcon.textContent = this.prefs.muted ? '🔇' : '🔊';
    if (e.setMuteBtn) e.setMuteBtn.textContent = this.prefs.muted ? '🔇 Sessiz' : '🔊 Açık';
  }

  _syncCameraLabel() {
    if (this._el.btnCameraLabel) {
      this._el.btnCameraLabel.textContent = CAMERA_LABELS[this.prefs.cameraMode] || 'Yayın';
    }
  }

  _syncControlHint() {
    const el = this._el.controlsHint;
    if (!el) return;
    el.innerHTML =
      '<span><b>Çubuk</b> Hareket / 2× Çalım</span>' +
      '<span><b>ŞUT ↑/↓/→</b> Aşırtma · Plase · Sert</span>' +
      '<span><b>PAS ↑</b> Havadan</span>' +
      '<span><b>ARA PAS ↑</b> Havadan Ara</span>' +
      '<span><b>Savunma</b> KAYMA · BASKI</span>' +
      '<span><b>Kaleci</b> Çubuk Yönü + ATLA</span>';
  }

  _updatePref(key, value) {
    if (this.prefs[key] === value) return;
    this.prefs[key] = value;
    savePrefs(this.prefs);

    if (key === 'quality') {
      this._syncSegGroup(this._el.selQuality, value);
      this._syncSegGroup(this._el.setQuality, value);
      this.handlers.onQualityChange?.(value);
    } else if (key === 'touchMode') {
      this._syncSegGroup(this._el.setTouchMode, value);
      this.handlers.onTouchModeChange?.(value);
    } else if (key === 'autoFullscreen') {
      this._syncSegGroup(this._el.setAutoFullscreen, value);
      if (value !== 'off') this._armAutoFullscreen();
    } else if (key === 'cameraMode') {
      this._syncSegGroup(this._el.setCameraMode, value);
      this._syncCameraLabel();
      this.handlers.onCameraModeChange?.(value);
    } else if (key === 'theme') {
      this._syncSegGroup(this._el.selTheme, value);
      this.handlers.onThemeChange?.(value);
    } else if (key === 'difficulty') {
      this._syncSegGroup(this._el.selDifficulty, value);
      this.handlers.onDifficultyChange?.(value);
    }
  }

  _bindEvents() {
    const e = this._el;

    const bindSeg = (el) => {
      if (!el) return;
      el.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.seg-btn');
        if (!btn) return;
        unlockAudio();
        Sfx.click();
        const key = el.dataset.key;
        const val = btn.dataset.val;
        if (key === 'roomVisibility' && val) {
          this.roomVisibility = val;
          this._syncSegGroup(el, val);
          return;
        }
        if (key && val) this._updatePref(key, val);
      });
    };

    bindSeg(e.selDifficulty);
    bindSeg(e.selQuality);
    bindSeg(e.selTheme);
    bindSeg(e.selRoomVisibility);
    bindSeg(e.setQuality);
    bindSeg(e.setTouchMode);
    bindSeg(e.setAutoFullscreen);
    bindSeg(e.setCameraMode);

    // Auth tabs & form
    const setAuthMode = (mode) => {
      this.authMode = mode;
      e.tabAuthLogin?.classList.toggle('active', mode === 'login');
      e.tabAuthRegister?.classList.toggle('active', mode === 'register');
      if (e.authSubmitLabel) {
        e.authSubmitLabel.textContent = mode === 'register' ? 'KAYIT OL VE SAHAYA ÇIK' : 'GİRİŞ YAP VE SAHAYA ÇIK';
      }
      this.setAuthStatus('');
    };

    e.tabAuthLogin?.addEventListener('click', () => { Sfx.click(); setAuthMode('login'); });
    e.tabAuthRegister?.addEventListener('click', () => { Sfx.click(); setAuthMode('register'); });

    e.authForm?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      unlockAudio();
      Sfx.click();
      const username = (e.authUsername?.value || '').trim();
      const password = e.authPassword?.value || '';
      if (this.authMode === 'register') {
        this.handlers.onAuthRegister?.(username, password);
      } else {
        this.handlers.onAuthLogin?.(username, password);
      }
    });

    e.btnGuestContinue?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.handlers.onGuestContinue?.();
    });

    e.btnAuthLogout?.addEventListener('click', () => {
      Sfx.click();
      this.handlers.onAuthLogout?.();
    });

    e.btnShowLeaderboard?.addEventListener('click', () => {
      Sfx.click();
      this.handlers.onOpenLeaderboard?.();
    });
    e.btnCloseLeaderboard?.addEventListener('click', () => {
      Sfx.click();
      e.leaderboardModal?.classList.add('hidden');
    });

    e.inputRoomCode?.addEventListener('input', () => {
      e.inputRoomCode.value = e.inputRoomCode.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    });

    e.btnQuickMatch?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.handlers.onQuickMatch?.(this.getSettings());
    });

    e.btnCreateRoom?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      const roomName = (e.inputRoomName?.value || '').trim();
      this.handlers.onCreateRoom?.({
        ...this.getSettings(),
        roomName,
        isPublic: this.roomVisibility === 'public',
      });
    });

    e.btnJoinRoom?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      const code = (e.inputRoomCode?.value || '').trim().toUpperCase();
      if (code.length < 4) {
        this.setLobbyStatus('Lütfen geçerli 5 karakterli oda kodu gir.', true);
        return;
      }
      this.handlers.onJoinRoom?.(code, this.getSettings());
    });

    e.btnRefreshRooms?.addEventListener('click', () => {
      Sfx.click();
      this.handlers.onRefreshRooms?.();
    });

    e.openRoomsList?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-join-code]');
      if (!btn) return;
      unlockAudio();
      Sfx.click();
      const code = btn.dataset.joinCode;
      if (code) this.handlers.onJoinRoom?.(code, this.getSettings());
    });

    e.btnShareInvite?.addEventListener('click', async () => {
      const code = (e.rlRoomCode?.textContent || '').trim();
      if (!code || code === '-----') return;
      const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(code)}`;
      const text = `⚽ HexArena 3D'de 3v3 maça gel! Oda kodu: ${code}`;
      try {
        if (navigator.share) {
          await navigator.share({ title: 'HexArena 3D Davet', text, url });
          return;
        }
      } catch { /* fallback */ }
      try {
        await navigator.clipboard.writeText(`${text} ${url}`);
        this.showToast('🔗 Davet linki kopyalandı! WhatsApp veya Instagram\'a yapıştır.', 'success', 2400);
      } catch {
        this.showToast(`Davet linki: ${url}`, 'info', 3000);
      }
    });

    e.btnDailyReward?.addEventListener('click', () => {
      unlockAudio(); Sfx.click();
      this.handlers.onClaimDaily?.();
    });

    e.btnOpenShop?.addEventListener('click', () => {
      unlockAudio(); Sfx.click();
      this.handlers.onOpenShop?.();
    });

    e.btnShareScoreCard?.addEventListener('click', () => {
      Sfx.click();
      this._shareLastMatchCard();
    });

    e.btnCloseShop?.addEventListener('click', () => {
      Sfx.click();
      this.showShop(false);
    });

    e.btnSponsorChest?.addEventListener('click', () => {
      unlockAudio(); Sfx.click();
      this.handlers.onClaimSponsor?.();
    });

    e.shopTabs?.addEventListener('click', (ev) => {
      const btn = ev.target.closest?.('[data-shop-cat]');
      if (!btn) return;
      Sfx.click();
      this._shopCat = btn.dataset.shopCat || 'all';
      e.shopTabs.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      this._renderShopItems();
    });

    e.shopGrid?.addEventListener('click', (ev) => {
      const btn = ev.target.closest?.('[data-shop-action]');
      if (!btn) return;
      unlockAudio(); Sfx.click();
      const act = btn.dataset.shopAction;
      const id = btn.dataset.itemId;
      if (act === 'buy') this.handlers.onBuyItem?.(id);
      else if (act === 'equip') this.handlers.onEquipItem?.(id);
    });

    e.emoteBar?.addEventListener('click', (ev) => {
      const btn = ev.target.closest?.('[data-emote]');
      if (!btn) return;
      const now = performance.now();
      if (this._lastEmoteAt && now - this._lastEmoteAt < 2200) return;
      this._lastEmoteAt = now;
      Sfx.chime();
      this.handlers.onSendEmote?.(btn.dataset.emote);
    });

    e.btnCopyRoomCode?.addEventListener('click', () => {
      const code = e.rlRoomCode?.textContent || '';
      if (code && navigator.clipboard?.writeText) navigator.clipboard.writeText(code).catch(() => {});
      Sfx.click();
      this.setLobbyStatus(`📋 Oda kodu kopyalandı: ${code}`, false);
    });

    e.btnSwitchTeam?.addEventListener('click', () => {
      Sfx.click();
      this.handlers.onSwitchTeam?.();
    });

    e.btnLeaveRoomLobby?.addEventListener('click', () => {
      Sfx.click();
      this.handlers.onLeaveRoomLobby?.();
    });

    e.btnStartRoomMatch?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.handlers.onStartRoomMatch?.();
    });

    e.btnFreePlay?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.handlers.onFreePlay?.(this.getSettings());
    });

    e.btnCamera?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.cycleCameraMode();
    });

    e.btnMute?.addEventListener('click', () => {
      unlockAudio();
      this.toggleMute();
    });

    e.btnSettings?.addEventListener('click', () => {
      // Önce aç/kapat, ses sonra (ilk basışta ses hatası ayarları kilitlemesin)
      this.toggleSettings();
      unlockAudio();
      Sfx.click();
    });

    e.btnCloseSettings?.addEventListener('click', () => {
      Sfx.click();
      this.closeSettings();
    });

    e.btnResumeMatch?.addEventListener('click', () => {
      Sfx.click();
      this.closeSettings();
    });

    e.btnLeaveMatch?.addEventListener('click', () => {
      Sfx.click();
      this.closeSettings();
      this.handlers.onLeaveMatch?.();
    });

    e.settingsDrawer?.addEventListener('click', (ev) => {
      // Açılış dokunuşunun click'i arka plana düşüp hemen kapatmasın
      if (performance.now() - (this._settingsOpenedAt || 0) < 450) return;
      if (ev.target === e.settingsDrawer) this.closeSettings();
    });

    e.setVolumeSlider?.addEventListener('input', () => {
      unlockAudio();
      const vol = Number(e.setVolumeSlider.value) / 100;
      this.prefs.volume = vol;
      if (vol > 0 && this.prefs.muted) {
        this.prefs.muted = false;
        setMute(false);
      }
      setVolume(vol);
      savePrefs(this.prefs);
      this._syncAudioDom();
    });

    e.setMuteBtn?.addEventListener('click', () => {
      unlockAudio();
      this.toggleMute();
    });

    e.btnRematch?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.hidePostMatch();
      this.handlers.onRematch?.();
    });

    e.btnBackToLobby?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.hidePostMatch();
      this.handlers.onBackToLobby?.();
    });

    e.btnHowTo?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.handlers.onHowToOpen?.();
    });

    e.btnHowToClose?.addEventListener('click', () => {
      Sfx.click();
      this.showHowTo(false);
      this.handlers.onHowToSeen?.();
    });

    e.btnHowToPractice?.addEventListener('click', () => {
      unlockAudio();
      Sfx.click();
      this.showHowTo(false);
      this.handlers.onHowToPractice?.();
    });

    const bindPractice = (el, kind) => {
      el?.addEventListener('click', () => {
        unlockAudio();
        Sfx.click();
        this.handlers.onPractice?.(kind);
      });
    };
    bindPractice(e.btnPracticeFk, 'fk');
    bindPractice(e.btnPracticePen, 'pen');
    bindPractice(e.btnPracticeGk, 'gk');

    e.btnPracticeNext?.addEventListener('click', () => {
      this.handlers.onPracticeNext?.();
      Sfx.click();
    });

    e.btnPracticeExit?.addEventListener('click', () => {
      this.handlers.onPracticeExit?.();
      Sfx.click();
    });

    e.btnFkShoot?.addEventListener('click', () => {
      this.handlers.onFkShoot?.();
      Sfx.click();
    });

    e.fkStyleBar?.querySelectorAll('.fk-style-btn').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const style = btn.dataset.fkStyle || 'normal';
        this.setFkStyle(style);
        this.handlers.onFkStyleChange?.(style);
        Sfx.click();
      });
    });

    // Oda pozisyon tahtası: boş slota geç, doluya takas isteği / host taşıması
    e.roomLobbyPanel?.addEventListener('click', (ev) => {
      const slotEl = ev.target.closest('[data-slot-team]');
      if (!slotEl) return;
      const team = slotEl.dataset.slotTeam;
      const slot = Number(slotEl.dataset.slot);
      const occupantId = slotEl.dataset.player || '';
      unlockAudio();
      Sfx.click();
      if (this._roomIsHost && this._selectedPlayerId) {
        this.handlers.onHostMove?.(this._selectedPlayerId, team, slot);
        this._selectedPlayerId = null;
        if (this._roomState) this.showRoomLobby(this._roomState, this._roomSelfId);
        return;
      }
      if (!occupantId) {
        this.handlers.onSelfSlot?.(team, slot);
        return;
      }
      if (occupantId === this._roomSelfId) {
        if (this._roomIsHost) {
          this._selectedPlayerId = occupantId;
          this.setLobbyStatus('👑 Oyuncu seçildi — şimdi taşınacağı slota dokun', false);
          if (this._roomState) this.showRoomLobby(this._roomState, this._roomSelfId);
        }
        return;
      }
      if (this._roomIsHost) {
        this._selectedPlayerId = occupantId;
        this.setLobbyStatus('👑 Oyuncu seçildi — şimdi taşınacağı slota dokun', false);
        if (this._roomState) this.showRoomLobby(this._roomState, this._roomSelfId);
        return;
      }
      this.handlers.onSwapRequest?.(occupantId);
    });

    e.btnSwapAccept?.addEventListener('click', () => {
      Sfx.click();
      this.hideSwapModal();
      this.handlers.onSwapResponse?.(this._swapFromId, true);
    });
    e.btnSwapDecline?.addEventListener('click', () => {
      Sfx.click();
      this.hideSwapModal();
      this.handlers.onSwapResponse?.(this._swapFromId, false);
    });

    // Frikik güç çubuğu: dikey sürükle, güç ayarlansın
    const fkWrap = e.fkPowerWrap;
    if (fkWrap) {
      let fkDragId = null;
      const fkFromEvent = (ev) => {
        const track = fkWrap.querySelector('.fk-power-track');
        if (!track) return;
        const r = track.getBoundingClientRect();
        if (r.height <= 0) return;
        const v = Math.max(0.05, Math.min(1, 1 - (ev.clientY - r.top) / r.height));
        this.setFkPower(v);
        this.handlers.onFkPower?.(v);
      };
      fkWrap.addEventListener('pointerdown', (ev) => {
        if (fkWrap.classList.contains('hidden')) return;
        fkDragId = ev.pointerId;
        try { fkWrap.setPointerCapture(ev.pointerId); } catch { /* yoksay */ }
        fkFromEvent(ev);
      });
      fkWrap.addEventListener('pointermove', (ev) => {
        if (ev.pointerId === fkDragId) fkFromEvent(ev);
      });
      const fkEnd = (ev) => { if (ev.pointerId === fkDragId) fkDragId = null; };
      fkWrap.addEventListener('pointerup', fkEnd);
      fkWrap.addEventListener('pointercancel', fkEnd);
    }
  }

  _initFullscreen() {
    // --app-w / --app-h CSS değişkenlerini hemen yaz, resize dinleyicilerini kur.
    initViewport();

    const apiOk = canUseFullscreenApi();
    const standalone = isStandalone();
    const iosNoApi = !apiOk && isIOS();

    // iOS Safari'de Fullscreen API yok (yalnızca Ana Ekrana Ekle PWA ile tam ekran).
    this._iosFullscreenHint = iosNoApi;
    this._iosHintShown = false;
    this._globalFullscreenHidden = standalone || !apiOk;

    const bind = (btn) => {
      if (!btn) return;
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        unlockAudio();
        Sfx.click();
        try {
          Promise.resolve(toggleFullscreen()).then(
            () => this._syncFullscreenState(),
            () => this._syncFullscreenState()
          );
        } catch {
          // API reddetti (kullanıcı hareketi yok / izin yok) — oyunu durdurma.
        }
      });
    };
    bind(this._el.btnFullscreen);
    bind(this._el.btnFullscreenGlobal);

    if (!apiOk) {
      // Çalışmayan düğmeyi göstermenin anlamı yok (iOS dâhil).
      this._el.btnFullscreen?.classList.add('hidden');
    }
    if (this._globalFullscreenHidden) {
      this._el.btnFullscreenGlobal?.classList.add('hidden');
    }

    this._onFullscreenChange = () => this._syncFullscreenState();
    document.addEventListener('fullscreenchange', this._onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this._onFullscreenChange);

    // F11: doğrudan tam ekran (tarayıcı yakalarsa da kendi tam ekranı devreye girer;
    // yakalayamazsa sayfa içi Fullscreen API ile biz açarız).
    this._onFullscreenKey = (ev) => {
      if (ev.code !== 'F11') return;
      ev.preventDefault();
      try {
        Promise.resolve(toggleFullscreen()).then(
          () => this._syncFullscreenState(),
          () => this._syncFullscreenState()
        );
      } catch {
        // yoksay: tarayıcının kendi F11'i yine de çalışır
      }
    };
    window.addEventListener('keydown', this._onFullscreenKey);
    this._armAutoFullscreen();

    this._syncFullscreenState();
  }

  _armAutoFullscreen() {
    // İlk dokunuşta otomatik tam ekran + yatay kilit denemesi (tarayıcı jest ister)
    if (this._autoFsArmed) return;
    if (this.prefs.autoFullscreen === 'off') return;
    if (!canUseFullscreenApi() || isStandalone()) return;
    this._autoFsArmed = true;
    const kick = () => {
      window.removeEventListener('pointerdown', kick, true);
      this._autoFsArmed = false;
      if (this.prefs.autoFullscreen === 'off' || isFullscreen()) return;
      Promise.resolve(enterFullscreen()).then(
        () => this._syncFullscreenState(),
        () => this._syncFullscreenState()
      );
    };
    this._autoFsKick = kick;
    window.addEventListener('pointerdown', kick, true);
  }

  _syncFullscreenState() {
    const fs = isFullscreen();
    const icon = fs ? '⤢' : '⛶';
    if (this._el.btnFullscreenIcon) this._el.btnFullscreenIcon.textContent = icon;
    if (this._el.btnFullscreenGlobalIcon) this._el.btnFullscreenGlobalIcon.textContent = icon;

    // CSS (html/body.is-fullscreen) bu sınıfı bekler: padding/scroll yok, global düğme gizli.
    if (document.documentElement) document.documentElement.classList.toggle('is-fullscreen', fs);
    if (document.body) document.body.classList.toggle('is-fullscreen', fs);

    this._syncGlobalFullscreenButton();
  }

  _syncGlobalFullscreenButton() {
    const btn = this._el.btnFullscreenGlobal;
    if (!btn) return;
    const hudVisible = this._el.hud ? !this._el.hud.classList.contains('hidden') : false;
    btn.classList.toggle('hidden', hudVisible || this._globalFullscreenHidden || isFullscreen());
  }

  showHowTo(visible) {
    this._el.howtoOverlay?.classList.toggle('hidden', !visible);
  }

  showDrill() {
    this._drillHtml = '';
    this._el.drillPanel?.classList.remove('hidden');
  }

  hideDrill() {
    this._el.drillPanel?.classList.add('hidden');
  }

  updateDrill(steps) {
    if (!this._el.drillPanel || !this._el.drillSteps || !Array.isArray(steps)) return;
    const html = steps
      .map((s) => `<div class="drill-step${s.done ? ' done' : ''}">${s.done ? '✅' : '⬜'} ${this._esc(s.label)}</div>`)
      .join('');
    if (html !== this._drillHtml) {
      this._drillHtml = html;
      this._el.drillSteps.innerHTML = html;
    }
    if (this._el.drillPanel.classList.contains('hidden')) {
      this._el.drillPanel.classList.remove('hidden');
    }
  }

  showPractice(on) {
    this._el.practicePanel?.classList.toggle('hidden', !on);
  }

  setPracticeInfo(txt) {
    if (this._el.practiceInfo) this._el.practiceInfo.textContent = txt;
  }

  showSwapRequest(fromName, fromId) {
    this._swapFromId = fromId;
    if (this._el.swapFromName) this._el.swapFromName.textContent = fromName;
    this._el.swapModal?.classList.remove('hidden');
  }

  hideSwapModal() {
    this._el.swapModal?.classList.add('hidden');
  }

  showFkAim(on, mode = 'free-kick') {
    this._el.fkPowerWrap?.classList.toggle('hidden', !on);
    this._el.btnFkShoot?.classList.toggle('hidden', !on);
    // Taç atışında falso barı gizli; frikik/penaltı/kornerde açık
    const showStyles = Boolean(on && mode !== 'throw-in');
    this._el.fkStyleBar?.classList.toggle('hidden', !showStyles);
    if (on && this._el.btnFkShoot) {
      if (mode === 'throw-in') this._el.btnFkShoot.textContent = '👐 TAÇ AT';
      else if (mode === 'corner') this._el.btnFkShoot.textContent = '🚩 ORTA AÇ';
      else if (mode === 'penalty') this._el.btnFkShoot.textContent = '🎯 PENALTI';
      else this._el.btnFkShoot.textContent = '⚡ ŞUT VUR';
    }
    if (on) this.setFkStyle('normal');
  }

  setFkStyle(style) {
    this._el.fkStyleBar?.querySelectorAll('.fk-style-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fkStyle === style);
    });
  }

  setSetPieceTimer(ratio) {
    const bar = this._el.setPieceTimerBar;
    const fill = this._el.setPieceTimerFill;
    if (!bar || !fill) return;
    if (ratio === null || ratio === undefined || ratio < 0) {
      bar.classList.add('hidden');
      bar.classList.remove('urgent');
      fill.style.width = '0%';
      return;
    }
    const pct = Math.max(0, Math.min(100, ratio * 100));
    bar.classList.remove('hidden');
    bar.classList.toggle('urgent', pct >= 70);
    fill.style.width = `${pct.toFixed(1)}%`;
  }

  setFkPower(power) {
    const v = Math.max(0.05, Math.min(1, Number(power) || 0.55));
    this._fkPower = v;
    if (this._el.fkPowerFill) this._el.fkPowerFill.style.height = `${Math.round(v * 100)}%`;
    if (this._el.fkPowerPct) this._el.fkPowerPct.textContent = `${Math.round(v * 100)}%`;
  }

  showDesktopBlockIfNeeded() {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const forceMobile = params.get('mobile') === '1' || params.get('preview') === '1';
    const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
    if (forceMobile || isLocal) {
      document.body.classList.add('touch-active');
      return;
    }
    const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const touchPoints = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
    if (!coarse && !touchPoints) {
      this._el.desktopBlock?.classList.remove('hidden');
    }
  }

  showAuth(visible) {
    this._el.authOverlay?.classList.toggle('hidden', !visible);
  }

  setAuthStatus(text, isError = false) {
    const el = this._el.authStatus;
    if (!el) return;
    if (!text) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.classList.remove('hidden');
    el.classList.toggle('error', Boolean(isError));
  }

  setProfile(user) {
    const e = this._el;
    this._currentUser = user || null;
    if (!user) {
      if (e.profName) e.profName.textContent = this.prefs.playerName || 'Misafir';
      if (e.profRank) e.profRank.textContent = 'Misafir';
      if (e.profElo) e.profElo.textContent = '— ELO';
      if (e.profStatsLine) e.profStatsLine.textContent = 'Kayıt olursan HexCoin, kozmetik, ELO ve kariyerin kaydedilir.';
      if (e.walletCoins) e.walletCoins.textContent = '🪙 0';
      if (e.walletGems) e.walletGems.textContent = '💎 0';
      if (e.walletLevel) e.walletLevel.textContent = 'Lv.1';
      e.btnDailyReward?.classList.remove('ready');
      return;
    }
    this.prefs.playerName = user.username;
    savePrefs(this.prefs);
    const proBadge = user.has_hexpass ? ' 👑' : '';
    if (e.profName) e.profName.textContent = `${user.username}${proBadge}`;
    if (e.profRank) e.profRank.textContent = user.rank || 'Bronz';
    if (e.profElo) e.profElo.textContent = `${user.elo ?? 1000} ELO`;
    if (e.profStatsLine) {
      e.profStatsLine.textContent = `${user.matches ?? 0} Maç · ${user.wins ?? 0}G ${user.draws ?? 0}B ${user.losses ?? 0}M · ${user.goals ?? 0} Gol · ${user.saves ?? 0} Kurtarış`;
    }
    if (e.walletCoins) e.walletCoins.textContent = `🪙 ${user.coins ?? 0}`;
    if (e.walletGems) e.walletGems.textContent = `💎 ${user.gems ?? 0}`;
    if (e.walletLevel) e.walletLevel.textContent = `Lv.${user.level ?? 1}`;
    if (e.btnDailyReward) {
      e.btnDailyReward.classList.toggle('ready', Boolean(user.daily_ready));
      e.btnDailyReward.textContent = user.daily_ready ? '🎁 Günlük AL!' : `🔥 ${user.streak || 1} Gün`;
    }
    if (this._shopData) this._renderShopItems();
  }

  showShop(visible, shopData = null, allowExternalCheckout = true) {
    if (shopData) this._shopData = shopData;
    this._allowCheckout = allowExternalCheckout;
    this._shopCat = this._shopCat || 'all';
    this._el.shopOverlay?.classList.toggle('hidden', !visible);
    if (visible) this._renderShopItems();
  }

  _renderShopItems() {
    const e = this._el;
    if (!e.shopGrid || !this._shopData) return;
    const u = this._currentUser;
    const owned = new Set(u?.owned_items || ['ball_classic', 'trail_cyan', 'goal_classic']);
    const items = (this._shopData.items || []).filter((it) => this._shopCat === 'all' || it.slot === this._shopCat);
    e.shopGrid.innerHTML = items.map((it) => {
      const isOwned = owned.has(it.id) || (it.slot === 'pass' && u?.has_hexpass);
      const isEq = (it.slot === 'ball' && u?.equipped_ball === it.id)
        || (it.slot === 'trail' && u?.equipped_trail === it.id)
        || (it.slot === 'goal' && u?.equipped_goal === it.id)
        || (it.slot === 'pass' && u?.has_hexpass);
      const curIcon = it.currency === 'gems' ? '💎' : '🪙';
      let btnHtml;
      if (isEq) {
        btnHtml = `<button type="button" class="btn-secondary btn-xs" disabled>✅ Kuşanıldı</button>`;
      } else if (isOwned) {
        btnHtml = `<button type="button" class="btn-accent btn-xs" data-shop-action="equip" data-item-id="${this._esc(it.id)}">Kuşan</button>`;
      } else {
        btnHtml = `<button type="button" class="btn-primary-cta btn-xs" style="padding:6px 10px;font-size:12px" data-shop-action="buy" data-item-id="${this._esc(it.id)}">${curIcon} ${it.price} Satın Al</button>`;
      }
      return `
        <div class="shop-item${isEq ? ' equipped' : ''}">
          <div class="shop-item-top">
            <span style="font-size:20px">${this._esc(it.icon || '✨')}</span>
            <span class="shop-swatch" style="background:${this._esc(it.color || '#22d3ee')}"></span>
          </div>
          <div class="shop-item-name">${this._esc(it.name)}</div>
          <div class="shop-item-desc">${this._esc(it.desc)}</div>
          ${btnHtml}
        </div>
      `;
    }).join('');

    if (e.gemPacksSection && e.gemPacksRow) {
      e.gemPacksSection.classList.toggle('hidden', !this._allowCheckout);
      if (this._allowCheckout) {
        e.gemPacksRow.innerHTML = (this._shopData.gem_packs || []).map((pk) => {
          const href = pk.checkout_url
            ? `onclick="window.open('${this._esc(pk.checkout_url)}','_blank')"`
            : `onclick="alert('Ödeme linki henüz yapılandırılmadı. Render ortam değişkenlerine CHECKOUT_PACK_STARTER_URL / PRO / LEGEND ekleyerek Stripe, Shopier veya Iyzico bağlayabilirsin.')"`;
          return `<button type="button" class="gem-pack-btn" ${href}>💎 ${pk.gems} Gem<small>${this._esc(pk.price_label)}</small></button>`;
        }).join('');
      }
    }
  }

  renderOpenRooms(rooms = []) {
    const list = this._el.openRoomsList;
    if (!list) return;
    if (!rooms.length) {
      list.innerHTML = '<div class="empty-rooms">Şu an açık oda yok — soldan bir oda kurabilir veya Hızlı 3v3 Maç başlatabilirsin.</div>';
      return;
    }
    list.innerHTML = rooms.map((r) => {
      const statusBadge = r.in_match
        ? `<span class="ori-tag live">Maçta (${r.score_blue}-${r.score_red})</span>`
        : `<span class="ori-tag">Bekliyor</span>`;
      const full = r.player_count >= (r.max_players || 6);
      return `
        <div class="open-room-item">
          <div>
            <div class="ori-title">${this._esc(r.name)} ${statusBadge}</div>
            <div class="ori-meta">Kurucu: ${this._esc(r.host_name)} · ${r.player_count}/6 Oyuncu · Kod: <b class="mono">${this._esc(r.code)}</b></div>
          </div>
          <button type="button" class="btn-accent btn-sm" data-join-code="${this._esc(r.code)}" ${full ? 'disabled' : ''}>${full ? 'Dolu' : '▶ GİR'}</button>
        </div>
      `;
    }).join('');
  }

  showRoomLobby(room, selfId) {
    const e = this._el;
    if (room) {
      this._roomState = room;
      this._roomSelfId = selfId;
      this._roomIsHost = room.host_id === selfId;
    }
    if (!room) {
      e.lobbyMainGrid?.classList.remove('hidden');
      e.roomLobbyPanel?.classList.add('hidden');
      return;
    }
    e.lobbyMainGrid?.classList.add('hidden');
    e.roomLobbyPanel?.classList.remove('hidden');
    if (e.rlRoomName) e.rlRoomName.textContent = room.name || `Oda ${room.code}`;
    if (e.rlRoomCode) e.rlRoomCode.textContent = room.code || '-----';

    const renderTeam = (team) => {
      const players = (room.players || []).filter((p) => p.team === team);
      const rows = [];
      for (let s = 0; s < 3; s++) {
        const found = players.find((p) => p.slot === s);
        if (found) {
          const crown = found.is_host ? ' 👑' : '';
          const you = found.id === selfId ? ' (Sen)' : '';
          const sel = this._selectedPlayerId === found.id ? ' selected' : '';
          rows.push(`<button type="button" class="rtc-slot${sel}" data-slot-team="${team}" data-slot="${s}" data-player="${this._esc(found.id)}">${this._esc(found.name)}${crown}${you}</button>`);
        } else {
          rows.push(`<button type="button" class="rtc-slot bot" data-slot-team="${team}" data-slot="${s}" data-player="">🤖 Boş slot — geçmek için dokun</button>`);
        }
      }
      return rows.join('');
    };

    if (e.rlBlueSlots) e.rlBlueSlots.innerHTML = renderTeam('blue');
    if (e.rlRedSlots) e.rlRedSlots.innerHTML = renderTeam('red');

    const isHost = room.host_id === selfId;
    if (e.btnStartRoomMatch) {
      e.btnStartRoomMatch.classList.toggle('hidden', !isHost);
    }
    if (e.rlBotNotice) {
      e.rlBotNotice.textContent = isHost
        ? 'Hazırsan MAÇI BAŞLAT butonuna bas (boş yerler botla dolar).'
        : 'Oda kurucusunun maçı başlatması bekleniyor…';
    }
  }

  showLeaderboard(players = []) {
    const modal = this._el.leaderboardModal;
    const body = this._el.leaderboardBody;
    if (!modal || !body) return;
    if (!players.length) {
      body.innerHTML = '<div class="empty-rooms">Henüz kayıtlı maç verisi yok.</div>';
    } else {
      body.innerHTML = players.map((p, i) => `
        <div class="lb-row">
          <span><b>#${i + 1}</b> ${this._esc(p.username)} <span class="rank-pill">${this._esc(p.rank)}</span></span>
          <span class="mono"><b>${p.elo} ELO</b> · ${p.goals}G / ${p.assists}A</span>
        </div>
      `).join('');
    }
    modal.classList.remove('hidden');
  }

  _esc(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  cycleCameraMode() {
    const idx = CAMERA_MODES.indexOf(this.prefs.cameraMode);
    const next = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
    this._updatePref('cameraMode', next);
    return next;
  }

  toggleMute() {
    this.prefs.muted = !this.prefs.muted;
    setMute(this.prefs.muted);
    savePrefs(this.prefs);
    this._syncAudioDom();
    if (!this.prefs.muted) Sfx.click();
  }

  showLobby(visible) {
    this._el.lobbyOverlay?.classList.toggle('hidden', !visible);

    // iOS Safari (API yok): tek seferlik, bloklamayan tam ekran ipucu.
    if (visible && this._iosFullscreenHint && !this._iosHintShown) {
      this._iosHintShown = true;
      this.showToast('Tam ekran için: Paylaş → Ana Ekrana Ekle', 'info', 5200);
    }
  }

  showHud(visible) {
    this._el.hud?.classList.toggle('hidden', !visible);
    this._el.emoteBar?.classList.toggle('hidden', !visible);
    this._el.miniRadar?.classList.toggle('hidden', !visible);
    // Global tam ekran düğmesi yalnızca maç öncesi ekranlarda görünür.
    this._syncGlobalFullscreenButton();
  }

  setLobbyStatus(text, isError = false) {
    const el = this._el.lobbyStatus;
    if (!el) return;
    if (!text) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = text;
    el.classList.remove('hidden');
    el.classList.toggle('error', Boolean(isError));
  }

  setRoomCode(code) {
    const clean = code ? String(code).trim().toUpperCase() : '';
    if (this._dirty.roomCode === clean) return;
    this._dirty.roomCode = clean;
    if (!clean) {
      this._el.roomBadge?.classList.add('hidden');
    } else {
      this._el.roomBadge?.classList.remove('hidden');
      if (this._el.roomCodeText) this._el.roomCodeText.textContent = clean;
    }
  }

  setScore(blue, red) {
    const b = Math.max(0, blue | 0);
    const r = Math.max(0, red | 0);
    if (this._dirty.scoreBlue !== b) {
      this._dirty.scoreBlue = b;
      if (this._el.scoreBlue) this._el.scoreBlue.textContent = String(b);
    }
    if (this._dirty.scoreRed !== r) {
      this._dirty.scoreRed = r;
      if (this._el.scoreRed) this._el.scoreRed.textContent = String(r);
    }
  }

  setClock(secondsRemaining, { goldenGoal = false, phaseLabel = '3v3 MAÇ' } = {}) {
    const sec = Math.max(0, Math.ceil(secondsRemaining || 0));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    const clockStr = goldenGoal ? 'ALTIN GOL' : `${mm}:${ss}`;
    const pStr = goldenGoal ? 'UZATMA' : phaseLabel;

    if (this._dirty.clockStr !== clockStr) {
      this._dirty.clockStr = clockStr;
      if (this._el.matchClock) this._el.matchClock.textContent = clockStr;
    }
    if (this._dirty.phaseStr !== pStr) {
      this._dirty.phaseStr = pStr;
      if (this._el.matchPhase) this._el.matchPhase.textContent = pStr;
    }
    if (this._dirty.golden !== goldenGoal) {
      this._dirty.golden = goldenGoal;
      this._el.clockPill?.classList.toggle('golden', Boolean(goldenGoal));
    }
  }

  updatePerf({ fps = 60, frameMs = 16.6, pingMs = null, renderScale = 1.0 } = {}) {
    const now = performance.now();
    if (now - this._lastPerfTs < 240) return;
    this._lastPerfTs = now;

    const fVal = Math.max(1, Math.round(fps));
    const fpsStr = `${fVal} FPS`;
    const msStr = `${Number(frameMs || 16.6).toFixed(1)} ms`;
    const scaleStr = `${Number(renderScale || 1).toFixed(2)}x`;
    const pingStr = pingMs === null || pingMs === undefined ? '' : `${Math.round(pingMs)} ms`;
    const dotState = fVal >= 58 ? 'ok' : fVal >= 45 ? 'warn' : 'bad';

    if (this._dirty.fpsStr !== fpsStr && this._el.fpsVal) {
      this._dirty.fpsStr = fpsStr;
      this._el.fpsVal.textContent = fpsStr;
    }
    if (this._dirty.msStr !== msStr && this._el.frameTimeVal) {
      this._dirty.msStr = msStr;
      this._el.frameTimeVal.textContent = msStr;
    }
    if (this._dirty.scaleStr !== scaleStr && this._el.scaleVal) {
      this._dirty.scaleStr = scaleStr;
      this._el.scaleVal.textContent = scaleStr;
    }
    if (this._dirty.pingStr !== pingStr) {
      this._dirty.pingStr = pingStr;
      const showPing = Boolean(pingStr);
      this._el.pingSep?.classList.toggle('hidden', !showPing);
      this._el.pingVal?.classList.toggle('hidden', !showPing);
      if (showPing && this._el.pingVal) this._el.pingVal.textContent = pingStr;
    }
    if (this._dirty.dotState !== dotState && this._el.fpsDot) {
      this._dirty.dotState = dotState;
      this._el.fpsDot.classList.remove('warn', 'bad');
      if (dotState !== 'ok') this._el.fpsDot.classList.add(dotState);
    }
  }

  updateMeters({ stamina = 100, kickCharge = 0 } = {}) {
    const sPct = Math.max(0, Math.min(100, Math.round(stamina)));
    const cPct = Math.max(0, Math.min(100, Math.round(kickCharge * 100)));

    if (this._dirty.staminaPct !== sPct) {
      this._dirty.staminaPct = sPct;
      if (this._el.staminaFill) this._el.staminaFill.style.transform = `scaleX(${(sPct / 100).toFixed(2)})`;
      if (this._el.staminaPct) this._el.staminaPct.textContent = `${sPct}%`;
    }
    if (this._dirty.chargePct !== cPct) {
      this._dirty.chargePct = cPct;
      if (this._el.chargeFill) this._el.chargeFill.style.transform = `scaleX(${(cPct / 100).toFixed(2)})`;
      if (this._el.chargePct) this._el.chargePct.textContent = `${cPct}%`;
    }
  }

  showCountdown(text) {
    const str = text ? String(text) : '';
    if (!str) { this.hideCountdown(); return; }
    this._el.countdownOverlay?.classList.remove('hidden');
    if (this._dirty.countdown !== str && this._el.countdownText) {
      this._dirty.countdown = str;
      this._el.countdownText.textContent = str;
    }
  }

  hideCountdown() {
    this._dirty.countdown = '';
    this._el.countdownOverlay?.classList.add('hidden');
  }

  showGoalBanner({ team = 'blue', scorerName = '', assistName = '', shotSpeedKmh = 0, isGoldenGoal = false } = {}) {
    const el = this._el.goalBanner;
    if (!el) return;
    el.classList.remove('hidden', 'team-blue', 'team-red', 'golden');
    el.classList.add(team === 'red' ? 'team-red' : 'team-blue');
    if (isGoldenGoal) el.classList.add('golden');
    if (this._el.goalTag) {
      const teamLabel = team === 'red' ? 'KIRMIZI TAKIM' : 'MAVİ TAKIM';
      this._el.goalTag.textContent = isGoldenGoal ? `⚡ ALTIN GOL · ${teamLabel}` : teamLabel;
    }
    if (this._el.goalTitle) this._el.goalTitle.textContent = isGoldenGoal ? 'ALTIN GOL!' : 'GOOOOL!';
    if (this._el.goalSub) {
      const parts = [];
      if (scorerName) parts.push(`⚽ ${scorerName}`);
      if (assistName) parts.push(`🎯 Asist: ${assistName}`);
      if (shotSpeedKmh > 0) parts.push(`⚡ ${Math.round(shotSpeedKmh)} km/sa`);
      this._el.goalSub.textContent = parts.join(' · ') || 'Müthiş Bitiriş!';
    }
  }

  hideGoalBanner() {
    this._el.goalBanner?.classList.add('hidden');
  }

  _toastHost() {
    const hudVisible = this._el.hud ? !this._el.hud.classList.contains('hidden') : false;
    if (hudVisible && this._el.toastArea) return this._el.toastArea;

    // HUD gizliyken (lobi/giriş) gövde seviyesinde toast alanı kullan.
    let host = document.getElementById('globalToastArea');
    if (!host) {
      host = document.createElement('div');
      host.id = 'globalToastArea';
      host.className = 'toast-area toast-area-global';
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    return host;
  }

  showToast(message, type = 'info', durationMs = 2400) {
    const area = this._toastHost();
    if (!area || !message) return;
    while (area.childElementCount >= 3) area.firstElementChild?.remove();
    const node = document.createElement('div');
    node.className = `hud-toast ${type}`;
    node.textContent = message;
    area.appendChild(node);
    setTimeout(() => node.remove(), durationMs);
  }

  openSettings() {
    if (this._settingsOpen) return;
    this._settingsOpen = true;
    this._settingsOpenedAt = performance.now();
    this._el.settingsDrawer?.classList.remove('hidden');
    this.handlers.onSettingsChange?.(true);
  }

  closeSettings() {
    if (!this._settingsOpen) return;
    this._settingsOpen = false;
    this._el.settingsDrawer?.classList.add('hidden');
    this.handlers.onSettingsChange?.(false);
  }

  toggleSettings() {
    if (this._settingsOpen) this.closeSettings();
    else this.openSettings();
    return this._settingsOpen;
  }

  updateMiniRadar(dt, players, ball, humanIdx) {
    const cv = this._el.miniRadar;
    if (!cv || cv.classList.contains('hidden')) return;
    this._radarAcc = (this._radarAcc || 0) + dt;
    if (this._radarAcc < 0.04) return;
    this._radarAcc = 0;
    const ctx = this._radarCtx || (this._radarCtx = cv.getContext('2d'));
    const w = cv.width, h = cv.height;
    if (!this._radarBg) {
      const bg = document.createElement('canvas');
      bg.width = w; bg.height = h;
      const b = bg.getContext('2d');
      b.fillStyle = 'rgba(10, 22, 18, 0.88)';
      b.fillRect(0, 0, w, h);
      b.strokeStyle = 'rgba(255,255,255,0.28)';
      b.lineWidth = 1.2;
      b.strokeRect(4, 4, w - 8, h - 8);
      b.beginPath(); b.moveTo(w * 0.5, 4); b.lineTo(w * 0.5, h - 4); b.stroke();
      b.beginPath(); b.arc(w * 0.5, h * 0.5, 11, 0, Math.PI * 2); b.stroke();
      this._radarBg = bg;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this._radarBg, 0, 0);
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (!p.active) continue;
      const rx = (p.x / 60 + 0.5) * (w - 10) + 5;
      const ry = (p.z / 38 + 0.5) * (h - 10) + 5;
      ctx.beginPath();
      ctx.arc(rx, ry, i === humanIdx ? 4.2 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = p.team === 'blue' ? '#38bdf8' : '#f87171';
      ctx.fill();
      if (i === humanIdx) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }
    }
    if (ball) {
      const bx = (ball.x / 60 + 0.5) * (w - 10) + 5;
      const by = (ball.z / 38 + 0.5) * (h - 10) + 5;
      ctx.beginPath();
      ctx.arc(bx, by, 2.7, 0, Math.PI * 2);
      ctx.fillStyle = '#fde047';
      ctx.fill();
    }
  }

  _shareLastMatchCard() {
    const m = this._lastPostMatch;
    if (!m) return;
    const c = document.createElement('canvas');
    c.width = 1080; c.height = 1920;
    const ctx = c.getContext('2d');
    const bg = ctx.createLinearGradient(0, 0, 0, 1920);
    bg.addColorStop(0, '#070d1c'); bg.addColorStop(1, '#112240');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 1080, 1920);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#22d3ee'; ctx.font = 'bold 52px sans-serif';
    ctx.fillText('HEXARENA 3D • MAÇ SONUCU', 540, 200);
    ctx.fillStyle = '#ffffff'; ctx.font = '900 185px sans-serif';
    ctx.fillText(`${m.blueScore}  -  ${m.redScore}`, 540, 440);
    ctx.fillStyle = '#facc15'; ctx.font = 'bold 42px sans-serif';
    ctx.fillText(`★ MVP: ${m.mvp?.name || 'Kaptan'}`, 540, 540);
    const st = m.stats || {};
    const rows = [
      ['TOPLA OYNAMA', `${st.bluePoss ?? 50}%`, `${st.redPoss ?? 50}%`],
      ['ŞUT', `${st.blueShots ?? 0}`, `${st.redShots ?? 0}`],
      ['PAS', `${st.bluePasses ?? 0}`, `${st.redPasses ?? 0}`],
      ['KURTARIŞ', `${st.blueSaves ?? 0}`, `${st.redSaves ?? 0}`],
    ];
    rows.forEach(([lbl, bv, rv], idx) => {
      const y = 760 + idx * 170;
      ctx.fillStyle = '#94a3b8'; ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(lbl, 540, y);
      ctx.fillStyle = '#38bdf8'; ctx.textAlign = 'left'; ctx.fillText(bv, 120, y);
      ctx.fillStyle = '#f87171'; ctx.textAlign = 'right'; ctx.fillText(rv, 960, y);
    });
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.textAlign = 'center'; ctx.font = '32px sans-serif';
    ctx.fillText(location.host || 'HexArena 3D', 540, 1810);
    c.toBlob(async (blob) => {
      if (!blob) return;
      const file = new File([blob], 'hexarena-skor.png', { type: 'image/png' });
      try {
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: 'HexArena 3D Maç Sonucu' });
          return;
        }
      } catch { /* fallback */ }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'hexarena-skor.png';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      this.showToast('📤 Skor kartı PNG indirildi!', 'success', 2200);
    }, 'image/png');
  }

  showPostMatch({ winner = 'blue', blueScore = 0, redScore = 0, mvp = null, stats = {} } = {}) {
    this._lastPostMatch = { winner, blueScore, redScore, mvp, stats };
    const e = this._el;
    if (!e.postMatchOverlay) return;
    if (e.pmResultBadge) e.pmResultBadge.textContent = winner === 'draw' ? 'BERABERLİK' : 'MAÇ SONUCU';
    if (e.pmHeadline) {
      e.pmHeadline.textContent =
        winner === 'blue' ? 'MAVİ TAKIM KAZANDI!' : winner === 'red' ? 'KIRMIZI TAKIM KAZANDI!' : 'MAÇ BERABERE BİTTİ!';
    }
    if (e.pmFinalScore) e.pmFinalScore.textContent = `${blueScore} - ${redScore}`;
    if (e.pmMvpName) e.pmMvpName.textContent = mvp?.name || this.prefs.playerName || 'Kaptan';
    if (e.pmMvpSummary) e.pmMvpSummary.textContent = `${mvp?.goals ?? 0} Gol · ${mvp?.assists ?? 0} Asist · ${mvp?.shots ?? 0} Şut`;
    if (e.statGoals) e.statGoals.textContent = String(stats.goals ?? 0);
    if (e.statAssists) e.statAssists.textContent = String(stats.assists ?? 0);
    if (e.statShots) e.statShots.textContent = String(stats.shots ?? 0);
    if (e.statSaves) e.statSaves.textContent = String(stats.saves ?? 0);
    if (e.statPasses) e.statPasses.textContent = String(stats.passes ?? 0);
    if (e.statPossession) e.statPossession.textContent = `${Math.round(stats.possessionBlue ?? 50)}% - ${Math.round(stats.possessionRed ?? 50)}%`;
    e.postMatchOverlay.classList.remove('hidden');
  }

  hidePostMatch() {
    this._el.postMatchOverlay?.classList.add('hidden');
  }
}
