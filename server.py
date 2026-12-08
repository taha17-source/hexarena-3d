"""HexArena 3D — FastAPI Auth, Career Stats & Live Open-Rooms WebSocket Server."""

from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import random
import string
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from fastapi import FastAPI, Header, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import db_stats

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")

ROOT_DIR = Path(__file__).resolve().parent
SRC_DIR = ROOT_DIR / "src"
PORT = int(os.environ.get("PORT", "8080"))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db_stats.init_db()
    yield


app = FastAPI(title="HexArena 3D", version="2.0.0", lifespan=lifespan)

NO_STORE = "no-store, no-cache, must-revalidate, max-age=0"


def _needs_no_store(path: str) -> bool:
    return (
        path in ("/", "/index.html")
        or path == "/src"
        or path.startswith("/src/")
        or path == "/api"
        or path.startswith("/api/")
    )


@app.middleware("http")
async def no_store_cache_headers(request: Request, call_next):
    response = await call_next(request)
    if _needs_no_store(request.url.path):
        response.headers["Cache-Control"] = NO_STORE
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


class AuthPayload(BaseModel):
    username: str
    password: str


class MatchStatPayload(BaseModel):
    won: bool = False
    draw: bool = False
    goals: int = 0
    assists: int = 0
    is_mvp: bool = False
    mode: str = "3v3"
    gk_matches: int = 0
    saves: int = 0
    shots_faced: int = 0


class ShopItemPayload(BaseModel):
    item_id: str


def gen_room_code() -> str:
    return "".join(random.choices(string.ascii_uppercase + string.digits, k=5))


@dataclass
class RoomPlayer:
    id: str
    name: str
    team: str  # "blue" | "red"
    slot: int
    ws: WebSocket
    is_host: bool = False
    last_seen: float = field(default_factory=time.time)
    latest_snap: Optional[str] = None
    snap_event: asyncio.Event = field(default_factory=asyncio.Event)
    snap_task: Optional[asyncio.Task] = None

    def start_pump(self) -> None:
        if self.snap_task and not self.snap_task.done():
            return
        self.snap_task = asyncio.create_task(self._pump_loop())

    def stop_pump(self) -> None:
        if self.snap_task and not self.snap_task.done():
            self.snap_task.cancel()
        self.snap_task = None
        self.latest_snap = None

    async def _pump_loop(self) -> None:
        try:
            while True:
                await self.snap_event.wait()
                self.snap_event.clear()
                msg = self.latest_snap
                self.latest_snap = None
                if msg is None:
                    continue
                try:
                    await asyncio.wait_for(self.ws.send_text(msg), timeout=2.5)
                except asyncio.TimeoutError:
                    # Yavaş mobil bağlantıda sadece eski kareyi düşür, oyuncuyu odadan ATMA!
                    continue
                except Exception:
                    break
        except asyncio.CancelledError:
            pass

    def to_public(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "team": self.team,
            "slot": self.slot,
            "is_host": self.is_host,
        }


@dataclass
class Room:
    code: str
    name: str
    host_id: str
    host_name: str
    is_public: bool = True
    fill_bots: bool = True
    in_match: bool = False
    difficulty: str = "normal"
    theme: str = "champions"
    score_blue: int = 0
    score_red: int = 0
    players: Dict[str, RoomPlayer] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)

    def pick_team_and_slot(self) -> tuple[str, int]:
        blue = [p for p in self.players.values() if p.team == "blue"]
        red = [p for p in self.players.values() if p.team == "red"]
        team = "blue" if len(blue) <= len(red) else "red"
        used = {p.slot for p in (blue if team == "blue" else red)}
        for s in range(3):
            if s not in used:
                return team, s
        other = "red" if team == "blue" else "blue"
        used_other = {p.slot for p in self.players.values() if p.team == other}
        for s in range(3):
            if s not in used_other:
                return other, s
        return "spectator", -1

    def to_public(self) -> Dict[str, Any]:
        return {
            "code": self.code,
            "name": self.name,
            "host_id": self.host_id,
            "host_name": self.host_name,
            "is_public": self.is_public,
            "fill_bots": self.fill_bots,
            "in_match": self.in_match,
            "difficulty": self.difficulty,
            "theme": self.theme,
            "score_blue": self.score_blue,
            "score_red": self.score_red,
            "player_count": len(self.players),
            "max_players": 6,
            "players": [p.to_public() for p in self.players.values()],
        }


ROOMS: Dict[str, Room] = {}
LOBBY_SOCKETS: Dict[str, WebSocket] = {}
MAX_ROOMS = 100
_AUTH_RATE: Dict[str, List[float]] = {}
_MATCH_RATE: Dict[str, float] = {}


def _check_auth_rate(ip: str, limit: int = 20, window: float = 60.0) -> bool:
    now = time.time()
    hits = [t for t in _AUTH_RATE.get(ip, []) if now - t < window]
    if len(hits) >= limit:
        _AUTH_RATE[ip] = hits
        return False
    hits.append(now)
    _AUTH_RATE[ip] = hits
    return True


def list_public_rooms() -> List[Dict[str, Any]]:
    public = [r.to_public() for r in ROOMS.values() if r.is_public]
    public.sort(key=lambda r: (r["in_match"], -r["player_count"], -len(r["code"])))
    return public


async def broadcast_room_list() -> None:
    targets = list(LOBBY_SOCKETS.items())
    if not targets:
        return
    payload = json.dumps({"type": "room_list", "rooms": list_public_rooms()}, separators=(",", ":"))
    results = await asyncio.gather(
        *(_safe_send(ws, payload, 0.15) for _, ws in targets),
        return_exceptions=True,
    )
    for (pid, _), ok in zip(targets, results):
        if ok is not True:
            LOBBY_SOCKETS.pop(pid, None)


async def _safe_send(ws: WebSocket, msg: str, timeout: float = 2.0) -> bool:
    try:
        await asyncio.wait_for(ws.send_text(msg), timeout=timeout)
        return True
    except Exception:
        return False


async def broadcast_room_raw(room: Room, raw_msg: str, exclude: Optional[str] = None) -> None:
    targets = [(pid, p) for pid, p in list(room.players.items()) if pid != exclude]
    if not targets:
        return
    results = await asyncio.gather(
        *(_safe_send(p.ws, raw_msg, 2.0) for _, p in targets),
        return_exceptions=True,
    )
    dead = [pid for (pid, _), ok in zip(targets, results) if ok is not True]
    for pid in dead:
        pl = room.players.pop(pid, None)
        if pl:
            pl.stop_pump()
    if not room.players:
        ROOMS.pop(room.code, None)


async def broadcast_room(room: Room, payload: Dict[str, Any], exclude: Optional[str] = None) -> None:
    msg = json.dumps(payload, separators=(",", ":"))
    await broadcast_room_raw(room, msg, exclude=exclude)


def _extract_token(authorization: Optional[str]) -> str:
    if not authorization:
        return ""
    auth = authorization.strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return auth


@app.get("/health")
async def health() -> JSONResponse:
    return JSONResponse({"ok": True, "rooms": len(ROOMS)})


@app.get("/api/ping")
async def api_ping() -> JSONResponse:
    return JSONResponse({"ok": True, "pong": True, "t": time.time()})


@app.get("/")
async def serve_index() -> FileResponse:
    return FileResponse(ROOT_DIR / "index.html")


@app.get("/favicon.svg")
async def serve_favicon() -> FileResponse:
    return FileResponse(ROOT_DIR / "favicon.svg", media_type="image/svg+xml")


@app.post("/api/auth/register")
def api_register(payload: AuthPayload, request: Request) -> JSONResponse:
    ip = request.client.host if request.client else "unknown"
    if not _check_auth_rate(ip):
        return JSONResponse({"ok": False, "error": "Çok fazla deneme. Bir dakika sonra tekrar dene."}, status_code=429)
    res = db_stats.register_user(payload.username, payload.password)
    if not res.get("ok"):
        return JSONResponse(res, status_code=400)
    return JSONResponse(res)


@app.post("/api/auth/login")
def api_login(payload: AuthPayload, request: Request) -> JSONResponse:
    ip = request.client.host if request.client else "unknown"
    if not _check_auth_rate(ip):
        return JSONResponse({"ok": False, "error": "Çok fazla deneme. Bir dakika sonra tekrar dene."}, status_code=429)
    res = db_stats.login_user(payload.username, payload.password)
    if not res.get("ok"):
        return JSONResponse(res, status_code=401)
    return JSONResponse(res)


@app.get("/api/auth/me")
def api_me(authorization: Optional[str] = Header(default=None)) -> JSONResponse:
    token = _extract_token(authorization)
    user = db_stats.get_user_by_token(token)
    if not user:
        return JSONResponse({"ok": False, "error": "Oturum geçersiz."}, status_code=401)
    return JSONResponse({"ok": True, "user": user})


@app.post("/api/auth/logout")
def api_logout(authorization: Optional[str] = Header(default=None)) -> JSONResponse:
    token = _extract_token(authorization)
    db_stats.logout_user(token)
    return JSONResponse({"ok": True})


@app.post("/api/stats/match")
def api_record_match(
    payload: MatchStatPayload,
    authorization: Optional[str] = Header(default=None),
) -> JSONResponse:
    token = _extract_token(authorization)
    user = db_stats.get_user_by_token(token)
    if not user:
        return JSONResponse({"ok": False, "error": "Misafir oturum."}, status_code=401)
    now = time.time()
    uname = user["username"].lower()
    if now - _MATCH_RATE.get(uname, 0) < 45.0:
        return JSONResponse({"ok": False, "error": "Çok sık maç kaydı gönderildi."}, status_code=429)
    if payload.goals < 0 or payload.goals > 20 or payload.assists < 0 or payload.assists > 20 or payload.saves < 0 or payload.saves > 40:
        return JSONResponse({"ok": False, "error": "Geçersiz maç istatistiği."}, status_code=400)
    _MATCH_RATE[uname] = now
    updated = db_stats.record_match_result(
        user["username"],
        won=payload.won,
        draw=payload.draw,
        goals=payload.goals,
        assists=payload.assists,
        is_mvp=payload.is_mvp,
        mode=payload.mode,
        gk_matches=payload.gk_matches,
        saves=payload.saves,
        shots_faced=payload.shots_faced,
    )
    return JSONResponse({"ok": True, "user": updated})


@app.get("/api/leaderboard")
def api_leaderboard(limit: int = Query(default=15, ge=1, le=50)) -> JSONResponse:
    return JSONResponse({"ok": True, "players": db_stats.get_leaderboard(limit)})


@app.get("/api/shop")
def api_shop() -> JSONResponse:
    gem_packs = [
        {
            "id": "pack_starter",
            "name": "Başlangıç 60 HexGem",
            "gems": 60,
            "price_label": "₺39,90",
            "checkout_url": os.environ.get("CHECKOUT_PACK_STARTER_URL", "").strip(),
        },
        {
            "id": "pack_pro",
            "name": "Şampiyon 200 HexGem",
            "gems": 200,
            "price_label": "₺99,90",
            "checkout_url": os.environ.get("CHECKOUT_PACK_PRO_URL", "").strip(),
        },
        {
            "id": "pack_legend",
            "name": "Efsane 550 HexGem",
            "gems": 550,
            "price_label": "₺229,90",
            "checkout_url": os.environ.get("CHECKOUT_PACK_LEGEND_URL", "").strip(),
        },
    ]
    return JSONResponse({"ok": True, "items": db_stats.SHOP_CATALOG, "gem_packs": gem_packs})


@app.post("/api/shop/buy")
def api_shop_buy(payload: ShopItemPayload, authorization: Optional[str] = Header(default=None)) -> JSONResponse:
    user = db_stats.get_user_by_token(_extract_token(authorization))
    if not user:
        return JSONResponse({"ok": False, "error": "Mağaza için giriş yapmalısın."}, status_code=401)
    res = db_stats.buy_shop_item(user["username"], payload.item_id)
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


@app.post("/api/shop/equip")
def api_shop_equip(payload: ShopItemPayload, authorization: Optional[str] = Header(default=None)) -> JSONResponse:
    user = db_stats.get_user_by_token(_extract_token(authorization))
    if not user:
        return JSONResponse({"ok": False, "error": "Giriş gerekli."}, status_code=401)
    res = db_stats.equip_shop_item(user["username"], payload.item_id)
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


@app.post("/api/rewards/daily")
def api_claim_daily(authorization: Optional[str] = Header(default=None)) -> JSONResponse:
    user = db_stats.get_user_by_token(_extract_token(authorization))
    if not user:
        return JSONResponse({"ok": False, "error": "Günlük ödül için giriş yapmalısın."}, status_code=401)
    res = db_stats.claim_daily_reward(user["username"])
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


@app.post("/api/rewards/sponsor")
def api_claim_sponsor(authorization: Optional[str] = Header(default=None)) -> JSONResponse:
    user = db_stats.get_user_by_token(_extract_token(authorization))
    if not user:
        return JSONResponse({"ok": False, "error": "Sponsor sandığı için giriş yapmalısın."}, status_code=401)
    res = db_stats.claim_sponsor_chest(user["username"])
    return JSONResponse(res, status_code=200 if res.get("ok") else 400)


@app.get("/api/rooms")
async def api_rooms() -> JSONResponse:
    return JSONResponse({"ok": True, "rooms": list_public_rooms()})


@app.get("/api/rooms/{code}")
async def get_room(code: str) -> JSONResponse:
    room = ROOMS.get(code.upper())
    if not room:
        return JSONResponse({"exists": False}, status_code=404)
    return JSONResponse({"exists": True, "room": room.to_public()})


async def _leave_current_room(pid: str, current_room: Optional[Room]) -> None:
    if not current_room or pid not in current_room.players:
        return
    leaving = current_room.players.pop(pid, None)
    if leaving:
        leaving.stop_pump()
    if len(current_room.players) < 2:
        current_room.in_match = False
    if not current_room.players:
        ROOMS.pop(current_room.code, None)
    else:
        if current_room.host_id == pid:
            new_host = next(iter(current_room.players.values()))
            new_host.is_host = True
            current_room.host_id = new_host.id
            current_room.host_name = new_host.name
        await broadcast_room(current_room, {"type": "room_state", "room": current_room.to_public()})
    await broadcast_room_list()


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    pid = "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
    LOBBY_SOCKETS[pid] = ws
    current_room: Optional[Room] = None

    try:
        # Send live open rooms immediately on connect
        await ws.send_text(json.dumps({"type": "room_list", "rooms": list_public_rooms()}, separators=(",", ":")))

        while True:
            raw = await ws.receive_text()
            try:
                data = json.loads(raw)
            except Exception:
                continue
            if not isinstance(data, dict):
                continue
            mtype = data.get("type")

            if mtype == "ping":
                await ws.send_text(json.dumps({"type": "pong", "t": data.get("t", 0)}))
                continue

            if mtype == "list_rooms":
                await ws.send_text(json.dumps({"type": "room_list", "rooms": list_public_rooms()}, separators=(",", ":")))
                continue

            if mtype == "create_room":
                if len(ROOMS) >= MAX_ROOMS:
                    await ws.send_text(json.dumps({"type": "error", "message": "Sunucuda maksimum oda sayısına ulaşıldı."}))
                    continue
                if current_room:
                    await _leave_current_room(pid, current_room)
                    current_room = None
                code = gen_room_code()
                while code in ROOMS:
                    code = gen_room_code()
                player_name = str(data.get("name") or "Kaptan")[:18]
                room_name = str(data.get("roomName") or f"{player_name} Arenası").strip()[:26]
                is_public = bool(data.get("isPublic", True))
                fill_bots = bool(data.get("fillBots", True))
                room = Room(
                    code=code,
                    name=room_name or f"Oda {code}",
                    host_id=pid,
                    host_name=player_name,
                    is_public=is_public,
                    fill_bots=fill_bots,
                    difficulty=str(data.get("difficulty") or "normal"),
                    theme=str(data.get("theme") or "champions"),
                )
                player = RoomPlayer(id=pid, name=player_name, team="blue", slot=0, ws=ws, is_host=True)
                room.players[pid] = player
                ROOMS[code] = room
                current_room = room
                await ws.send_text(json.dumps({
                    "type": "room_joined",
                    "selfId": pid,
                    "room": room.to_public(),
                }))
                await broadcast_room_list()
                continue

            if mtype == "join_room":
                code = str(data.get("code") or "").strip().upper()
                room = ROOMS.get(code)
                if not room:
                    await ws.send_text(json.dumps({"type": "error", "message": "Oda bulunamadı."}))
                    continue
                if len(room.players) >= 6:
                    await ws.send_text(json.dumps({"type": "error", "message": "Oda dolu (3v3)."}))
                    continue
                if current_room and current_room.code != code:
                    await _leave_current_room(pid, current_room)
                    current_room = None
                player_name = str(data.get("name") or f"Oyuncu {len(room.players) + 1}")[:18]
                team, slot = room.pick_team_and_slot()
                player = RoomPlayer(id=pid, name=player_name, team=team, slot=slot, ws=ws, is_host=False)
                room.players[pid] = player
                current_room = room
                await ws.send_text(json.dumps({
                    "type": "room_joined",
                    "selfId": pid,
                    "room": room.to_public(),
                }))
                await broadcast_room(room, {"type": "room_state", "room": room.to_public()}, exclude=pid)
                if room.in_match:
                    await ws.send_text(json.dumps({"type": "match_start", "room": room.to_public()}))
                await broadcast_room_list()
                continue

            if mtype == "leave_room":
                await _leave_current_room(pid, current_room)
                current_room = None
                continue

            if not current_room:
                continue

            if mtype == "switch_team":
                player = current_room.players.get(pid)
                if not player:
                    continue
                target = "red" if player.team == "blue" else "blue"
                used = {p.slot for p in current_room.players.values() if p.team == target}
                for s in range(3):
                    if s not in used:
                        player.team = target
                        player.slot = s
                        break
                await broadcast_room(current_room, {"type": "room_state", "room": current_room.to_public()})
                continue

            if mtype == "set_slot" and not current_room.in_match:
                player = current_room.players.get(pid)
                if not player:
                    continue
                team = data.get("team")
                slot = data.get("slot")
                if team not in ("blue", "red") or not isinstance(slot, int) or slot < 0 or slot > 2:
                    continue
                if any(p.team == team and p.slot == slot and p.id != pid for p in current_room.players.values()):
                    await ws.send_text(json.dumps({"type": "error", "message": "O slot dolu."}))
                    continue
                player.team = team
                player.slot = slot
                await broadcast_room(current_room, {"type": "room_state", "room": current_room.to_public()})
                continue

            if mtype == "swap_request" and not current_room.in_match:
                target = current_room.players.get(str(data.get("target_id") or ""))
                sender = current_room.players.get(pid)
                if target and sender and target.id != pid:
                    try:
                        await target.ws.send_text(json.dumps({
                            "type": "swap_request",
                            "from": pid,
                            "fromName": sender.name,
                        }))
                    except Exception:
                        pass
                continue

            if mtype == "swap_response" and not current_room.in_match:
                requester = current_room.players.get(str(data.get("from_id") or ""))
                me = current_room.players.get(pid)
                if requester and me and requester.id != pid:
                    if data.get("accept"):
                        me.team, requester.team = requester.team, me.team
                        me.slot, requester.slot = requester.slot, me.slot
                        await broadcast_room(current_room, {"type": "room_state", "room": current_room.to_public()})
                    else:
                        try:
                            await requester.ws.send_text(json.dumps({
                                "type": "swap_declined",
                                "from": pid,
                                "fromName": me.name,
                            }))
                        except Exception:
                            pass
                continue

            if mtype == "move_player" and pid == current_room.host_id and not current_room.in_match:
                target = current_room.players.get(str(data.get("target_id") or ""))
                team = data.get("team")
                slot = data.get("slot")
                if target and team in ("blue", "red") and isinstance(slot, int) and 0 <= slot <= 2:
                    occupant = next(
                        (p for p in current_room.players.values() if p.id != target.id and p.team == team and p.slot == slot),
                        None,
                    )
                    if occupant is not None:
                        target.team, occupant.team = occupant.team, target.team
                        target.slot, occupant.slot = occupant.slot, target.slot
                    else:
                        target.team = team
                        target.slot = slot
                    await broadcast_room(current_room, {"type": "room_state", "room": current_room.to_public()})
                continue

            if mtype == "toggle_bots" and pid == current_room.host_id:
                current_room.fill_bots = not current_room.fill_bots
                await broadcast_room(current_room, {"type": "room_state", "room": current_room.to_public()})
                continue

            if mtype == "start_match" and pid == current_room.host_id:
                current_room.in_match = True
                current_room.score_blue = 0
                current_room.score_red = 0
                await broadcast_room(current_room, {
                    "type": "match_start",
                    "room": current_room.to_public(),
                })
                await broadcast_room_list()
                continue

            if mtype == "score_update" and pid == current_room.host_id:
                try:
                    blue = int(data.get("blue") or 0)
                    red = int(data.get("red") or 0)
                except (ValueError, TypeError):
                    continue
                current_room.score_blue = max(0, min(99, blue))
                current_room.score_red = max(0, min(99, red))
                await broadcast_room_list()
                continue

            if mtype == "emote":
                sender = current_room.players.get(pid)
                allowed_emotes = {"🔥", "🧤", "⚡", "👏", "😂", "GG"}
                emo = str(data.get("emote") or "")
                if sender and emo in allowed_emotes:
                    await broadcast_room(current_room, {"type": "emote", "from": pid, "name": sender.name, "emote": emo})
                continue

            if mtype == "input":
                host = current_room.players.get(current_room.host_id)
                if host and host.id != pid:
                    data["from"] = pid
                    asyncio.create_task(_safe_send(host.ws, json.dumps(data, separators=(",", ":")), 1.5))
                continue

            if mtype == "snapshot" and pid == current_room.host_id:
                # 0ms non-blocking latest-only snapshot coalescing: yavaş 4G'de kuyruk/donma ve yanlış atılma SIFIR!
                for pid2, p2 in list(current_room.players.items()):
                    if pid2 != pid:
                        p2.start_pump()
                        p2.latest_snap = raw
                        p2.snap_event.set()
                continue

    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        LOBBY_SOCKETS.pop(pid, None)
        await _leave_current_room(pid, current_room)


if SRC_DIR.exists():
    app.mount("/src", StaticFiles(directory=str(SRC_DIR)), name="src")

ASSETS_DIR = SRC_DIR.parent / "assets"
if ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="warning")
