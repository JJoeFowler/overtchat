"""Calls whose caller vanished, against the pinned web server in the voice image."""
import asyncio
import base64
from importlib.util import find_spec
import os
import unittest
from unittest.mock import patch

import overtchat_runtime

UVICORN_AVAILABLE = find_spec("uvicorn") is not None
if UVICORN_AVAILABLE:
    import uvicorn
    from uvicorn.protocols.websockets import auto

# Short, so that the tests are quick, but long enough for a slow computer to send
# data in between.
STALL_TIMEOUT_S = 0.5


@unittest.skipUnless(UVICORN_AVAILABLE, "run in the voice image for the pinned web server")
class StalledConnectionTests(unittest.IsolatedAsyncioTestCase):
    """Every way in which a caller can vanish must end its call on the server.

    A call that doesn't end keeps its place in the speech engine until a restart,
    so after a few of them nobody can call any more. Whether the connection ends
    depends on how uvicorn and asyncio work together, so this uses a real server
    and real connections and no stand-ins.
    """

    async def asyncSetUp(self):
        """Shorten the time, and undo the change to uvicorn after each test.

        `ended` is set when the server learns that the call is over, which is
        what every test waits for. `leave_data_waiting` makes the server stop
        sending as soon as a little data is stuck.
        """
        for change in (
            patch.object(auto, "AutoWebSocketsProtocol", auto.AutoWebSocketsProtocol),
            patch.object(overtchat_runtime, "STALLED_SEND_TIMEOUT_S", STALL_TIMEOUT_S),
        ):
            change.start()
            self.addCleanup(change.stop)

        self.ended = asyncio.Event()
        self.leave_data_waiting = False

    async def serve(self, **options):
        """Start a server that, like the engine, sends and listens at the same time.

        It accepts one call and sends random data until it is told to stop, or,
        with `leave_data_waiting`, until some of it is waiting. That is less than
        asyncio's limit, so the server notices nothing while sending. At the end
        of the test the server is stopped, even with a connection still open.

        Args:
            **options: More settings for uvicorn.

        Returns:
            The port, which the system has chosen.
        """
        async def app(scope, receive, send):
            await receive()
            await send({"type": "websocket.accept"})

            async def talk():
                """Send without a pause, as a long reply does."""
                while not (self.leave_data_waiting and self.waiting_bytes(server)):
                    await send({"type": "websocket.send", "bytes": os.urandom(32768)})

            talking = asyncio.create_task(talk())
            while (await receive())["type"] != "websocket.disconnect":
                pass
            self.ended.set()
            await asyncio.gather(talking, return_exceptions=True)

        server = uvicorn.Server(uvicorn.Config(
            app, host="127.0.0.1", port=0, lifespan="off", log_level="critical", **options,
        ))
        server.install_signal_handlers = lambda: None
        serving = asyncio.create_task(server.serve())
        while not server.started:
            await asyncio.sleep(0.01)

        async def stop():
            """Stop the server without waiting for its connections."""
            server.should_exit = server.force_exit = True
            await serving

        self.addAsyncCleanup(stop)
        self.server = server
        return server.servers[0].sockets[0].getsockname()[1]

    @staticmethod
    def waiting_bytes(server):
        """Return how much data the only connection still has to send."""
        connection, = server.server_state.connections
        return connection.transport.get_write_buffer_size()

    async def data_waiting(self, server):
        """Wait until the caller takes no more and some data is stuck."""
        while not self.waiting_bytes(server):
            await asyncio.sleep(0.01)

    async def call(self, port):
        """Open a WebSocket by hand and leave it to the test what comes next.

        A real client would read by itself and answer pings, and so could never
        play a caller that has vanished. The small limit makes this one stop
        taking data early.

        Args:
            port: Where the server listens.

        Returns:
            The reader and the writer of the connection, after the server has
            accepted it.
        """
        reader, writer = await asyncio.open_connection("127.0.0.1", port, limit=1024)

        async def hang_up():
            """Cut the connection off after the test."""
            writer.transport.abort()
            await asyncio.sleep(0)

        self.addAsyncCleanup(hang_up)
        key = base64.b64encode(os.urandom(16)).decode()
        writer.write((
            "GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode())
        self.assertIn(b"101", await reader.readline())
        return reader, writer

    async def test_half_closed_connection_ends_the_call(self):
        """A caller closes its side in the middle of a reply and reads no more.

        uvicorn then waits for the rest of the reply to be taken, forever.
        """
        # Arrange: a call with so much data that the server has to wait.
        overtchat_runtime.drop_stalled_connections()
        port = await self.serve()
        _, writer = await self.call(port)
        await asyncio.sleep(0.2)
        # Act: the caller closes its side.
        writer.write_eof()

        # Assert: the server learns of it, with much time to spare.
        await asyncio.wait_for(self.ended.wait(), STALL_TIMEOUT_S * 6)

    async def test_half_closed_connection_with_little_data_left_ends_the_call(self):
        """The same with so little data that the server never has to wait.

        No timer runs yet when the caller closes its side, so closing has to
        start it.
        """
        # Arrange: a call with a little data that is stuck.
        overtchat_runtime.drop_stalled_connections()
        self.leave_data_waiting = True
        port = await self.serve()
        _, writer = await self.call(port)
        await self.data_waiting(self.server)
        connection, = self.server.server_state.connections
        # Act: the caller closes its side, and the server begins to close too.
        writer.write_eof()
        while not connection.transport.is_closing():
            await asyncio.sleep(0.01)
        # A last trickle of data must not call off the end of the call.
        connection.resume_writing()

        # Assert: the call ends all the same.
        await asyncio.wait_for(self.ended.wait(), STALL_TIMEOUT_S * 6)

    async def test_silent_caller_ends_the_call(self):
        """A phone without a connection says nothing at all, not even goodbye.

        The only sign is that it takes no more data.
        """
        # Arrange: the change to uvicorn, and a server.
        overtchat_runtime.drop_stalled_connections()
        port = await self.serve()
        # Act: a caller that never reads.
        await self.call(port)

        # Assert: the server gives it up.
        await asyncio.wait_for(self.ended.wait(), STALL_TIMEOUT_S * 6)

    async def test_unanswered_keepalive_ends_the_call(self):
        """A caller vanishes while the server has almost nothing to send.

        Only an unanswered ping shows it. uvicorn closes the connection then, but
        the little data that is stuck would keep it open.
        """
        # Arrange: a server with quick pings.
        overtchat_runtime.drop_stalled_connections()
        # Too little data for the server to notice while it is sending.
        self.leave_data_waiting = True
        port = await self.serve(ws_ping_interval=0.1, ws_ping_timeout=0.1)
        # Act: a caller that never answers one.
        await self.call(port)

        # Assert: the server gives it up.
        await asyncio.wait_for(self.ended.wait(), STALL_TIMEOUT_S * 6)

    async def test_caller_that_keeps_reading_stays_connected(self):
        """A slow connection is not a dead one.

        Without stopping the timer when data flows again, every caller on a weak
        network would lose the call after a while.
        """
        # Arrange: a call.
        overtchat_runtime.drop_stalled_connections()
        port = await self.serve()
        reader, _ = await self.call(port)

        # Act: read for several times as long as a standstill may last.
        # Slow enough that the server has to wait for the caller again and again.
        deadline = asyncio.get_running_loop().time() + STALL_TIMEOUT_S * 4
        while asyncio.get_running_loop().time() < deadline:
            await reader.readexactly(1024 * 1024)
            await asyncio.sleep(0.02)

        # Assert: the call is still there.
        self.assertFalse(self.ended.is_set())


if __name__ == "__main__":
    unittest.main()
