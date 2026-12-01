"""ASGI adapter for the Northstar FastAPI application on Telnyx Edge Compute."""

from function.app.main import app


class NorthstarFunction:
    async def handle(self, scope, receive, send):
        await app(scope, receive, send)


def new():
    return NorthstarFunction()

# The Edge runtime calls new() to obtain the ASGI handler.
