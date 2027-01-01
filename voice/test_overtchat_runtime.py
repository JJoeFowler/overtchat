import base64
import asyncio
import hashlib
import hmac
import json
import logging
import unittest
import time

from overtchat_runtime import VoiceTicketMiddleware, _connection, _SessionModelFilter, valid_ticket


def ticket(payload: dict[str, object], secret: str) -> str:
    encoded = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode()
    ).rstrip(b"=")
    signature = base64.urlsafe_b64encode(
        hmac.new(secret.encode(), encoded, hashlib.sha256).digest()
    ).rstrip(b"=")
    return f"{encoded.decode()}.{signature.decode()}"


class VoiceTicketTests(unittest.TestCase):
    def test_connect_window_is_enforced(self) -> None:
        secret = "voice-secret"
        payload = {
            "version": 2,
            "connectBy": 120,
            "expiresAt": 28_800,
            "userId": "user-1",
            "modelConfigId": "model-1",
            "webSearchEnabled": False,
            "timeZone": "UTC",
        }
        token = ticket(payload, secret)

        self.assertTrue(valid_ticket(token, secret, now=119))
        self.assertFalse(valid_ticket(token, secret, now=121))

    def test_signature_is_enforced(self) -> None:
        payload = {
            "version": 2,
            "connectBy": 120,
            "expiresAt": 28_800,
            "userId": "user-1",
            "modelConfigId": "model-1",
        }

        self.assertFalse(valid_ticket(ticket(payload, "one"), "two", now=10))

    def test_session_model_log_is_redacted(self) -> None:
        record = logging.LogRecord(
            "voice",
            logging.INFO,
            __file__,
            1,
            "Session model set to: %s",
            ("secret-ticket",),
            None,
        )

        self.assertTrue(_SessionModelFilter().filter(record))
        self.assertNotIn("secret-ticket", record.getMessage())


class VoiceMiddlewareTests(unittest.IsolatedAsyncioTestCase):
    async def test_invalid_socket_never_reaches_the_engine(self):
        sent = []
        async def app(*args):
            self.fail("invalid socket reached the engine")
        async def send(message):
            sent.append(message)
        await VoiceTicketMiddleware(app, "secret")({
            "type": "websocket", "path": "/v1/realtime", "headers": [],
        }, None, send)
        self.assertEqual(sent[0]["code"], 1008)

    async def test_overlapping_sockets_keep_separate_authenticated_context(self):
        entered = 0
        both_entered = asyncio.Event()
        async def app(scope, receive, send):
            nonlocal entered
            connection = _connection.get()
            entered += 1
            if entered == 2:
                both_entered.set()
            await both_entered.wait()
            self.assertIs(_connection.get(), connection)
            self.assertEqual(connection.ticket, scope["expected"])

        async def send(message):
            pass
        middleware = VoiceTicketMiddleware(app, "secret")
        calls = []
        for user in ("first", "second"):
            now = int(time.time())
            token = ticket({"version": 2, "connectBy": now + 120, "expiresAt": now + 600,
                            "userId": user, "modelConfigId": "model"}, "secret")
            scope = {"type": "websocket", "path": "/v1/realtime", "expected": token,
                     "headers": [(b"sec-websocket-protocol", f"realtime, openai-insecure-api-key.{token}".encode())]}
            calls.append(middleware(scope, None, send))
        await asyncio.gather(*calls)
        self.assertIsNone(_connection.get())


class VoiceNoteTests(unittest.IsolatedAsyncioTestCase):
    """Every end of a call has to leave a line that names the call and the reason.

    A caller only sees that the connection is gone, whatever the cause, so the
    line is the only place that tells them apart. Each test ends a call in another way and compares the note.
    """

    async def call(self, engine, incoming=()):
        """Run one call through the middleware and return its notes.

        Args:
            engine: Stands in for the engine behind the middleware.
            incoming: What the client sends, in order.
        """
        now = int(time.time())
        self.token = ticket({"version": 2, "connectBy": now + 120, "expiresAt": now + 600,
                             "userId": "somebody", "modelConfigId": "model",
                             "sessionId": "session", "callId": "call"}, "secret")
        messages = iter(incoming)

        async def receive():
            return next(messages)

        async def send(message):
            pass

        scope = {"type": "websocket", "path": "/v1/realtime", "headers": [
            (b"sec-websocket-protocol", f"openai-insecure-api-key.{self.token}".encode())]}
        with self.assertLogs("overtchat_runtime", "INFO") as logs:
            try:
                await VoiceTicketMiddleware(engine, "secret")(scope, receive, send)
            except (RuntimeError, asyncio.CancelledError):
                pass  # The engine failed on purpose. Its caller still gets the error.
        written = "\n".join(logs.output)
        # Neither the key to the call nor anything that was said may be in the log.
        self.assertNotIn(self.token, written)
        self.assertNotIn("secret words", written)
        return [(line.split("[voice] ")[1].split(" {")[0], json.loads(line[line.index("{"):]))
                for line in logs.output]

    async def test_a_lost_client_is_told_from_an_end_by_the_engine(self):
        """The two ends look alike to a caller, so the note has to say which it was."""
        async def listens(scope, receive, send):
            while (await receive())["type"] != "websocket.disconnect":
                pass

        async def hangs_up(scope, receive, send):
            await send({"type": "websocket.close", "code": 1011})

        # Act: one client vanishes, which is code 1006, and one engine hangs up.
        lost = await self.call(listens, [{"type": "websocket.disconnect", "code": 1006}])
        ended = await self.call(hangs_up)

        # Assert: both name the call, and only the end differs.
        self.assertEqual([what for what, _ in lost], ["connection opened", "connection closed"])
        self.assertLessEqual({"callId": "call", "sessionId": "session", "code": 1006,
                              "endedBy": "the client or the network"}.items(), lost[1][1].items())
        self.assertLessEqual({"code": 1011, "endedBy": "the voice engine"}.items(), ended[1][1].items())
        self.assertRegex(lost[0][1]["at"], r"^\d{4}-\d\d-\d\dT[\d:.]+Z$")

    async def test_an_error_and_a_shutdown_are_noted_and_passed_on(self):
        """An engine that fails must not look like a caller who hung up."""
        async def fails(scope, receive, send):
            raise RuntimeError("secret words")

        async def is_stopped(scope, receive, send):
            raise asyncio.CancelledError

        failed = (await self.call(fails))[1][1]
        stopped = (await self.call(is_stopped))[1][1]

        self.assertEqual((failed["endedBy"], failed["error"]), ("an error in the voice engine", "RuntimeError"))
        self.assertEqual(stopped["endedBy"], "the voice server is shutting down")

    async def test_says_how_long_each_side_was_silent(self):
        """A call that went quiet long before its end has another cause than one cut off."""
        async def talks(scope, receive, send):
            await receive()
            # The engine writes the type at the end, after the sound.
            await send({"type": "websocket.send", "text": json.dumps(
                {"delta": "x" * 500 + "secret words", "type": "response.output_audio.delta"})})

        async def is_quiet(scope, receive, send):
            await receive()

        spoken = (await self.call(talks, [{"type": "websocket.receive", "text": json.dumps(
            {"type": "input_audio_buffer.append", "audio": "x" * 500})}]))[1][1]
        silent = (await self.call(is_quiet, [{"type": "websocket.receive", "text": "{}"}]))[1][1]

        self.assertEqual((spoken["secondsSinceMicrophone"], spoken["secondsSinceSpeech"]), (0, 0))
        self.assertNotIn("secondsSinceMicrophone", silent)
        self.assertNotIn("secondsSinceSpeech", silent)

    async def test_a_refused_client_is_noted_without_its_ticket(self):
        """The phone only sees a closed connection, so the reason has to be here."""
        async def send(message):
            pass

        with self.assertLogs("overtchat_runtime", "INFO") as logs:
            for headers in ([], [(b"sec-websocket-protocol", b"openai-insecure-api-key.old-key")]):
                await VoiceTicketMiddleware(None, "secret")(
                    {"type": "websocket", "path": "/v1/realtime", "headers": headers}, None, send)

        self.assertIn('"reason": "no ticket"', logs.output[0])
        self.assertIn('"reason": "the ticket is invalid or too old"', logs.output[1])
        self.assertNotIn("old-key", logs.output[1])


if __name__ == "__main__":
    unittest.main()
