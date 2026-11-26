"""Classroom HTTP/JS adapter tests; all data and listeners are isolated fixtures."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import shutil
import tempfile
from threading import Thread
import unittest

from server.classroom_query import ClassroomQuery


@unittest.skipUnless(os.environ.get('SHIXIAN_STUDY_SITE') and shutil.which('node'), 'Set SHIXIAN_STUDY_SITE to use the real study engine')
class ClassroomTests(unittest.TestCase):
    def setUp(self):
        fixture = self
        self.requests = []
        self.reject = False
        self.data = {'config': {'buildings': {'二教': {'open': '07:30', 'close': '22:00'}}},
                     'snapshot': {'fetched_at': '2030-02-04T08:00:00+08:00', 'errors': [],
                                  'periods': [{'period': i, 'start': f'{7+i:02d}:00', 'end': f'{7+i:02d}:50'} for i in range(1, 13)],
                                  'queries': [{'date': '2030-02-04', 'building': '二教', 'rows': [
                                      {'room': '301', 'cap': '60', **{f'c{i}': '' for i in range(1, 13)}}]}]}}
        class Source(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def do_GET(self):
                fixture.requests.append((self.path, dict(self.headers)))
                status = 403 if fixture.reject else 200
                raw = json.dumps({'error': 'source access required'} if fixture.reject else fixture.data).encode()
                self.send_response(status); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
        self.source = ThreadingHTTPServer(('127.0.0.1', 0), Source)
        Thread(target=self.source.serve_forever, daemon=True).start()
        self.addCleanup(self.source.server_close); self.addCleanup(self.source.shutdown)
        self.adapter = ClassroomQuery(os.environ['SHIXIAN_STUDY_SITE'], 'https://study.test',
                                      f'http://127.0.0.1:{self.source.server_port}/api/data')
        self.query = {'date': '2030-02-04', 'start_time': '09:00', 'end_time': '11:00'}

    def test_real_http_to_js_returns_only_filtered_rooms_without_changing_data(self):
        before = json.dumps(self.data)
        result = self.adapter.query('__Host-pku_session=fixture', self.query)
        self.assertEqual(result['status'], 200, result)
        self.assertEqual(result['body']['rooms'][0]['free_until'], '22:00')
        path, headers = self.requests[0]
        self.assertEqual(path, '/api/data')
        self.assertEqual(headers['Host'], 'study.test')
        self.assertEqual(headers['Origin'], 'https://study.test')
        self.assertEqual(headers['Cookie'], '__Host-pku_session=fixture')
        self.assertEqual(json.dumps(self.data), before)

    def test_source_access_controls_are_not_bypassed(self):
        self.reject = True
        result = self.adapter.query('', self.query)
        self.assertEqual(result['status'], 403)
        self.assertIn('访问验证', result['body']['error'])

    def test_invalid_query_and_missing_date_have_distinct_results(self):
        self.assertEqual(self.adapter.query('', {**self.query, 'end_time': '08:00'})['status'], 400)
        result = self.adapter.query('', {**self.query, 'date': '2030-02-05'})
        self.assertEqual(result['status'], 200)
        self.assertEqual(result['body']['data_available'], False)
        self.assertIsNone(result['body']['total'])

    def test_missing_engine_and_malformed_data_fail_without_exposing_server_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            self.adapter.site = directory
            result = self.adapter.query('', self.query)
            self.assertEqual(result['status'], 503)
            self.assertNotIn(directory, result['body']['error'])
        self.adapter.site = os.environ['SHIXIAN_STUDY_SITE']
        self.data = {}
        self.assertEqual(self.adapter.query('', self.query)['status'], 503)
