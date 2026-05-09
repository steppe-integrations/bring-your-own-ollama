#!/usr/bin/env python3
"""Serves the page/ folder on http://localhost:9876.

Usage:  python server/serve.py
"""

import http.server
import os
import socketserver

PORT = 9876
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", "page"))


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main() -> None:
    os.chdir(ROOT)
    with socketserver.TCPServer(("", PORT), NoCacheHandler) as httpd:
        print(f"local-llm-bridge demo: http://localhost:{PORT}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print()


if __name__ == "__main__":
    main()
