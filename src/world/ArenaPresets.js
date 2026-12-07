export const ARENA_PRESETS = {
  champions: {
    turfPrimary: 0x1b7537,
    turfStripe: 0x228942,
    lineColor: 0xf8fafc,
    wallGlow: 0x38bdf8,
    skyTop: 0x050b18,
    skyBottom: 0x112442,
    fogColor: 0x0b162a,
    accentBlue: 0x2563eb,
    accentRed: 0xdc2626,
    gkBlue: 0xfacc15,
    gkRed: 0x10b981,
  },
  daylight: {
    turfPrimary: 0x23823d,
    turfStripe: 0x2c9749,
    lineColor: 0xffffff,
    wallGlow: 0xf59e0b,
    skyTop: 0x1e40af,
    skyBottom: 0x7dd3fc,
    fogColor: 0x4b87b8,
    accentBlue: 0x1d4ed8,
    accentRed: 0xb91c1c,
    gkBlue: 0xeab308,
    gkRed: 0x0d9488,
  },
  neon: {
    turfPrimary: 0x0d4430,
    turfStripe: 0x12573d,
    lineColor: 0x00ffe5,
    wallGlow: 0xd946ef,
    skyTop: 0x05010f,
    skyBottom: 0x1a0b3d,
    fogColor: 0x100826,
    accentBlue: 0x00d4ff,
    accentRed: 0xff2d78,
    gkBlue: 0xfde047,
    gkRed: 0x34d399,
  },
};

export function getThemePreset(themeName = 'champions') {
  return ARENA_PRESETS[themeName] || ARENA_PRESETS.champions;
}

export const TURKISH_CALLOUTS = {
  goal: ['MÜTHİŞ GOL!', 'GOOOOL!', 'FİLELERİ HAVALANDIRDI!', 'AĞLAR SALLANDI!'],
  hattrick: ['HAT-TRICK!', 'ÜÇ GOL BİRDEN!', 'SAHANIN YILDIZI!'],
  goldenGoal: ['ALTIN GOL!', 'MAÇ BİTTİ, EFSANE YAZILDI!'],
  save: ['İNANILMAZ KURTARIŞ!', 'ÇİZGİDEN ÇIKTI!', 'GEÇİT YOK!'],
  kickoff: ['BAŞLAMA VURUŞU!', 'MAÇ BAŞLADI!'],
  fulltime: ['BİTİŞ DÜDÜĞÜ!', 'MAÇ SONA ERDİ!'],
};
