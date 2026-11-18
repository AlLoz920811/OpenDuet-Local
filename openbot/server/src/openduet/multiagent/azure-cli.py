"""Run the installed Azure CLI over IPv4, retaining TLS and the normal login."""

import json
import re
import runpy
import socket
import sys

import requests
import urllib3.util.connection

urllib3.util.connection.allowed_gai_family = lambda: socket.AF_INET
original_send = requests.Session.send


def send_with_diagnostics(session, request, **kwargs):
    response = original_send(session, request, **kwargs)
    if response.status_code >= 400:
        # Preserve only status and numeric backoff headers; never tokens, URLs or bodies.
        delays = []
        for name, value in response.headers.items():
            key = name.lower()
            if key == "retry-after" or (
                key.startswith("x-ms-ratelimit-") and key.endswith("retry-after")
            ):
                if re.fullmatch(r"\d+", value):
                    delays.append(int(value))
        print("OPENDUET_AZURE_HTTP=" + json.dumps({
            "status": response.status_code,
            "retryAfterSeconds": max(delays) if delays else None,
        }), file=sys.stderr)
    return response


requests.Session.send = send_with_diagnostics
sys.argv = ["az", *sys.argv[1:]]
runpy.run_module("azure.cli", run_name="__main__")
