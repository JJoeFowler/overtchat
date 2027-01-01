"""OvertChat security and routing hooks around the pinned realtime engine."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import logging
import time
from contextvars import ContextVar
from copy import copy
from dataclasses import dataclass
from datetime import UTC, datetime
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger(__name__)

API_KEY_PROTOCOL_PREFIX = "openai-insecure-api-key."

# How long data for a caller may stay backed up before the call counts as lost.
# Matches the time uvicorn allows for the answer to a keepalive ping.
STALLED_SEND_TIMEOUT_S = 20.0


@dataclass(frozen=True)
class VoiceConnection:
    ticket: str


# The two messages that carry sound. They come many times a second and are large,
# so their type is looked for at both ends of the text instead of parsing it.
# The client writes the type first, and the engine writes it last.
_SPEECH_TO_CLIENT = "response.output_audio.delta"
_SPEECH_FROM_CLIENT = "input_audio_buffer.append"
_TYPE_WITHIN = 200


def _is_of_type(message: dict[str, Any], kind: str) -> bool:
    """Tell whether a WebSocket message is of this type, without parsing it."""
    text = message.get("text") or ""
    return kind in text[:_TYPE_WITHIN] or kind in text[-_TYPE_WITHIN:]


def write_note(what: str, **details: Any) -> None:
    """Write one line about a call to the server's log.

    The lines look like those of the app server, `[voice] what {json}`, and
    name the same call and session, so that both logs and the phone's can be
    read side by side. The time is in UTC, as it is there.

    Args:
        what: What happened, always the same words for the same thing.
        details: Numbers, ids and fixed texts. Never a ticket, which is a key,
            and never what somebody said. Those that are None are left out.
    """
    known = {name: value for name, value in details.items() if value is not None}
    time_utc = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    logger.info("[voice] %s %s", what, json.dumps({"at": time_utc, **known}))


def _call_ids(ticket: str) -> dict[str, Any]:
    """Read which call a ticket belongs to, for the log.

    Call it only with a ticket that `valid_ticket` has accepted. An app server
    from before the call id sends none, and then it is left out.
    """
    payload = json.loads(_decode_urlsafe(ticket.split(".")[0]))
    return {"callId": payload.get("callId"), "sessionId": payload.get("sessionId")}


class _CallWatch:
    """Watches the messages of one call, to say in the end how it ended.

    The engine only logs that a client is gone. This tells who closed the
    connection, with which code, and since when each side had been silent, which
    tells a call that went quiet from one that was cut off.

    It passes every message on unchanged, and never looks at what was said.
    """

    def __init__(self, ids: dict[str, Any], receive: Any, send: Any) -> None:
        """Start the clock for a call.

        Args:
            ids: The call and session ids, which go into every note.
            receive: The ASGI function that waits for the client's next message.
            send: The ASGI function that sends a message to the client.
        """
        self._ids = ids
        self._receive = receive
        self._send = send
        self._opened_at = time.monotonic()
        self._heard_at: float | None = None
        self._spoke_at: float | None = None
        self._ended_by: str | None = None
        self._code: int | None = None

    def started(self) -> None:
        """Note that the ticket was accepted and the engine now gets the call."""
        write_note("connection opened", **self._ids)

    async def receive(self) -> dict[str, Any]:
        """Pass on what comes from the client."""
        message = await self._receive()
        if message["type"] == "websocket.disconnect":
            # After a close of ours, this is only the echo of it.
            if self._ended_by is None:
                self._ended_by = "the client or the network"
                self._code = message.get("code")
        elif _is_of_type(message, _SPEECH_FROM_CLIENT):
            self._heard_at = time.monotonic()
        return message

    async def send(self, message: dict[str, Any]) -> None:
        """Pass on what goes to the client."""
        if message["type"] == "websocket.close" and self._ended_by is None:
            self._ended_by = "the voice engine"
            self._code = message.get("code", 1000)
        elif _is_of_type(message, _SPEECH_TO_CLIENT):
            self._spoke_at = time.monotonic()
        await self._send(message)

    def ended(self, error: BaseException | None) -> None:
        """Note the end, once the engine is done with the call.

        Args:
            error: What the engine failed with, if it did. Only its kind is
                noted, because its words can hold a request.
        """
        now = time.monotonic()

        def seconds_since(moment: float | None) -> int | None:
            """Give the whole seconds since then, or None if it never happened."""
            return None if moment is None else round(now - moment)

        ended_by = self._ended_by
        if isinstance(error, asyncio.CancelledError):
            ended_by = "the voice server is shutting down"
        elif ended_by is None:
            ended_by = "an error in the voice engine" if error else "the voice engine, without a close"
        write_note(
            "connection closed",
            **self._ids,
            endedBy=ended_by,
            code=self._code,
            error=type(error).__name__ if error else None,
            seconds=seconds_since(self._opened_at),
            secondsSinceMicrophone=seconds_since(self._heard_at),
            secondsSinceSpeech=seconds_since(self._spoke_at),
        )


_connection: ContextVar[VoiceConnection | None] = ContextVar("voice_connection", default=None)


def _voice_connection(runtime_config: Any) -> VoiceConnection:
    connection = getattr(runtime_config, "_overtchat_connection", None)
    if not isinstance(connection, VoiceConnection):
        raise RuntimeError("Voice request has no authenticated connection")
    return connection


class _SessionModelFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if record.getMessage().startswith("Session model set to:"):
            record.msg = "Session model set from authenticated voice ticket"
            record.args = ()
        return True


def _decode_urlsafe(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def valid_ticket(token: str, secret: str, now: float | None = None) -> bool:
    try:
        encoded_payload, encoded_signature = token.split(".")
        signature = _decode_urlsafe(encoded_signature)
        expected = hmac.new(
            secret.encode("utf-8"),
            encoded_payload.encode("ascii"),
            hashlib.sha256,
        ).digest()
        if not hmac.compare_digest(signature, expected):
            return False
        payload = json.loads(_decode_urlsafe(encoded_payload))
    except (ValueError, UnicodeError, json.JSONDecodeError):
        return False
    current = int(time.time() if now is None else now)
    return bool(
        isinstance(payload, dict)
        # Matches TICKET_VERSION in apps/web/lib/voice/ticket.ts; the app and
        # this image are released separately, so change both together.
        and payload.get("version") == 2
        and isinstance(payload.get("connectBy"), int)
        and payload["connectBy"] >= current
        and isinstance(payload.get("expiresAt"), int)
        and payload["expiresAt"] >= payload["connectBy"]
        and isinstance(payload.get("userId"), str)
        and payload["userId"]
        and isinstance(payload.get("modelConfigId"), str)
        and payload["modelConfigId"]
    )


def _websocket_ticket(scope: dict[str, Any]) -> str | None:
    headers = dict(scope.get("headers") or [])
    raw = headers.get(b"sec-websocket-protocol", b"").decode("latin-1")
    for protocol in (value.strip() for value in raw.split(",")):
        if protocol.startswith(API_KEY_PROTOCOL_PREFIX):
            return protocol.removeprefix(API_KEY_PROTOCOL_PREFIX)
    return None


class VoiceTicketMiddleware:
    """Lets only connections with a valid ticket reach the voice engine.

    It checks WebSocket connections to `/v1/realtime` and passes everything else
    on untouched. A connection without a valid ticket is noted and closed with
    code 1008. For one with a valid ticket, the engine's code can read the
    ticket through `_connection` until the call ends, and a `_CallWatch` notes
    its beginning and end. An error of the engine is noted and goes on to the
    caller.
    """

    def __init__(self, app: Callable[..., Awaitable[None]], secret: str) -> None:
        self.app = app
        self.secret = secret

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") == "websocket" and scope.get("path") == "/v1/realtime":
            ticket = _websocket_ticket(scope)
            if ticket is None or not valid_ticket(ticket, self.secret):
                write_note(
                    "connection refused",
                    reason="no ticket" if ticket is None else "the ticket is invalid or too old",
                )
                await send(
                    {
                        "type": "websocket.close",
                        "code": 1008,
                        "reason": "Voice ticket expired or invalid",
                    }
                )
                return
            connection = VoiceConnection(ticket)
            context_token = _connection.set(connection)
            ids = _call_ids(ticket)
            # For the web server's part, which knows the scope but not the ticket.
            scope["overtchat_call"] = ids
            watch = _CallWatch(ids, receive, send)
            watch.started()
            error: BaseException | None = None

            try:
                await self.app(scope, watch.receive, watch.send)
            except BaseException as raised:
                error = raised
                raise
            finally:
                watch.ended(error)
                _connection.reset(context_token)
            return
        await self.app(scope, receive, send)


def drop_stalled_connections() -> None:
    """Make uvicorn drop a WebSocket whose caller stopped accepting data.

    uvicorn closes a connection by first sending everything still waiting. A
    caller that vanished in the middle of a reply never accepts it, so the close
    never finishes, the engine is never told, and the call keeps its pipeline
    slot until a restart. Aborting discards the waiting data instead.

    It replaces the class that uvicorn takes for each WebSocket with one that
    has a timer. The timer starts at the three signs that a caller may be gone:
    too much data is waiting, the caller has closed its side, or a ping got no
    answer. It is stopped when the data flows again or the connection is over,
    and otherwise the connection is cut off.

    Call it once, before the server starts. uvicorn is imported here, because
    the rest of this module must also work where it isn't installed, as in most
    tests.
    """
    from uvicorn.protocols.websockets import auto

    class StallAwareWebSocketProtocol(auto.AutoWebSocketsProtocol):
        """One caller's connection, which is cut off when it stands still.

        asyncio and uvicorn call the public methods. Each one lets uvicorn do
        its own work and only adds the timer. There is one timer at a time, held
        in `_stall_timer`, or None while everything flows.
        """

        _stall_timer: asyncio.TimerHandle | None = None

        def _start_stall_timer(self) -> None:
            """Start the time after which the connection is cut off.

            A timer that runs already goes on unchanged. Otherwise a new sign of
            trouble would give a dead connection more time.
            """
            if self._stall_timer is None:
                self._stall_timer = self.loop.call_later(
                    STALLED_SEND_TIMEOUT_S, self._drop_connection
                )

        def _stop_stall_timer(self) -> None:
            """Call off the end of the connection, if one is coming.

            The timer is forgotten as well, so that the next standstill gets the
            whole time again.
            """
            if self._stall_timer is not None:
                self._stall_timer.cancel()
                self._stall_timer = None

        def _drop_connection(self) -> None:
            """Cut the connection off when the time is up.

            `abort` throws away what is still waiting, where `close` would wait
            for it to be sent. asyncio then calls `connection_lost`, which tells
            the engine that the call is over and frees its slot. The cut is noted
            with the call's ids, if the connection got as far as having them.
            """
            self._stall_timer = None
            logger.warning("Dropping a voice connection that stopped accepting data")
            scope = getattr(self, "scope", None) or {}
            write_note("the client stopped accepting data", **scope.get("overtchat_call", {}))
            self.transport.abort()

        def pause_writing(self) -> None:
            """Start the timer when too much data is waiting for the caller.

            asyncio calls this at its limit for waiting data. With a slow
            caller that is normal and soon over; with one that is gone, the data
            never flows again.
            """
            super().pause_writing()
            self._start_stall_timer()

        def resume_writing(self) -> None:
            """Stop the timer when the caller has taken most of the data.

            Not on a connection that is closing: there the timer runs until the
            end, since the last bit of data may still get stuck.
            """
            super().resume_writing()
            # A closing connection still has to finish sending what is left.
            if not self.transport.is_closing():
                self._stop_stall_timer()

        def eof_received(self) -> None:
            """Start the timer when the caller has closed its side.

            uvicorn then closes the connection after sending what is left. That
            can be too little for `pause_writing`, and still never arrive.
            """
            super().eof_received()
            self._start_stall_timer()

        def keepalive_timeout(self) -> None:
            """Start the timer when the caller didn't answer a ping.

            uvicorn closes the connection for this, which waits for the data
            that is left, just as after `eof_received`.
            """
            super().keepalive_timeout()
            self._start_stall_timer()

        def connection_lost(self, exc: Exception | None) -> None:
            """Stop the timer, since there is nothing left to cut off.

            Args:
                exc: Why the connection ended, or None if it was closed as usual.
            """
            self._stop_stall_timer()
            super().connection_lost(exc)

    auto.AutoWebSocketsProtocol = StallAwareWebSocketProtocol


def install_runtime_hooks(secret: str) -> None:
    """Add auth and route each pipeline request to its ticket-selected model.

    The speech engine is used unchanged, so what OvertChat needs is put in place
    of some of its functions when the server starts. A replacement does its own
    part and then calls the original, unless it refuses. Call it once, before
    the engine makes its app, since a second call would wrap the replacements
    again.

    1. The app that the engine makes lets nobody in without a valid ticket.
    2. A new session belongs to the connection that opened it. The connection's
       ticket stands in the place of the model's name, so that the server that
       answers knows which chat and which model are meant. Without a connection
       that was let in, registering a session raises a RuntimeError.
    3. An attempt of the caller to change that name is answered with an error,
       and the engine never sees it. It would be a way to reach another chat or
       model.
    4. A request to the model takes the name from its session. The handler is
       shared by many requests, so each one works with its own copy. Before it
       starts, it waits until the engine is sure that the person has finished
       speaking. A request that is outdated or cancelled by then only reports
       its end, and the model isn't asked.
    5. Each request to the model also carries `overtchat_turn_id`, the engine's
       key for this answer. OvertChat's server names the turn after it and
       refuses a request without one.
    6. The engine writes the name of a session's model into its log. That would
       now be the ticket, which lets its owner in, so a log filter puts a fixed
       sentence in the place of that line.
    7. Callers that have vanished are cut off, see `drop_stalled_connections`.

    The engine is imported here, because it is only installed in the voice
    image.

    Args:
        secret: The key that tickets are checked with.
    """
    from speech_to_speech.LLM.base_openai_compatible_language_model import (
        BaseOpenAICompatibleHandler,
    )
    from speech_to_speech.pipeline.messages import EndOfResponse
    from speech_to_speech.api.openai_realtime import server as server_module
    from speech_to_speech.api.openai_realtime.service import RealtimeService

    original_create_app = server_module.create_app
    original_process = BaseOpenAICompatibleHandler.process
    original_register = RealtimeService.register
    original_update = RealtimeService.handle_session_update
    logging.getLogger(
        "speech_to_speech.api.openai_realtime.handlers.session"
    ).addFilter(_SessionModelFilter())

    def create_authenticated_app(*args: Any, **kwargs: Any) -> VoiceTicketMiddleware:
        return VoiceTicketMiddleware(original_create_app(*args, **kwargs), secret)

    def process_with_session_model(self: Any, request: Any):
        # The handler is pooled, and speculative provider workers can outlive a
        # request. Give each invocation its own model field; never mutate the
        # pooled handler or derive authorization from browser session config.
        handler = copy(self)
        handler.model_name = _voice_connection(request.runtime_config).ticket
        # Let the upstream reopen gate settle before a provider call can run
        # tools. Speculative work must never mutate durable chat state.
        generation = handler.cancel_scope.generation if handler.cancel_scope else None
        tracker = handler.speculative_turns
        if tracker is not None and not tracker.commit_if_latest_after_reopen_grace(
            request.turn_id, request.turn_revision
        ):
            yield EndOfResponse(turn_id=request.turn_id, turn_revision=request.turn_revision,
                                response_key=request.response_key, cancel_generation=generation)
            return
        if handler.cancel_scope and handler.cancel_scope.is_stale(generation):
            yield EndOfResponse(turn_id=request.turn_id, turn_revision=request.turn_revision,
                                response_key=request.response_key, cancel_generation=generation)
            return
        handler._extra_body = {**(handler._extra_body or {}),
                               "overtchat_turn_id": request.response_key}
        yield from original_process(handler, request)

    def register_authenticated_session(self: Any) -> str:
        connection = _connection.get()
        if connection is None:
            raise RuntimeError("Voice session has no authenticated connection")
        conn_id = original_register(self)
        config = self._state(conn_id).runtime_config
        object.__setattr__(config, "_overtchat_connection", connection)
        config.session.model = connection.ticket
        return conn_id

    def update_authenticated_session(self: Any, conn_id: str, event: Any):
        connection = _voice_connection(self._state(conn_id).runtime_config)
        model = getattr(event.session, "model", None)
        if model is not None and model != connection.ticket:
            return self.make_error("The voice session model cannot be changed.", "invalid_session_model")
        return original_update(self, conn_id, event)

    drop_stalled_connections()
    server_module.create_app = create_authenticated_app
    BaseOpenAICompatibleHandler.process = process_with_session_model
    RealtimeService.register = register_authenticated_session
    RealtimeService.handle_session_update = update_authenticated_session
