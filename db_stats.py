"""HexArena 3D — Neon PostgreSQL / SQLite WAL Account, Career Stats & Leaderboard Database.

Backend selection:
    * If env var DATABASE_URL is set -> Neon PostgreSQL via psycopg2 ThreadedConnectionPool
      (table: hexarena_users).
    * Otherwise -> local SQLite in WAL mode (hexarena.db).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "hexarena.db"

DATABASE_URL = (os.environ.get("DATABASE_URL") or "").strip()
USE_POSTGRES = bool(DATABASE_URL)

_SQLITE_LOCK = threading.Lock()
_SQLITE_CONN: Optional[sqlite3.Connection] = None
_PG_POOL = None  # psycopg2.pool.ThreadedConnectionPool
_INITIALIZED = False

ELO_FLOOR = 100
ELO_DEFAULT = 1000

USERNAME_MIN = 2
USERNAME_MAX = 20
PASSWORD_MIN = 3
PASSWORD_MAX = 64

DEFAULT_OWNED_ITEMS = ["ball_classic", "trail_cyan", "goal_classic"]

SHOP_CATALOG: List[Dict[str, Any]] = [
    {"id": "ball_classic", "slot": "ball", "name": "Klasik Şampiyonlar", "desc": "Efsanevi siyah-beyaz yıldız topu", "currency": "coins", "price": 0, "color": "#f8fafc", "icon": "⚽"},
    {"id": "ball_cyber", "slot": "ball", "name": "Cyber Neon Hex", "desc": "Parlayan camgöbeği fütüristik altıgen top", "currency": "coins", "price": 300, "color": "#22d3ee", "icon": "💠"},
    {"id": "ball_gold", "slot": "ball", "name": "Altın Kupa Topu", "desc": "Metalik altın şampiyonluk özel topu", "currency": "coins", "price": 650, "color": "#facc15", "icon": "🏆"},
    {"id": "ball_plasma", "slot": "ball", "name": "Plazma Süpernova", "desc": "Yüksek enerjili mor-turuncu plazma topu", "currency": "gems", "price": 40, "color": "#f43f5e", "icon": "🔥"},
    {"id": "trail_cyan", "slot": "trail", "name": "Buz Mavisi İz", "desc": "Standart neon şut izi", "currency": "coins", "price": 0, "color": "#38bdf8", "icon": "❄️"},
    {"id": "trail_gold", "slot": "trail", "name": "Altın Yıldırım", "desc": "Şutlarda altın şimşek parçacıkları", "currency": "coins", "price": 350, "color": "#fbbf24", "icon": "⚡"},
    {"id": "trail_crimson", "slot": "trail", "name": "Kızıl Alev", "desc": "Sert şutlarda alev kırmızısı kuyruk", "currency": "coins", "price": 500, "color": "#ef4444", "icon": "☄️"},
    {"id": "trail_prism", "slot": "trail", "name": "Hiper Prizma", "desc": "Fütüristik neon eflatun-turkuaz iz", "currency": "gems", "price": 35, "color": "#c084fc", "icon": "🌈"},
    {"id": "goal_classic", "slot": "goal", "name": "Klasik Konfeti", "desc": "Standart gol kutlama konfetisi", "currency": "coins", "price": 0, "color": "#e2e8f0", "icon": "🎉"},
    {"id": "goal_cyber", "slot": "goal", "name": "Siber Şok Dalgası", "desc": "Turkuaz holografik enerji patlaması", "currency": "coins", "price": 400, "color": "#06b6d4", "icon": "🌀"},
    {"id": "goal_gold", "slot": "goal", "name": "Altın Yağmuru", "desc": "Şampiyonlara özel altın konfeti ve ışık", "currency": "coins", "price": 700, "color": "#eab308", "icon": "✨"},
    {"id": "goal_supernova", "slot": "goal", "name": "Süpernova Patlaması", "desc": "Efsanevi çift dalga plazma gol efekti", "currency": "gems", "price": 50, "color": "#f97316", "icon": "💥"},
    {"id": "hexpass_pro", "slot": "pass", "name": "HexPass Pro · Sezon 1", "desc": "+%50 XP & Coin bonusu + Pro rozeti + Altın Kupa Topu", "currency": "gems", "price": 100, "color": "#facc15", "icon": "👑"},
]
SHOP_BY_ID: Dict[str, Dict[str, Any]] = {item["id"]: item for item in SHOP_CATALOG}

# ---------------------------------------------------------------------------
# Rank
# ---------------------------------------------------------------------------
def compute_rank(elo: int, goals: int) -> str:
    if elo >= 1900 and goals >= 50:
        return "PES Efsanesi"
    if elo >= 1650:
        return "Şampiyon"
    if elo >= 1450:
        return "Elmas"
    if elo >= 1300:
        return "Platin"
    if elo >= 1150:
        return "Altın"
    if elo >= 1040:
        return "Gümüş"
    return "Bronz"


# ---------------------------------------------------------------------------
# Backend connection helpers
# ---------------------------------------------------------------------------
def _get_sqlite_conn() -> sqlite3.Connection:
    global _SQLITE_CONN
    if _SQLITE_CONN is None:
        _SQLITE_CONN = sqlite3.connect(str(DB_PATH), check_same_thread=False, timeout=30)
        _SQLITE_CONN.row_factory = sqlite3.Row
        _SQLITE_CONN.execute("PRAGMA journal_mode=WAL;")
        _SQLITE_CONN.execute("PRAGMA synchronous=NORMAL;")
    return _SQLITE_CONN


def _get_pg_pool():
    global _PG_POOL
    if _PG_POOL is None:
        from psycopg2 import pool as pg_pool

        _PG_POOL = pg_pool.ThreadedConnectionPool(
            minconn=1,
            maxconn=int(os.environ.get("PG_POOL_MAX", "10")),
            dsn=DATABASE_URL,
        )
    return _PG_POOL


@contextmanager
def _db_cursor() -> Iterator[Any]:
    """Yield a DB-API cursor, committing / rolling back automatically."""
    if USE_POSTGRES:
        pool = _get_pg_pool()
        conn = pool.getconn()
        cur = conn.cursor()
        try:
            yield cur
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            cur.close()
            pool.putconn(conn)
    else:
        with _SQLITE_LOCK:
            conn = _get_sqlite_conn()
            cur = conn.cursor()
            try:
                yield cur
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                cur.close()


def _query(sql: str, params: tuple = ()) -> tuple[str, tuple]:
    """Translate `?` placeholders to `%s` when running on PostgreSQL."""
    if USE_POSTGRES:
        return sql.replace("?", "%s"), params
    return sql, params


def _fetchone(cur: Any) -> Optional[Dict[str, Any]]:
    row = cur.fetchone()
    if row is None:
        return None
    if USE_POSTGRES:
        cols = [d[0] for d in cur.description]
        return dict(zip(cols, row))
    return dict(row)


def _fetchall(cur: Any) -> List[Dict[str, Any]]:
    rows = cur.fetchall()
    if USE_POSTGRES:
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in rows]
    return [dict(r) for r in rows]


# ---------------------------------------------------------------------------
# Schema
# ---------------------------------------------------------------------------
def init_db() -> None:
    global _INITIALIZED
    if _INITIALIZED:
        return
    if USE_POSTGRES:
        with _db_cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS hexarena_users (
                    id BIGSERIAL PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    salt TEXT NOT NULL,
                    token TEXT,
                    elo INTEGER NOT NULL DEFAULT 1000,
                    matches INTEGER NOT NULL DEFAULT 0,
                    wins INTEGER NOT NULL DEFAULT 0,
                    draws INTEGER NOT NULL DEFAULT 0,
                    losses INTEGER NOT NULL DEFAULT 0,
                    goals INTEGER NOT NULL DEFAULT 0,
                    assists INTEGER NOT NULL DEFAULT 0,
                    mvps INTEGER NOT NULL DEFAULT 0,
                    gk_matches INTEGER NOT NULL DEFAULT 0,
                    saves INTEGER NOT NULL DEFAULT 0,
                    shots_faced INTEGER NOT NULL DEFAULT 0,
                    created_at DOUBLE PRECISION NOT NULL DEFAULT 0,
                    updated_at DOUBLE PRECISION NOT NULL DEFAULT 0
                );
                """
            )
            cur.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_hexarena_users_username "
                "ON hexarena_users (LOWER(username));"
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_hexarena_users_token ON hexarena_users (token);")
            cur.execute(
                "CREATE INDEX IF NOT EXISTS idx_hexarena_users_elo "
                "ON hexarena_users (elo DESC, goals DESC);"
            )
            # Safe Migration for Postgres
            pg_migrations = [
                ("gk_matches", "INTEGER NOT NULL DEFAULT 0"),
                ("saves", "INTEGER NOT NULL DEFAULT 0"),
                ("shots_faced", "INTEGER NOT NULL DEFAULT 0"),
                ("coins", "INTEGER NOT NULL DEFAULT 250"),
                ("gems", "INTEGER NOT NULL DEFAULT 15"),
                ("xp", "INTEGER NOT NULL DEFAULT 0"),
                ("streak", "INTEGER NOT NULL DEFAULT 0"),
                ("last_daily_ts", "DOUBLE PRECISION NOT NULL DEFAULT 0"),
                ("last_sponsor_ts", "DOUBLE PRECISION NOT NULL DEFAULT 0"),
                ("owned_items", "TEXT NOT NULL DEFAULT '[\"ball_classic\",\"trail_cyan\",\"goal_classic\"]'"),
                ("equipped_ball", "TEXT NOT NULL DEFAULT 'ball_classic'"),
                ("equipped_trail", "TEXT NOT NULL DEFAULT 'trail_cyan'"),
                ("equipped_goal", "TEXT NOT NULL DEFAULT 'goal_classic'"),
                ("has_hexpass", "INTEGER NOT NULL DEFAULT 0"),
            ]
            for col, col_def in pg_migrations:
                cur.execute(f"ALTER TABLE hexarena_users ADD COLUMN IF NOT EXISTS {col} {col_def};")
    else:
        with _db_cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    salt TEXT NOT NULL,
                    token TEXT,
                    elo INTEGER NOT NULL DEFAULT 1000,
                    matches INTEGER NOT NULL DEFAULT 0,
                    wins INTEGER NOT NULL DEFAULT 0,
                    draws INTEGER NOT NULL DEFAULT 0,
                    losses INTEGER NOT NULL DEFAULT 0,
                    goals INTEGER NOT NULL DEFAULT 0,
                    assists INTEGER NOT NULL DEFAULT 0,
                    mvps INTEGER NOT NULL DEFAULT 0,
                    gk_matches INTEGER NOT NULL DEFAULT 0,
                    saves INTEGER NOT NULL DEFAULT 0,
                    shots_faced INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL DEFAULT 0,
                    updated_at REAL NOT NULL DEFAULT 0
                );
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_users_token ON users (token);")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_users_elo ON users (elo DESC, goals DESC);")
            # Safe Migration for SQLite
            sq_migrations = [
                ("gk_matches", "INTEGER NOT NULL DEFAULT 0"),
                ("saves", "INTEGER NOT NULL DEFAULT 0"),
                ("shots_faced", "INTEGER NOT NULL DEFAULT 0"),
                ("coins", "INTEGER NOT NULL DEFAULT 250"),
                ("gems", "INTEGER NOT NULL DEFAULT 15"),
                ("xp", "INTEGER NOT NULL DEFAULT 0"),
                ("streak", "INTEGER NOT NULL DEFAULT 0"),
                ("last_daily_ts", "REAL NOT NULL DEFAULT 0"),
                ("last_sponsor_ts", "REAL NOT NULL DEFAULT 0"),
                ("owned_items", "TEXT NOT NULL DEFAULT '[\"ball_classic\",\"trail_cyan\",\"goal_classic\"]'"),
                ("equipped_ball", "TEXT NOT NULL DEFAULT 'ball_classic'"),
                ("equipped_trail", "TEXT NOT NULL DEFAULT 'trail_cyan'"),
                ("equipped_goal", "TEXT NOT NULL DEFAULT 'goal_classic'"),
                ("has_hexpass", "INTEGER NOT NULL DEFAULT 0"),
            ]
            for col, col_def in sq_migrations:
                try:
                    cur.execute(f"ALTER TABLE users ADD COLUMN {col} {col_def};")
                except sqlite3.OperationalError:
                    pass
    _INITIALIZED = True


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def _hash_password(password: str, salt: str) -> str:
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000)
    return dk.hex()


def _format_user(row: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not row:
        return None
    matches = int(row.get("matches") or 0)
    wins = int(row.get("wins") or 0)
    goals = int(row.get("goals") or 0)
    elo = int(row["elo"] if row.get("elo") is not None else ELO_DEFAULT)
    
    saves = int(row.get("saves") or 0)
    shots_faced = int(row.get("shots_faced") or 0)
    save_pct = round((saves / shots_faced) * 100, 1) if shots_faced > 0 else 0.0
    
    try:
        owned = json.loads(row.get("owned_items") or "[]")
        if not isinstance(owned, list):
            owned = list(DEFAULT_OWNED_ITEMS)
    except Exception:
        owned = list(DEFAULT_OWNED_ITEMS)
    for d in DEFAULT_OWNED_ITEMS:
        if d not in owned:
            owned.append(d)
    xp = int(row.get("xp") or 0)
    level = 1 + xp // 250
    now = time.time()
    last_daily = float(row.get("last_daily_ts") or 0)
    daily_ready = (now - last_daily) >= 20 * 3600
    last_sponsor = float(row.get("last_sponsor_ts") or 0)
    sponsor_cd = max(0, int(600 - (now - last_sponsor)))
    return {
        "username": str(row["username"]),
        "elo": elo,
        "rank": compute_rank(elo, goals),
        "matches": matches,
        "wins": wins,
        "draws": int(row.get("draws") or 0),
        "losses": int(row.get("losses") or 0),
        "goals": goals,
        "assists": int(row.get("assists") or 0),
        "mvps": int(row.get("mvps") or 0),
        "win_rate": round((wins / matches) * 100.0, 1) if matches > 0 else 0.0,
        "saves": saves,
        "shots_faced": shots_faced,
        "save_pct": save_pct,
        "coins": int(row.get("coins") if row.get("coins") is not None else 250),
        "gems": int(row.get("gems") if row.get("gems") is not None else 15),
        "xp": xp,
        "level": level,
        "xp_in_level": xp % 250,
        "xp_next": 250,
        "streak": int(row.get("streak") or 0),
        "daily_ready": daily_ready,
        "sponsor_cd": sponsor_cd,
        "owned_items": owned,
        "equipped_ball": str(row.get("equipped_ball") or "ball_classic"),
        "equipped_trail": str(row.get("equipped_trail") or "trail_cyan"),
        "equipped_goal": str(row.get("equipped_goal") or "goal_classic"),
        "has_hexpass": bool(int(row.get("has_hexpass") or 0)),
    }


def _clean_username(username: str) -> str:
    return " ".join(str(username or "").strip().split())[:USERNAME_MAX]


def _validate(username: str, password: str) -> Optional[str]:
    if len(username) < USERNAME_MIN or len(username) > USERNAME_MAX:
        return f"Kullanıcı adı {USERNAME_MIN}–{USERNAME_MAX} karakter olmalıdır."
    if len(password) < PASSWORD_MIN or len(password) > PASSWORD_MAX:
        return f"Şifre {PASSWORD_MIN}–{PASSWORD_MAX} karakter olmalıdır."
    return None


def _get_row_by_username(cur: Any, username: str) -> Optional[Dict[str, Any]]:
    sql, params = _query("SELECT * FROM {tbl} WHERE LOWER(username) = LOWER(?) LIMIT 1;".format(tbl=_TABLE), (username,))
    cur.execute(sql, params)
    return _fetchone(cur)


def _get_row_by_id(cur: Any, uid: int) -> Optional[Dict[str, Any]]:
    sql, params = _query("SELECT * FROM {tbl} WHERE id = ? LIMIT 1;".format(tbl=_TABLE), (uid,))
    cur.execute(sql, params)
    return _fetchone(cur)


def _issue_token(cur: Any, uid: int) -> str:
    token = secrets.token_urlsafe(32)
    sql, params = _query(
        "UPDATE {tbl} SET token = ?, updated_at = ? WHERE id = ?;".format(tbl=_TABLE),
        (token, time.time(), uid),
    )
    cur.execute(sql, params)
    return token


def _insert_user(cur: Any, username: str, password: str, token: str, now: float) -> int:
    salt = secrets.token_hex(16)
    pw_hash = _hash_password(password, salt)
    insert_sql = (
        "INSERT INTO {tbl} (username, password_hash, salt, token, elo, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)".format(tbl=_TABLE)
    )
    if USE_POSTGRES:
        sql, params = _query(insert_sql + " RETURNING id;", (username, pw_hash, salt, token, ELO_DEFAULT, now, now))
        cur.execute(sql, params)
        return int(cur.fetchone()[0])
    sql, params = _query(insert_sql + ";", (username, pw_hash, salt, token, ELO_DEFAULT, now, now))
    cur.execute(sql, params)
    return int(cur.lastrowid)


_TABLE = "hexarena_users" if USE_POSTGRES else "users"


# ---------------------------------------------------------------------------
# Auth API
# ---------------------------------------------------------------------------
def register_user(username: str, password: str) -> Dict[str, Any]:
    """Register a user.

    If the username already exists AND the supplied password matches the stored
    one, this behaves like a login (auto-login) instead of failing.
    """
    init_db()
    clean = _clean_username(username)
    raw_password = str(password or "")
    err = _validate(clean, raw_password)
    if err:
        return {"ok": False, "error": err}

    now = time.time()
    with _db_cursor() as cur:
        existing = _get_row_by_username(cur, clean)
        if existing:
            actual = _hash_password(raw_password, existing["salt"])
            if hmac.compare_digest(str(existing["password_hash"]), actual):
                token = _issue_token(cur, int(existing["id"]))
                user = _format_user(_get_row_by_id(cur, int(existing["id"])))
                return {"ok": True, "token": token, "user": user, "registered": False, "logged_in": True}
            return {"ok": False, "error": "Bu kullanıcı adı zaten alınmış."}

        token = secrets.token_urlsafe(32)
        try:
            uid = _insert_user(cur, clean, raw_password, token, now)
        except Exception:
            # Race or case-insensitive unique violation -> treat as taken.
            return {"ok": False, "error": "Bu kullanıcı adı zaten alınmış."}
        user = _format_user(_get_row_by_id(cur, uid))

    return {"ok": True, "token": token, "user": user, "registered": True, "logged_in": False}


def login_user(username: str, password: str) -> Dict[str, Any]:
    init_db()
    clean = _clean_username(username)
    raw_password = str(password or "")
    if not clean or not raw_password:
        return {"ok": False, "error": "Kullanıcı adı ve şifre gereklidir."}

    with _db_cursor() as cur:
        row = _get_row_by_username(cur, clean)
        if not row:
            return {"ok": False, "error": "Kullanıcı adı veya şifre hatalı."}

        actual = _hash_password(raw_password, row["salt"])
        if not hmac.compare_digest(str(row["password_hash"]), actual):
            return {"ok": False, "error": "Kullanıcı adı veya şifre hatalı."}

        token = _issue_token(cur, int(row["id"]))
        user = _format_user(_get_row_by_id(cur, int(row["id"])))

    return {"ok": True, "token": token, "user": user, "registered": False, "logged_in": True}


def get_user_by_token(token: str) -> Optional[Dict[str, Any]]:
    init_db()
    clean_tok = str(token or "").strip()
    if not clean_tok:
        return None
    with _db_cursor() as cur:
        sql, params = _query("SELECT * FROM {tbl} WHERE token = ? LIMIT 1;".format(tbl=_TABLE), (clean_tok,))
        cur.execute(sql, params)
        return _format_user(_fetchone(cur))


def logout_user(token: str) -> None:
    init_db()
    clean_tok = str(token or "").strip()
    if not clean_tok:
        return
    with _db_cursor() as cur:
        sql, params = _query("UPDATE {tbl} SET token = NULL WHERE token = ?;".format(tbl=_TABLE), (clean_tok,))
        cur.execute(sql, params)


# ---------------------------------------------------------------------------
# Match stats & leaderboard
# ---------------------------------------------------------------------------
def record_match_result(
    username: str,
    won: bool = False,
    draw: bool = False,
    goals: int = 0,
    assists: int = 0,
    is_mvp: bool = False,
    mode: str = "3v3",
    gk_matches: int = 0,
    saves: int = 0,
    shots_faced: int = 0,
) -> Optional[Dict[str, Any]]:
    init_db()
    clean = _clean_username(username)
    if not clean:
        return None

    g = max(0, min(30, int(goals)))
    a = max(0, min(30, int(assists)))
    d_gk = max(0, min(1, int(gk_matches)))
    d_saves = max(0, min(50, int(saves)))
    d_faced = max(d_saves, min(80, int(shots_faced)))
    d_win = 1 if won and not draw else 0
    d_draw = 1 if draw else 0
    d_loss = 1 if (not won and not draw) else 0
    d_mvp = 1 if is_mvp else 0

    delta_elo = (24 if d_win else 4 if d_draw else -14) + g * 3 + a * 2 + d_saves * 2 + (8 if d_mvp else 0)

    with _db_cursor() as cur:
        row = _get_row_by_username(cur, clean)
        if not row:
            return None
        pass_mult = 1.5 if int(row.get("has_hexpass") or 0) else 1.0
        reward_coins = int(((45 if d_win else 22 if d_draw else 12) + g * 12 + a * 7 + d_saves * 8 + (25 if d_mvp else 0)) * pass_mult)
        reward_xp = int(((65 if d_win else 35 if d_draw else 20) + g * 15 + a * 10 + d_saves * 10 + (30 if d_mvp else 0)) * pass_mult)
        sql, params = _query(
            """
            UPDATE {tbl}
            SET matches = matches + 1,
                wins = wins + ?,
                draws = draws + ?,
                losses = losses + ?,
                goals = goals + ?,
                assists = assists + ?,
                mvps = mvps + ?,
                gk_matches = gk_matches + ?,
                saves = saves + ?,
                shots_faced = shots_faced + ?,
                elo = GREATEST(?, elo + ?),
                coins = coins + ?,
                xp = xp + ?,
                updated_at = ?
            WHERE id = ?;
            """.format(tbl=_TABLE),
            (d_win, d_draw, d_loss, g, a, d_mvp, d_gk, d_saves, d_faced, ELO_FLOOR, delta_elo, reward_coins, reward_xp, time.time(), int(row["id"])),
        )
        if not USE_POSTGRES:
            sql = sql.replace("GREATEST(", "MAX(")
        cur.execute(sql, params)
        formatted = _format_user(_get_row_by_id(cur, int(row["id"])))
        if formatted:
            formatted["last_reward"] = {"coins": reward_coins, "xp": reward_xp}
        return formatted


def get_leaderboard(limit: int = 15) -> List[Dict[str, Any]]:
    init_db()
    lim = max(1, min(50, int(limit)))
    with _db_cursor() as cur:
        sql, params = _query(
            """
            SELECT username, elo, matches, wins, draws, losses, goals, assists, mvps, gk_matches, saves, shots_faced
            FROM {tbl}
            ORDER BY elo DESC, goals DESC, wins DESC
            LIMIT ?;
            """.format(tbl=_TABLE),
            (lim,),
        )
        cur.execute(sql, params)
        rows = _fetchall(cur)
    return [_format_user(r) for r in rows if r]


# ---------------------------------------------------------------------------
# Economy, Shop, Daily Streak & Sponsor Chest
# ---------------------------------------------------------------------------
def claim_daily_reward(username: str) -> Dict[str, Any]:
    init_db()
    now = time.time()
    with _db_cursor() as cur:
        row = _get_row_by_username(cur, _clean_username(username))
        if not row:
            return {"ok": False, "error": "Kullanıcı bulunamadı."}
        last_ts = float(row.get("last_daily_ts") or 0)
        if (now - last_ts) < 20 * 3600:
            rem_h = max(1, int((20 * 3600 - (now - last_ts)) // 3600))
            return {"ok": False, "error": f"Günlük ödül için ~{rem_h} saat kaldı."}
        prev_streak = int(row.get("streak") or 0)
        new_streak = (prev_streak + 1) if (now - last_ts) < 48 * 3600 else 1
        bonus_coins = min(350, 100 + (new_streak - 1) * 40)
        bonus_gems = 5 if (new_streak % 3 == 0) else 2
        sql, params = _query(
            "UPDATE {tbl} SET coins = coins + ?, gems = gems + ?, streak = ?, last_daily_ts = ?, updated_at = ? WHERE id = ?;".format(tbl=_TABLE),
            (bonus_coins, bonus_gems, new_streak, now, now, int(row["id"])),
        )
        cur.execute(sql, params)
        user = _format_user(_get_row_by_id(cur, int(row["id"])))
        return {"ok": True, "user": user, "reward": {"coins": bonus_coins, "gems": bonus_gems, "streak": new_streak}}


def claim_sponsor_chest(username: str) -> Dict[str, Any]:
    init_db()
    now = time.time()
    with _db_cursor() as cur:
        row = _get_row_by_username(cur, _clean_username(username))
        if not row:
            return {"ok": False, "error": "Kullanıcı bulunamadı."}
        last_ts = float(row.get("last_sponsor_ts") or 0)
        if (now - last_ts) < 600:
            rem_s = max(1, int(600 - (now - last_ts)))
            return {"ok": False, "error": f"Sponsor sandığı {rem_s} sn sonra hazır."}
        bonus_coins = 80
        bonus_gems = 3
        sql, params = _query(
            "UPDATE {tbl} SET coins = coins + ?, gems = gems + ?, last_sponsor_ts = ?, updated_at = ? WHERE id = ?;".format(tbl=_TABLE),
            (bonus_coins, bonus_gems, now, now, int(row["id"])),
        )
        cur.execute(sql, params)
        user = _format_user(_get_row_by_id(cur, int(row["id"])))
        return {"ok": True, "user": user, "reward": {"coins": bonus_coins, "gems": bonus_gems}}


def buy_shop_item(username: str, item_id: str) -> Dict[str, Any]:
    init_db()
    item = SHOP_BY_ID.get(str(item_id or "").strip())
    if not item:
        return {"ok": False, "error": "Ürün bulunamadı."}
    now = time.time()
    with _db_cursor() as cur:
        row = _get_row_by_username(cur, _clean_username(username))
        if not row:
            return {"ok": False, "error": "Kullanıcı bulunamadı."}
        try:
            owned = json.loads(row.get("owned_items") or "[]")
            if not isinstance(owned, list):
                owned = list(DEFAULT_OWNED_ITEMS)
        except Exception:
            owned = list(DEFAULT_OWNED_ITEMS)
        if item["id"] in owned or (item["slot"] == "pass" and int(row.get("has_hexpass") or 0)):
            return {"ok": False, "error": "Bu ürüne zaten sahipsin."}
        coins = int(row.get("coins") or 0)
        gems = int(row.get("gems") or 0)
        price = int(item["price"])
        if item["currency"] == "gems":
            if gems < price:
                return {"ok": False, "error": f"Yetersiz HexGem ({price} gerekli)."}
            gems -= price
        else:
            if coins < price:
                return {"ok": False, "error": f"Yetersiz HexCoin ({price} gerekli)."}
            coins -= price
        owned.append(item["id"])
        has_pass = int(row.get("has_hexpass") or 0)
        eq_ball = str(row.get("equipped_ball") or "ball_classic")
        eq_trail = str(row.get("equipped_trail") or "trail_cyan")
        eq_goal = str(row.get("equipped_goal") or "goal_classic")
        if item["slot"] == "ball":
            eq_ball = item["id"]
        elif item["slot"] == "trail":
            eq_trail = item["id"]
        elif item["slot"] == "goal":
            eq_goal = item["id"]
        elif item["slot"] == "pass":
            has_pass = 1
            if "ball_gold" not in owned:
                owned.append("ball_gold")
            eq_ball = "ball_gold"
        sql, params = _query(
            """
            UPDATE {tbl}
            SET coins = ?, gems = ?, owned_items = ?, equipped_ball = ?, equipped_trail = ?, equipped_goal = ?, has_hexpass = ?, updated_at = ?
            WHERE id = ?;
            """.format(tbl=_TABLE),
            (coins, gems, json.dumps(owned), eq_ball, eq_trail, eq_goal, has_pass, now, int(row["id"])),
        )
        cur.execute(sql, params)
        user = _format_user(_get_row_by_id(cur, int(row["id"])))
        return {"ok": True, "user": user, "item": item}


def equip_shop_item(username: str, item_id: str) -> Dict[str, Any]:
    init_db()
    item = SHOP_BY_ID.get(str(item_id or "").strip())
    if not item or item["slot"] not in ("ball", "trail", "goal"):
        return {"ok": False, "error": "Kuşanılamayan ürün."}
    now = time.time()
    with _db_cursor() as cur:
        row = _get_row_by_username(cur, _clean_username(username))
        if not row:
            return {"ok": False, "error": "Kullanıcı bulunamadı."}
        try:
            owned = json.loads(row.get("owned_items") or "[]")
        except Exception:
            owned = list(DEFAULT_OWNED_ITEMS)
        if item["id"] not in owned and item["price"] > 0:
            return {"ok": False, "error": "Önce bu ürünü satın almalısın."}
        col = {"ball": "equipped_ball", "trail": "equipped_trail", "goal": "equipped_goal"}[item["slot"]]
        sql, params = _query(
            f"UPDATE {_TABLE} SET {col} = ?, updated_at = ? WHERE id = ?;",
            (item["id"], now, int(row["id"])),
        )
        cur.execute(sql, params)
        user = _format_user(_get_row_by_id(cur, int(row["id"])))
        return {"ok": True, "user": user}
