#!/usr/bin/env python3
"""
本地预览用的小服务器。

和 `python3 -m http.server` 的区别只有一个：所有响应都带 no-store，
改完代码刷新就能看到，不会被浏览器缓存的 ES 模块挡住。

正式部署到 nginx / Caddy 时不需要这个文件，用静态托管即可。
"""

import http.server
import socketserver
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 5173


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def log_message(self, fmt, *args):
        # 默认每个请求打一行，本地调试时太吵
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    with Server(("127.0.0.1", PORT), Handler) as httpd:
        print(f"事线 · 本地预览 http://127.0.0.1:{PORT}/index.html")
        print("改完文件直接刷新，不用清缓存。Ctrl+C 停止。")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n已停止")
