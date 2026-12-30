import http.server
import socketserver
import os
import sys

PORT = int(os.environ.get('PORT', 8000))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        self.send_header('Referrer-Policy', 'strict-origin-when-cross-origin')
        path = self.path.split('?', 1)[0]
        if path.endswith('.json'):
            self.send_header('X-Robots-Tag', 'noindex')
        super().end_headers()

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else PORT
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("", port), Handler) as httpd:
        url = f"http://0.0.0.0:{port}"
        print(f"🏛️ Reciprocal Museums Map Server running at: {url}")
        print("Press Ctrl+C to stop the server.")
        httpd.serve_forever()
