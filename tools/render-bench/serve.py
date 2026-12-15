"""Static server for the render bench, with CORS so the editor page can load scene.js/harness.js.

    python serve.py [port] [directory]

With a directory (e.g. a production client build), unknown paths fall back to index.html.
"""
import http.server, sys, os

root = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.dirname(os.path.abspath(__file__))
spa = len(sys.argv) > 2

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=root, **k)

    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Cache-Control', 'no-store')
        # Lets the page use the JS Self-Profiling API (new Profiler(...)).
        self.send_header('Document-Policy', 'js-profiling')
        super().end_headers()

    def send_head(self):
        path = self.translate_path(self.path)
        if spa and not os.path.exists(path):
            self.path = '/index.html'
        return super().send_head()

port = int(sys.argv[1]) if len(sys.argv) > 1 else 4310
http.server.ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
