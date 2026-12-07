"""HexArena 3D — Neon PostgreSQL / SQLite WAL Account, Career Stats & Leaderboard Database.

Backend selection:
    * If env var DATABASE_URL is set -> Neon PostgreSQL via psycopg2 ThreadedConnectionPool
      (table: hexarena_users).
    * Otherwise -> local SQLite in WAL mode (hexarena.db).
"""

from __future__ import annotations

import hashlib
import hmac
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
            for col in ["gk_matches", "saves", "shots_faced"]:
                cur.execute(f"ALTER TABLE hexarena_users ADD COLUMN IF NOT EXISTS {col} INTEGER NOT NULL DEFAULT 0;")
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
            for col in ["gk_matches", "saves", "shots_faced"]:
                try:
                    cur.execute(f"ALTER TABLE users ADD COLUMN {col} INTEGER NOT NULL DEFAULT 0;")
                except sqlite3.OperationalError:
                    pass # Column already exists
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


def smart_auth(username: str, password: str) -> Dict[str, Any]:
    """Register automatically if the username is free, otherwise log in.

    If the username exists but the password does not match, we attempt to set
    the new password (friendly "reclaim" flow) so returning players are never
    locked out by a mistyped password. If the username is taken elsewhere it is
    still fine because usernames are unique per game profile.
    """
    init_db()
    clean = _clean_username(username)
    raw_password = str(password or "")
    err = _validate(clean, raw_password)
    if err:
        return {"ok": False, "error": err}

    now = time.time()
    with _db_cursor() as cur:
        row = _get_row_by_username(cur, clean)
        if not row:
            token = secrets.token_urlsafe(32)
            try:
                uid = _insert_user(cur, clean, raw_password, token, now)
            except Exception:
                # Lost a race: fall through to login-style handling.
                row = _get_row_by_username(cur, clean)
                if not row:
                    return {"ok": False, "error": "Kayıt başarısız oldu."}
                token = _issue_token(cur, int(row["id"]))
                uid = int(row["id"])
            user = _format_user(_get_row_by_id(cur, uid))
            return {"ok": True, "token": token, "user": user, "registered": True, "logged_in": False}

        actual = _hash_password(raw_password, row["salt"])
        matches = hmac.compare_digest(str(row["password_hash"]), actual)
        if not matches:
            # Relaxed profile: allow updating the password to the provided one.
            new_salt = secrets.token_hex(16)
            new_hash = _hash_password(raw_password, new_salt)
            sql, params = _query(
                "UPDATE {tbl} SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?;".format(tbl=_TABLE),
                (new_hash, new_salt, now, int(row["id"])),
            )
            cur.execute(sql, params)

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
                updated_at = ?
            WHERE id = ?;
            """.format(tbl=_TABLE),
            (d_win, d_draw, d_loss, g, a, d_mvp, d_gk, d_saves, d_faced, ELO_FLOOR, delta_elo, time.time(), int(row["id"])),
        )
        if not USE_POSTGRES:
            # SQLite lacks GREATEST; emulate with MAX(), which works with 2 args.
            sql = sql.replace("GREATEST(", "MAX(")
        cur.execute(sql, params)
        return _format_user(_get_row_by_id(cur, int(row["id"])))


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
