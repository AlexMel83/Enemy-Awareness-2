#!/usr/bin/env python3
"""Minimal static server used only for local verification and for the browser
test runner. The deliverable itself needs no server - it opens from file://.

    python tools/serve.py [port]
"""
import os
import sys
import posixpath
from urllib.parse import unquote
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8123

TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.kml': 'application/vnd.google-earth.kml+xml; charset=utf-8',
    '.kmz': 'application/vnd.google-earth.kmz',
    '.json': 'application/json; charset=utf-8',
}


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        path = unquote(path.split('?', 1)[0].split('#', 1)[0])
        if path == '/':
            path = '/enemy-awareness.html'
        parts = [p for p in path.split('/') if p not in ('', '.', '..')]
        return os.path.join(ROOT, *parts)

    def guess_type(self, path):
        ext = os.path.splitext(path)[1].lower()
        return TYPES.get(ext, SimpleHTTPRequestHandler.guess_type(self, path))

    def end_headers(self):
        # No caching: a rebuilt file must never be served stale during testing.
        self.send_header('Cache-Control', 'no-store')
        SimpleHTTPRequestHandler.end_headers(self)

    def log_message(self, fmt, *args):
        pass  # keep the console readable


if __name__ == '__main__':
    print('http://localhost:%d  (app)' % PORT)
    print('http://localhost:%d/tests/runner.html  (tests)' % PORT)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
