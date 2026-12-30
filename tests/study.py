"""Integration tests use two temporary DBs and the installed study API source."""
import hashlib
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import sys
import tempfile
from threading import Thread
import unittest

from server.study_gateway import Gateway, Handler as GatewayHandler
from server.study_client import StudyClient, is_cancelled, timetable_conflicts
from server.sync_server import Handler, Store, Devices, COOKIE, digest_token, password_hash


class ConflictTests(unittest.TestCase):
    def test_busy_times_overlap_but_adjacent_periods_and_other_dates_do_not(self):
        events = [{'date': '2030-02-04', 'start_time': '09:00', 'end_time': '10:00', 'title': '课'}]
        def conflicts(time, date='2030-02-04'):
            return timetable_conflicts({'date': date, 'items': [{'time': time}]}, events)
        self.assertTrue(conflicts('09:30–10:30'))
        self.assertTrue(conflicts('8:30-9:30'))
        self.assertTrue(conflicts('上午'))
        self.assertTrue(conflicts('29:00–30:00'))
        self.assertFalse(conflicts('08:00–09:00'))
        self.assertFalse(conflicts('10:00–11:00'))
        self.assertFalse(conflicts('09:30–10:30', '2030-02-05'))

    def test_occurrences_marked_cancelled_free_their_time(self):
        self.assertTrue(is_cancelled({'title': '样例课程（停课）'}))
        self.assertTrue(is_cancelled({'title': '组会 (已取消)'}))
        self.assertFalse(is_cancelled({'title': '取消选课说明会'}))
        self.assertTrue(is_cancelled({'title': '样例课程 停课'}))
        self.assertTrue(is_cancelled({'title': '停课：样例课程'}))
        self.assertFalse(is_cancelled({'title': '停课通知会'}))
        self.assertFalse(is_cancelled({'title': None}))
        events = [{'date': '2030-02-04', 'start_time': '15:10', 'end_time': '18:00', 'title': '样例课程（停课）'},
                  {'date': '2030-02-04', 'start_time': '18:40', 'end_time': '20:30', 'title': '人工智能'}]
        plan = {'date': '2030-02-04', 'items': [{'time': '15:10–16:40'}, {'time': '19:00–19:30'}]}
        self.assertEqual([row['index'] for row in timetable_conflicts(plan, events)], [1])
        self.assertFalse(timetable_conflicts({'date': '2030-02-04', 'items': [{'time': '下午'}]}, events[:1]))


@unittest.skipUnless(os.environ.get('SHIXIAN_STUDY_SCRIPTS'), 'Set SHIXIAN_STUDY_SCRIPTS to run real source API integration tests')
class StudyTests(unittest.TestCase):
    def setUp(self):
        sys.path.insert(0, os.environ['SHIXIAN_STUDY_SCRIPTS'])
        from personal_api import PersonalAPI, PASSWORDS, DEFAULT_PREFERENCES
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        self.personal = PersonalAPI(root/'personal.sqlite3')
        self.password = 'fixture-password-12345'
        with self.personal.db() as db:
            for name, uid in [('owner', '1'*32), ('other', '2'*32)]:
                db.execute('INSERT INTO users (id,username,password,recovery,preferences,created) VALUES (?,?,?,?,?,?)',
                           (uid,name,PASSWORDS.hash(self.password),'',json.dumps(DEFAULT_PREFERENCES),self.personal.now()))
        self.gateway = Gateway(self.personal, 'owner')
        self.transport = ThreadingHTTPServer(('127.0.0.1',0), GatewayHandler)
        self.transport.key = 'fixture-bridge-secret'
        self.transport.gateway = self.gateway
        self.start(self.transport)
        self.study = StudyClient({'url': f'http://127.0.0.1:{self.transport.server_port}/bridge', 'key': self.transport.key, 'owner': 'owner'})
        self.sync = ThreadingHTTPServer(('127.0.0.1',0), Handler)
        self.sync.origin = f'http://127.0.0.1:{self.sync.server_port}'
        salt = b'fixture-salt'
        self.sync.account = {'username':'owner','salt':salt.hex(),'hash':password_hash(self.password,salt)}
        self.sync.store = Store(root/'records.sqlite3')
        self.sync.devices = Devices(root / 'codex-devices.json')
        self.sync.study = self.study
        self.start(self.sync)
        self.original = self.snapshot()

    def start(self, server):
        thread=Thread(target=server.serve_forever,daemon=True);thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def source(self, method, path, cookie='', body=None):
        raw=json.dumps(body or {}).encode()
        token=cookie.split('=',1)[1].split(';',1)[0] if cookie else ''
        env={'REQUEST_METHOD':method,'PATH_INFO':path,'QUERY_STRING':'','HTTP_HOST':self.personal.host,
             'HTTP_ORIGIN':self.personal.origin,'REMOTE_ADDR':'127.0.0.1','HTTP_COOKIE':cookie,
             'HTTP_X_CSRF_TOKEN':hashlib.sha256(('csrf:'+token).encode()).hexdigest(),
             'CONTENT_TYPE':'application/json','CONTENT_LENGTH':str(len(raw)),'wsgi.input':io.BytesIO(raw)}
        result={}
        def start(status,headers):result.update(status=int(status.split()[0]),headers=headers)
        result['body']=json.loads(b''.join(self.personal(env,start)))
        result['cookie']=next((value.split(';',1)[0] for name,value in result['headers'] if name=='Set-Cookie'),cookie)
        return result

    def study_login(self, username='owner'):
        anonymous=self.source('GET','/api/auth/session')
        result=self.source('POST','/api/auth/login',anonymous['cookie'],{'username':username,'password':self.password})
        self.assertEqual(result['status'],200)
        return result['cookie']

    def request(self, method, path, cookie='', body=None):
        connection=HTTPConnection('127.0.0.1',self.sync.server_port,timeout=10)
        self.addCleanup(connection.close)
        connection.request(method,'/api/shixian/'+path,body=None if body is None else json.dumps(body),
                           headers={'Cookie':cookie,'Origin':self.sync.origin,'Content-Type':'application/json'})
        response=connection.getresponse();raw=response.read()
        return response.status, json.loads(raw) if raw else None, [value for name,value in response.getheaders() if name.lower()=='set-cookie']

    def login(self):
        status,_,cookies=self.request('POST','session',body={'username':'owner','password':self.password})
        self.assertEqual(status,204)
        return next(cookie.split(';',1)[0] for cookie in cookies if cookie.startswith('__Host-pku_session='))

    def snapshot(self):
        return self.sync.store.read(None,None)[1]['snapshot']

    def course(self, cookie, recurrence=None):
        value={'title':'测试课程','start_date':'2030-02-04','start_time':'09:00','end_time':'10:00',
               'place':'线上','recurrence':recurrence or {'freq':'none'}}
        status,result,_=self.request('POST','study/courses',cookie,value)
        self.assertEqual(status,200,result)
        return result['id'],value

    def test_login_on_shixian_logs_into_study_and_logout_revokes_both(self):
        cookie=self.login()
        self.assertTrue(self.gateway.identity(cookie)['linked'])
        source=self.source('GET','/api/auth/session',cookie)
        self.assertEqual(source['body']['user']['username'],'owner')
        self.assertEqual(self.request('GET','snapshot',cookie)[0],200)
        self.assertEqual(self.request('DELETE','session',cookie)[0],204)
        self.assertFalse(self.gateway.identity(cookie)['authenticated'])
        self.assertEqual(self.request('GET','snapshot',cookie)[0],401)
        self.assertEqual(self.snapshot(),self.original)

    def test_study_login_and_logout_are_shared_without_another_shixian_password(self):
        cookie=self.study_login()
        self.assertEqual(self.request('GET','snapshot',cookie)[0],200)
        self.assertEqual(self.source('POST','/api/auth/logout',cookie)['status'],200)
        self.assertEqual(self.request('GET','snapshot',cookie)[0],401)

    def test_other_study_users_cannot_read_owner_records_even_with_a_legacy_cookie(self):
        other=self.study_login('other')
        old=self.sync.store.issue_session('')
        status,_,_=self.request('GET','snapshot',other+'; '+COOKIE+'='+old)
        self.assertEqual(status,401)
        self.assertEqual(self.study.api('GET','/api/me/courses',self.login())['body']['courses'],[])

    def test_existing_browser_sessions_migrate_without_changing_records(self):
        token=self.sync.store.issue_session('')
        status,body,cookies=self.request('GET','snapshot',COOKIE+'='+token)
        self.assertEqual(status,200)
        self.assertEqual(body['snapshot'],self.original)
        cookie=next(item.split(';',1)[0] for item in cookies if item.startswith('__Host-pku_session='))
        self.assertTrue(self.gateway.identity(cookie)['linked'])
        self.assertFalse(self.sync.store.session(digest_token(token)))

    def test_course_recurrence_single_move_future_cancellation_and_version_checks_share_one_source(self):
        cookie=self.login()
        key,course=self.course(cookie,{'freq':'weekly','weekdays':[0],'end':'count','count':3})
        query='study/calendar?start=2030-02-04&end=2030-02-18'
        self.assertEqual(len(self.request('GET',query,cookie)[1]['events']),3)
        moved={**course,'start_date':'2030-02-12','start_time':'13:00','end_time':'14:00','recurrence':{'freq':'none'}}
        request={'version':1,'scope':'one','original_date':'2030-02-11','course':moved}
        self.assertEqual(self.request('PATCH','study/courses/'+key,cookie,request)[0],200)
        self.assertEqual(self.request('PATCH','study/courses/'+key,cookie,request)[0],409)
        data=self.request('GET',query,cookie)[1]
        self.assertEqual([row['date'] for row in data['events']],['2030-02-04','2030-02-12','2030-02-18'])
        self.assertEqual(self.gateway.call('GET','/api/me/courses',cookie)['body']['courses'][0]['version'],2)
        self.assertEqual(self.request('DELETE','study/courses/'+key,cookie,{'version':2,'scope':'future','original_date':'2030-02-18'})[0],200)
        self.assertEqual([row['date'] for row in self.request('GET',query,cookie)[1]['events']],['2030-02-04','2030-02-12'])
        self.assertEqual(self.request('DELETE','study/courses/'+key,cookie,{'version':3,'scope':'all'})[0],200)
        self.assertFalse(self.request('GET',query,cookie)[1]['events'])
        self.assertEqual(self.snapshot(),self.original)

    def test_conflicting_schedule_cannot_save_but_boundary_times_can(self):
        cookie=self.login();self.course(cookie)
        draft={'date':'2030-02-04','title':'测试安排','items':[{'time':'09:30–10:30','text':'待办','done':False}]}
        check=self.request('POST','study/check-schedule',cookie,draft)
        self.assertTrue(check[1]['conflicts'])
        plan={**draft,'id':1,'created_at':'2030-01-01T00:00:00Z'}
        body={'revision':0,'requestId':'fixture-request-conflict','changes':{'schedules':{'put':[plan],'remove':[]}},'sequences':{'schedules':1}}
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],422)
        self.assertEqual(self.snapshot(),self.original)
        plan['items'][0]['time']='10:00–11:00'
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],200)
        self.assertEqual(self.snapshot()['schedules'][0]['items'][0]['time'],'10:00–11:00')

    def test_codex_schedule_requires_calendar_clearance_and_preserves_browser_login(self):
        cookie = self.login()
        self.course(cookie)
        grant = self.sync.devices.start()
        self.assertEqual(self.request('POST', 'codex/devices', cookie, {'code': grant['code'], 'mode': 'write'})[0], 204)
        def arrange(time):
            client = HTTPConnection('127.0.0.1', self.sync.server_port, timeout=10)
            self.addCleanup(client.close)
            request = {'action': 'add_slot', 'args': {'date': '2030-02-04', 'time': time, 'text': '核对样稿'},
                       'revision': 0, 'requestId': '3' * 32}
            client.request('POST', '/api/shixian/codex/tool', body=json.dumps(request),
                           headers={'Origin': self.sync.origin, 'Content-Type': 'application/json',
                                    'Authorization': 'Bearer ' + grant['token']})
            response = client.getresponse()
            response.read()
            self.assertIsNone(response.getheader('Set-Cookie'))
            return response.status
        self.assertEqual(arrange('09:00–09:30'), 422)
        self.assertEqual(self.snapshot(), self.original)
        self.assertEqual(arrange('10:00–10:30'), 200)
        self.assertEqual(arrange('10:00–10:30'), 200)
        self.assertEqual(self.request('GET', 'snapshot', cookie)[0], 200)
        self.assertEqual(len(self.snapshot()['schedules'][0]['items']), 1)
        self.assertEqual(self.sync.store.latest_revision, 1)

    def test_explicit_overlap_saves_only_the_reviewed_plan_and_survives_completion(self):
        cookie=self.login();self.course(cookie)
        original_courses=self.request('GET','study/courses',cookie)[1]['courses']
        draft={'date':'2030-02-04','title':'用户指定安排','overlap_reason':'用户要求值班期间背单词',
               'items':[{'time':'09:30–10:30','text':'背单词，含休息','done':False}]}
        approval=self.request('POST','study/check-schedule',cookie,draft)[1]['overlap_approval']
        self.assertEqual(len(approval),64)
        plan={**draft,'id':1,'created_at':'2030-01-01T00:00:00Z','overlap_approval':approval}
        body={'revision':0,'requestId':'fixture-explicit-overlap-save','changes':{'schedules':{'put':[plan],'remove':[]}},'sequences':{'schedules':1}}
        plan['overlap_approval']='0'*64
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],422)
        plan['overlap_approval']=approval
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],200)
        self.assertEqual(self.snapshot()['schedules'][0]['overlap_approval'],approval)
        plan['items'][0]['done']=True
        body.update(revision=1,requestId='fixture-explicit-overlap-done')
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],200)
        self.assertTrue(self.snapshot()['schedules'][0]['items'][0]['done'])
        self.assertEqual(self.request('GET','study/courses',cookie)[1]['courses'],original_courses)
        plan['items'][0]['time']='09:40–10:40'
        body.update(revision=2,requestId='fixture-explicit-overlap-reused')
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],422)
        self.assertEqual(self.snapshot()['schedules'][0]['items'][0]['time'],'09:30–10:30')

    def test_overlap_approval_is_invalidated_by_a_new_occupied_occurrence(self):
        cookie=self.login();self.course(cookie)
        draft={'date':'2030-02-04','title':'指定安排','overlap_reason':'明确要求重叠',
               'items':[{'time':'09:30–10:30','text':'测试任务','done':False}]}
        approval=self.request('POST','study/check-schedule',cookie,draft)[1]['overlap_approval']
        self.course(cookie)
        latest=self.request('POST','study/check-schedule',cookie,draft)[1]['overlap_approval']
        self.assertNotEqual(approval,latest)
        plan={**draft,'id':1,'created_at':'2030-01-01T00:00:00Z','overlap_approval':approval}
        body={'revision':0,'requestId':'fixture-new-busy-occurrence','changes':{'schedules':{'put':[plan],'remove':[]}},'sequences':{'schedules':1}}
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],422)
        self.assertEqual(self.snapshot(),self.original)
        plan['overlap_approval']=latest
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],200)

    def test_explicit_overlap_does_not_bypass_invalid_time_or_missing_reason(self):
        cookie=self.login();self.course(cookie)
        draft={'date':'2030-02-04','items':[{'time':'09:30–10:30','text':'任务'}]}
        self.assertIsNone(self.request('POST','study/check-schedule',cookie,draft)[1]['overlap_approval'])
        draft['overlap_reason']='用户要求重叠'
        for time in ['上午','29:00–30:00','10:30–09:30']:
            draft['items'][0]['time']=time
            result=self.request('POST','study/check-schedule',cookie,draft)[1]
            self.assertTrue(result['conflicts'])
            self.assertIsNone(result['overlap_approval'])

    def test_focus_recipe_is_preserved_and_bound_to_overlap_review(self):
        cookie=self.login();self.course(cookie)
        draft={'date':'2030-02-04','title':'学习安排','overlap_reason':'值班期间学习',
               'items':[{'time':'09:30–10:40','text':'刷词','done':False,
                         'focus':{'work_minutes':60,'session_minutes':25,'break_minutes':5}}]}
        approval=self.request('POST','study/check-schedule',cookie,draft)[1]['overlap_approval']
        record={**draft,'id':1,'created_at':'2030-01-01T00:00:00Z','overlap_approval':approval}
        body={'revision':0,'requestId':'fixture-focus-plan-save','changes':{'schedules':{'put':[record],'remove':[]}},'sequences':{'schedules':1}}
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],200)
        self.assertEqual(self.snapshot()['schedules'][0]['items'][0]['focus']['work_minutes'],60)
        record['items'][0]['focus'].update(session_minutes=30,break_minutes=10)
        body.update(revision=1,requestId='fixture-focus-recipe-changed')
        self.assertEqual(self.request('PATCH','snapshot',cookie,body)[0],422)
        record['items'][0]['focus']['work_minutes']=90
        self.assertEqual(self.request('POST','study/check-schedule',cookie,record)[0],400)

    def test_bad_gateway_key_and_unsupported_routes_cannot_access_account_data(self):
        connection=HTTPConnection('127.0.0.1',self.transport.server_port)
        self.addCleanup(connection.close)
        connection.request('POST','/bridge',body='{}',headers={'Authorization':'Bearer wrong'})
        self.assertEqual(connection.getresponse().status,403)
        self.assertEqual(self.gateway.call('POST','/api/auth/password',self.login(),{})['status'],404)
        self.assertEqual(self.request('GET','study/calendar?start=not-a-date',self.login())[0],400)

    def test_classroom_query_is_owner_only_read_only_and_preserves_records(self):
        class Classrooms:
            calls = []
            def query(self, cookie, query):
                self.calls.append((cookie, query))
                return {'status': 200, 'body': {'data_available': True, 'total': 1, 'rooms': [{'building': '二教', 'room': '301'}]}}
        classrooms = Classrooms()
        self.gateway.classrooms = classrooms
        args = {'date': '2030-02-04', 'start_time': '09:00', 'end_time': '10:00'}
        self.assertEqual(self.request('POST', 'study/classrooms', body=args)[0], 401)
        self.assertEqual(self.request('POST', 'study/classrooms', self.study_login('other'), args)[0], 401)
        self.assertEqual(classrooms.calls, [])
        cookie = self.login()
        status, result, _ = self.request('POST', 'study/classrooms', cookie, args)
        self.assertEqual(status, 200)
        self.assertEqual(result['rooms'][0]['room'], '301')
        self.assertEqual(classrooms.calls, [(cookie, args)])
        self.assertEqual(self.request('GET', 'study/classrooms', cookie)[0], 404)
        self.assertEqual(self.snapshot(), self.original)
        self.assertEqual(self.request('GET', 'study/courses', cookie)[1]['courses'], [])

    def test_source_classroom_access_failure_is_reported_without_changing_sessions(self):
        class Classrooms:
            def query(self, cookie, query):
                return {'status': 403, 'body': {'error': '请先在去哪儿自习完成访问验证。'}}
        self.gateway.classrooms = Classrooms()
        cookie = self.login()
        status, result, _ = self.request('POST', 'study/classrooms', cookie, {})
        self.assertEqual(status, 403)
        self.assertIn('访问验证', result['error'])
        self.assertEqual(self.request('GET', 'snapshot', cookie)[0], 200)
        self.assertEqual(self.snapshot(), self.original)

    def test_registering_the_same_name_after_deletion_does_not_inherit_the_link(self):
        from personal_api import PASSWORDS, DEFAULT_PREFERENCES
        with self.personal.db() as db:
            db.execute('DELETE FROM users WHERE username=?',('owner',))
            db.execute('INSERT INTO users (id,username,password,recovery,preferences,created) VALUES (?,?,?,?,?,?)',
                       ('3'*32,'owner',PASSWORDS.hash(self.password),'',json.dumps(DEFAULT_PREFERENCES),self.personal.now()))
        cookie=self.study_login()
        self.assertFalse(self.gateway.identity(cookie)['linked'])
        self.assertEqual(self.gateway.link()['status'],401)
        self.assertEqual(self.request('GET','snapshot',cookie)[0],401)
        with self.assertRaises(ValueError):
            Gateway(self.personal,'owner','1'*32)


if __name__ == '__main__':
    unittest.main()
