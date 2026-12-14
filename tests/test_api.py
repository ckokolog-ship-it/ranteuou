"""test_api.py -- rv-api (api/, rv-api.jar) on a live database, with a little bank of its own (fake_bank.py) for
the passwords:

    (cd api && mvn -q -B package -DskipTests)
    RV_DSN=rv/<password>@localhost:1521/FREEPDB1 python3 -m pytest -q tests

Its users tst_* (ADMIN, DOCTOR, DESK, VIEW), its doctor, service and clients "(lab) tst" are made here and removed
at the end, with their appointments and files (in 2099). Without RV_DSN, java or the jar: skipped.
"""
import datetime
import struct
import zlib
import hashlib
import json
import os
import shutil
import socket
import subprocess
import time
import urllib.error
import urllib.request

import pytest

from fake_bank import FakeBank
from fake_remind import FakeSms, FakeSmtp

oracledb = pytest.importorskip('oracledb')

HERE = os.path.dirname(os.path.abspath(__file__))
JAR = os.path.join(HERE, '..', 'api', 'target', 'rv-api.jar')
DSN = os.environ.get('RV_DSN')
pytestmark = pytest.mark.skipif(not DSN or not shutil.which('java') or not os.path.exists(JAR),
                                reason='RV_DSN, java and api/target/rv-api.jar needed')

PW = {'tst_adm': 'pa-adm', 'tst_doc': 'pa-doc', 'tst_desk': 'pa-desk', 'tst_vw': 'pa-vw', 'tst_out': 'pa-out',
      'tst_lock': 'pa-lock'}
ROLE = {'tst_adm': 'ADMIN', 'tst_doc': 'DOCTOR', 'tst_desk': 'DESK', 'tst_vw': 'VIEW', 'tst_lock': 'DESK'}
MON = datetime.date(2099, 6, 1)          # a Monday, where nothing else is
assert MON.isoweekday() == 1
TAG = '(lab) tst'
PAST = (datetime.date.today() - datetime.timedelta(days=10)).isoformat()      # (an exam: never in the future)


def db():
    user, rest = DSN.split('/', 1)
    pw, where = rest.rsplit('@', 1)
    return oracledb.connect(user=user, password=pw, dsn=where)


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


def clean(cur):
    like = '%' + TAG
    cur.execute("delete from rv_ticket where username like 'tst\\_%' escape '\\'")
    cur.execute("delete from rv_comment where file_id in (select f.id from rv_file f join rv_client c on c.id = f.client_id "
                "where c.last_name like :l)", l=like)
    cur.execute("delete from rv_remind where appt_id in (select a.id from rv_appt a join rv_resource r on r.id = a.resource_id "
                "join rv_client c on c.id = a.client_id where r.name like :l or c.last_name like :l)", l=like)
    cur.execute("delete from rv_payment where appt_id in (select a.id from rv_appt a join rv_resource r on r.id = a.resource_id "
                "join rv_client c on c.id = a.client_id where r.name like :l or c.last_name like :l)", l=like)
    for t in ('rv_access', 'rv_med', 'rv_file', 'rv_appt'):
        cur.execute(f"delete from {t} where client_id in (select id from rv_client where last_name like :l)", l=like)
    cur.execute("delete from rv_appt where resource_id in (select id from rv_resource where name like :l)", l=like)
    cur.execute("delete from rv_client where last_name like :l", l=like)
    cur.execute("delete from rv_hours where resource_id in (select id from rv_resource where name like :l)", l=like)
    cur.execute("delete from rv_off where resource_id in (select id from rv_resource where name like :l)", l=like)
    cur.execute("delete from rv_resource where name like :l", l=like)
    cur.execute("delete from rv_service where name like :l", l=like)
    cur.execute("delete from rv_session where username like 'tst\\_%' escape '\\'")
    cur.execute("delete from rv_user where username like 'tst\\_%' escape '\\'")


@pytest.fixture(scope='module')
def env():
    c = db()
    cur = c.cursor()
    clean(cur)
    for u, r in ROLE.items():
        cur.callproc('rv_auth.set_user', [u, 'Δοκιμή ' + u, r, 'Y'])
    c.commit()
    bank = FakeBank(PW, locked={'tst_lock'})
    user, rest = DSN.split('/', 1)
    pw, where = rest.rsplit('@', 1)
    port = free_port()
    e = dict(os.environ, RV_API_PORT=str(port), RV_API_BIND='127.0.0.1', RV_DB_URL='jdbc:oracle:thin:@//' + where,
             RV_DB_USER=user, RV_DB_PASSWORD=pw, RV_BANK_URL=bank.url,
             RV_REMIND_MINUTES='0', RV_SMS_PASSWORD='sms-pw', RV_SMTP_PASSWORD='smtp-pw')
    log = open(os.path.join(HERE, '..', 'api', 'target', 'rv-api-test.log'), 'wb')     # (what the service said)
    proc = subprocess.Popen(['java', '-jar', JAR], env=e, stdout=log, stderr=subprocess.STDOUT)
    base = 'http://127.0.0.1:%d' % port
    for _ in range(120):
        try:
            urllib.request.urlopen(base + '/api/health', timeout=2)
            break
        except OSError:
            time.sleep(0.5)
    else:
        proc.kill()
        pytest.fail('rv-api did not start: see api/target/rv-api-test.log')
    out = {'base': base, 'bank': bank, 'db': c}
    yield out
    proc.terminate()
    proc.wait(10)
    log.close()
    bank.close()
    clean(cur)
    c.commit()
    c.close()


def call(env, path, body=None, token=None, raw=None, headers=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(env['base'] + '/api/' + path, method='POST' if data is not None else 'GET', data=data)
    req.add_header('Content-Type', 'application/octet-stream' if raw is not None else 'application/json')
    if token:
        req.add_header('Authorization', 'Bearer ' + token)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        b = e.read()
        try:
            return e.code, json.loads(b or b'{}')
        except ValueError:
            return e.code, {'raw': b}


def login(env, name):
    s, r = call(env, 'auth/login', {'username': name, 'password': PW[name]})
    assert s == 200, r
    return r['token']


@pytest.fixture(scope='module')
def tok(env):
    return {u: login(env, u) for u in ROLE if u != 'tst_lock'}


@pytest.fixture(scope='module')
def place(env, tok):
    """a doctor working Monday 9:00-14:00, a service of 30', made through the REST (ADMIN)"""
    a = tok['tst_adm']
    s, r = call(env, 'resources', {'name': 'Ιατρός ' + TAG, 'kind': 'D', 'color': '#336699', 'active': 'Y'}, a)
    assert s == 200, r
    doc = r['id']
    s, r = call(env, f'resources/{doc}/hours', [{'dow': 1, 'from': 540, 'to': 840}], a)
    assert s == 200, r
    s, r = call(env, 'services', {'name': 'Επίσκεψη ' + TAG, 'minutes': 30, 'price': '40.5', 'active': 'Y'}, a)
    assert s == 200, r
    return {'doc': doc, 'svc': r['id']}


def new_client(env, tok, first='Άλφα', **kw):
    s, r = call(env, 'clients', dict({'last_name': 'Πελάτης ' + TAG, 'first_name': first, 'phone': '6900000999'}, **kw),
                tok['tst_desk'])
    assert s == 200, r
    return r


def test_the_login_through_the_bank(env):
    s, r = call(env, 'auth/login', {'username': 'TST_DESK', 'password': PW['tst_desk']})
    assert s == 200 and r['role'] == 'DESK' and r['username'] == 'tst_desk' and len(r['token']) > 30
    assert 't-tst_desk' in env['bank'].logouts                   # (its session at the bank: closed at once)
    s, r = call(env, 'auth/login', {'username': 'tst_desk', 'password': 'wrong'})
    assert s == 401 and r['error'] == 'bad_login'
    s, r = call(env, 'auth/login', {'username': 'tst_out', 'password': PW['tst_out']})
    assert s == 403 and r['error'] == 'RV-140'                    # (right at the bank, not a user here)
    s, r = call(env, 'auth/login', {'username': 'tst_lock', 'password': PW['tst_lock']})
    assert s == 423
    env['bank'].mode = 'gone'
    try:
        s, r = call(env, 'auth/login', {'username': 'tst_desk', 'password': PW['tst_desk']})
        assert s == 503
    finally:
        env['bank'].mode = 'up'


def test_a_session(env, tok):
    assert call(env, 'me')[0] == 401
    assert call(env, 'me', token='x' * 40)[0] == 401
    s, r = call(env, 'me', token=tok['tst_doc'])
    assert s == 200 and r == {'username': 'tst_doc', 'role': 'DOCTOR'}
    t = login(env, 'tst_vw')
    assert call(env, 'auth/logout', {}, t)[0] == 200
    assert call(env, 'me', token=t)[0] == 401


def test_the_roles(env, tok, place):
    v, d = tok['tst_vw'], tok['tst_desk']
    assert call(env, 'clients', token=v)[0] == 403
    assert call(env, 'clients', {'last_name': 'x', 'first_name': 'y'}, v)[0] == 403
    assert call(env, 'setup', token=d)[0] == 403
    assert call(env, 'users', token=d)[0] == 403
    assert call(env, 'services', {'name': 'x', 'minutes': 30}, d)[0] == 403
    assert call(env, 'resources', {'name': 'x'}, tok['tst_doc'])[0] == 403
    s, r = call(env, 'lists', token=v)
    assert s == 200 and any(x['id'] == place['doc'] for x in r['resources']) and r['slot_min'] == 15


def test_clients(env, tok):
    c = new_client(env, tok, 'Γάμμα', amka='01018000008' if False else None, birth_date='1980-01-01', email='a@example.org')
    assert c['first_name'] == 'Γάμμα' and c['birth_date'] == '1980-01-01' and c['appts'] == [] and 'files' not in c
    d = tok['tst_desk']
    s, r = call(env, f'clients/{c["id"]}', dict(c, phone='2100000000', note='σημείωση'), d)
    assert s == 200 and r['phone'] == '2100000000' and r['note'] == 'σημείωση'
    s, r = call(env, 'clients', {'last_name': 'Λάθος ' + TAG, 'first_name': 'Α', 'amka': '12345678901'}, d)
    assert s == 400 and r['error'].startswith('RV-'), r
    s, r = call(env, 'clients?q=' + urllib.request.quote('γάμμα πελάτης'), token=d)
    assert s == 200 and [x['id'] for x in r] == [c['id']]
    s, r = call(env, 'clients?q=2100000000', token=d)
    assert c['id'] in [x['id'] for x in r]
    s, r = call(env, f'clients/{c["id"]}/active', {'active': 'N'}, d)
    assert s == 200 and r['active'] == 'N'
    assert call(env, 'clients/999999999', token=d)[0] == 404
    # the doctor sees the files too; the admin who looked
    assert 'files' in call(env, f'clients/{c["id"]}', token=tok['tst_doc'])[1]
    s, r = call(env, f'clients/{c["id"]}', token=tok['tst_adm'])
    assert {'tst_desk', 'tst_doc'} <= {x['username'] for x in r['access'] if x['action'] == 'VIEW'}


def test_book_move_status(env, tok, place):
    d = tok['tst_desk']
    c = new_client(env, tok, 'Δέλτα')
    day = MON.isoformat()
    s, slots = call(env, f'slots?resource_id={place["doc"]}&service_id={place["svc"]}&day={day}', token=d)
    assert s == 200 and slots[0]['starts_at'] == day + 'T09:00' and slots[-1]['starts_at'] == day + 'T13:30'
    s, a = call(env, 'appts', {'client_id': c['id'], 'resource_id': place['doc'], 'service_id': place['svc'],
                               'starts_at': day + 'T09:00', 'note': 'πρώτη'}, d)
    assert s == 200 and a['status'] == 'B' and a['ends_at'] == day + 'T09:30' and a['created_by'] == 'tst_desk'
    c2 = new_client(env, tok, 'Έψιλον')
    s, r = call(env, 'appts', {'client_id': c2['id'], 'resource_id': place['doc'], 'service_id': place['svc'],
                               'starts_at': day + 'T09:15'}, d)
    assert s == 400 and r['error'] == 'RV-123'                    # (the doctor is busy)
    s, r = call(env, 'appts', {'client_id': c2['id'], 'resource_id': place['doc'], 'service_id': place['svc'],
                               'starts_at': day + 'T15:00'}, d)
    assert s == 400 and r['error'] == 'RV-121'                    # (out of the hours)
    s, r = call(env, 'appts', {'client_id': c2['id'], 'resource_id': place['doc'], 'service_id': place['svc'],
                               'starts_at': day + 'T15:00', 'force': True}, d)
    assert s == 200, r
    s, r = call(env, f'appts/{a["id"]}/move', {'starts_at': day + 'T10:00'}, d)
    assert s == 200 and r['starts_at'] == day + 'T10:00'
    s, r = call(env, f'appts/{a["id"]}/status', {'status': 'X'}, d)
    assert s == 400 and r['error'] == 'RV-129'                    # (a reason for a cancel)
    s, r = call(env, f'appts/{a["id"]}/status', {'status': 'C'}, d)
    assert s == 200 and r['status'] == 'C'
    s, r = call(env, f'appts/{a["id"]}/note', {'note': 'δεύτερη'}, d)
    assert s == 200 and r['note'] == 'δεύτερη' and r['changed_by'] == 'tst_desk'
    s, r = call(env, f'appts/{a["id"]}/status', {'status': 'D'}, d)
    assert s == 400 and r['error'] == 'RV-128'                    # (C to D: not without A)
    # the diary: all for the desk, who and when for VIEW
    s, r = call(env, f'agenda?from={day}&to={day}&resource_id={place["doc"]}', token=d)
    assert s == 200 and len(r['rows']) == 2 and r['rows'][0]['phone'] == '6900000999'
    s, r = call(env, f'agenda?from={day}&to={day}&resource_id={place["doc"]}', token=tok['tst_vw'])
    assert s == 200 and len(r['rows']) == 2 and 'phone' not in r['rows'][0] and 'note' not in r['rows'][0]
    assert call(env, f'agenda?from={day}&to=2099-12-31', token=d)[0] == 400
    assert call(env, 'slots?resource_id=1', token=tok['tst_vw'])[0] == 403


def test_a_payment(env, tok, place):
    # paid once when arrived (the price of the service unless said), for VIEW only what and how much (no client);
    # cancelled with a reason: in the days of its cancel too, and then paid again
    d = tok['tst_desk']
    c = new_client(env, tok, 'Ζήτα')
    day = MON.isoformat()
    s, a = call(env, 'appts', {'client_id': c['id'], 'resource_id': place['doc'], 'service_id': place['svc'],
                               'starts_at': day + 'T12:00'}, d)
    assert s == 200 and a['payment_id'] is None
    s, r = call(env, f'appts/{a["id"]}/pay', {}, d)
    assert s == 400 and r['error'] == 'RV-170'                    # (not arrived)
    call(env, f'appts/{a["id"]}/status', {'status': 'A'}, d)
    s, r = call(env, f'appts/{a["id"]}/pay', {'method': 'CARD'}, d)
    assert s == 200 and r['paid'] == r['price'] and r['paid_method'] == 'CARD' and r['payment_id']
    s, r2 = call(env, f'appts/{a["id"]}/pay', {'amount': 10}, d)
    assert s == 400 and r2['error'] == 'RV-171'
    s, r2 = call(env, f'appts/{a["id"]}/status', {'status': 'B'}, d)
    assert s == 400 and r2['error'] == 'RV-175'                   # (paid: not back)
    assert call(env, f'appts/{a["id"]}/pay', {}, tok['tst_vw'])[0] == 403
    s, p = call(env, f'payments?from={day}&to={day}', token=tok['tst_vw'])
    assert s == 200
    s, p = call(env, 'payments', token=tok['tst_vw'])            # (paid today, for an appointment of then)
    mine = [x for x in p['rows'] if x['appt_id'] == a['id']]
    assert len(mine) == 1 and mine[0]['status'] == 'P' and mine[0]['amount'] == r['price'] and mine[0]['method'] == 'CARD'
    assert 'last_name' not in mine[0] and 'client_id' not in mine[0] and mine[0]['service_name']
    s, r2 = call(env, f'payments/{r["payment_id"]}/cancel', {}, d)
    assert s == 400 and r2['error'] == 'RV-174'                   # (its reason)
    s, r2 = call(env, f'payments/{r["payment_id"]}/cancel', {'reason': 'λάθος ποσό'}, d)
    assert s == 200 and r2['payment_id'] is None
    s, p = call(env, 'payments', token=tok['tst_vw'])
    assert [x['status'] for x in p['rows'] if x['appt_id'] == a['id']] == ['C']
    s, r2 = call(env, f'appts/{a["id"]}/pay', {'amount': 35.5}, d)
    assert s == 200 and r2['paid'] == 35.5 and r2['paid_method'] == 'CASH'
    assert call(env, 'payments?from=2020-01-01&to=2099-12-31', token=d)[0] == 400


REMIND_SETTINGS = ('REMIND_ON', 'REMIND_HOUR', 'REMIND_TEXT', 'REMIND_CLINIC', 'REMIND_PHONE', 'SMS_URL', 'SMS_USER',
                   'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_USER', 'SMTP_FROM')


def test_reminders(env, tok, place):
    # the day before, to a client who agreed: one SMS (a mobile, +30) and one email, once, whichever replica runs;
    # again when moved to another time; a failure kept with its error; the settings only by ADMIN
    a, d = tok['tst_adm'], tok['tst_desk']
    cur = env['db'].cursor()
    cur.execute("select name, value from rv_setting where name in (%s)" % ','.join("'%s'" % n for n in REMIND_SETTINGS))
    before = dict(cur.fetchall())
    sms, smtp = FakeSms(), FakeSmtp()
    try:
        s, r = call(env, 'settings', {'REMIND_HOUR': '25'}, a)
        assert s == 400 and r['error'] == 'RV-191'
        assert call(env, 'settings', {'SMTP_SECURITY': 'TLS'}, a)[1]['error'] == 'RV-191'
        assert call(env, 'settings', {'REMIND_ON': 'Y'}, d)[0] == 403
        s, r = call(env, 'settings', {'REMIND_ON': 'Y', 'REMIND_HOUR': '0', 'REMIND_TEXT': '', 'REMIND_CLINIC': 'Ιατρείο (lab)',
                                      'REMIND_PHONE': '2100000000', 'SMS_URL': sms.url, 'SMS_USER': 'gw',
                                      'SMTP_HOST': '127.0.0.1', 'SMTP_PORT': str(smtp.port), 'SMTP_SECURITY': 'NONE',
                                      'SMTP_USER': 'mailer', 'SMTP_FROM': 'clinic@example.org'}, a)
        assert s == 200, r
        yes = new_client(env, tok, 'Ωμέγα', phone='69 1234 5678', email='omega@example.org', remind='Y')
        assert yes['remind'] == 'Y'
        no = new_client(env, tok, 'Ψι', phone='6911111111', email='psi@example.org')
        land = new_client(env, tok, 'Χι', phone='2101234567', remind='Y')     # (a landline: no SMS, no email)
        assert no['remind'] == 'N'
        assert call(env, f'clients/{no["id"]}', dict(no, remind='X'), d)[1]['error'] == 'RV-176'
        tomorrow = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
        ids = {}
        for c, t in ((yes, '07:00'), (no, '07:30'), (land, '08:00')):
            s, ap = call(env, 'appts', {'client_id': c['id'], 'resource_id': place['doc'], 'service_id': place['svc'],
                                        'starts_at': tomorrow + 'T' + t, 'force': True}, d)
            assert s == 200, ap
            ids[c['first_name']] = ap['id']
        assert call(env, 'reminders/run', {}, d)[0] == 403

        # two at once (the two replicas): each reminder once
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(2) as ex:
            got = [f.result() for f in [ex.submit(call, env, 'reminders/run', {}, a) for _ in range(2)]]
        assert all(g[0] == 200 for g in got), got
        assert sum(g[1]['sent'] for g in got) == 2 and sum(g[1]['failed'] for g in got) == 0
        assert len(sms.sent) == 1 and len(smtp.sent) == 1
        m = sms.sent[0]
        assert m['path'] == '/message' and m['phoneNumbers'] == ['+306912345678'] and m['auth'] == 'gw:sms-pw'
        assert 'Ιατρείο (lab)' in m['message'] and '07:00' in m['message'] and '2100000000' in m['message']
        e = smtp.sent[0]
        assert e['to'] == 'omega@example.org' and e['from'] == 'clinic@example.org' and e['auth'] == ('mailer', 'smtp-pw')
        assert '07:00' in e['subject'] and 'υπενθύμιση' in e['text']
        assert call(env, 'reminders/run', {}, a)[1]['sent'] == 0           # (sent already)
        s, ag = call(env, f'agenda?from={tomorrow}', token=d)
        mine = {x['id']: x for x in ag['rows']}
        assert mine[ids['Ωμέγα']]['reminded'] == 'EMAIL,SMS' and mine[ids['Ψι']]['reminded'] is None
        assert mine[ids['Χι']]['reminded'] is None

        # moved: told again, the new time; the phone fails: kept, with its error
        sms.status = 500
        s, ap = call(env, f'appts/{ids["Ωμέγα"]}/move', {'starts_at': tomorrow + 'T09:00', 'force': True}, d)
        assert s == 200 and ap['reminded'] is None
        r = call(env, 'reminders/run', {}, a)[1]
        assert r['sent'] == 1 and r['failed'] == 1 and '09:00' in smtp.sent[-1]['subject']
        s, rem = call(env, 'reminders', token=d)
        assert s == 200 and rem['on'] and rem['sms'] and rem['email'] and rem['sms_password'] and rem['smtp_password']
        rows = [x for x in rem['rows'] if x['appt_id'] == ids['Ωμέγα']]
        by = {x['channel']: x for x in rows}
        assert by['SMS']['status'] == 'F' and 'HTTP 500' in by['SMS']['error'] and by['EMAIL']['status'] == 'S'
        assert 'password' not in json.dumps(rem).replace('sms_password', '').replace('smtp_password', '')
        assert call(env, 'reminders/run', {}, a)[1]['failed'] == 0          # (not again at once: 10 minutes)

        # a try from the page of the settings
        sms.status = 202
        s, r = call(env, 'reminders/test', {'channel': 'SMS', 'to': '6900000001'}, a)
        assert s == 200 and sms.sent[-1]['phoneNumbers'] == ['+306900000001']
        assert call(env, 'reminders/test', {'channel': 'SMS', 'to': '2100000000'}, a)[0] == 400
        s, r = call(env, 'reminders/test', {'channel': 'EMAIL', 'to': 'desk@example.org'}, a)
        assert s == 200 and smtp.sent[-1]['to'] == 'desk@example.org'
        assert call(env, 'reminders/test', {'channel': 'SMS', 'to': '6900000001'}, d)[0] == 403
        call(env, 'settings', {'SMTP_PORT': '1'}, a)                        # (nobody there)
        s, r = call(env, 'reminders/test', {'channel': 'EMAIL', 'to': 'desk@example.org'}, a)
        assert s == 502 and r['error'] == 'not_sent'

        call(env, 'settings', {'REMIND_ON': 'N'}, a)                        # off: nothing
        call(env, f'appts/{ids["Ωμέγα"]}/move', {'starts_at': tomorrow + 'T10:00', 'force': True}, d)
        assert call(env, 'reminders/run', {}, a)[1] == {'sent': 0, 'failed': 0, 'skipped': 0}
    finally:
        sms.close()
        smtp.close()
        for n in REMIND_SETTINGS:
            if n in before:
                cur.execute("update rv_setting set value = :v where name = :n", v=before[n], n=n)
            else:
                cur.execute("delete from rv_setting where name = :n", n=n)
        env['db'].commit()


def test_setup(env, tok, place):
    a = tok['tst_adm']
    s, r = call(env, 'off', {'resource_id': place['doc'], 'from': '2099-06-08', 'to': '2099-06-08', 'reason': 'άδεια'}, a)
    assert s == 200
    off = r['id']
    s, slots = call(env, f'slots?resource_id={place["doc"]}&service_id={place["svc"]}&day=2099-06-08', token=a)
    assert s == 200 and slots == []
    assert call(env, f'off/{off}/drop', {}, a)[0] == 200
    s, r = call(env, 'setup', token=a)
    assert s == 200 and {'SLOT_MIN', 'MAX_FILE_MB'} <= {x['name'] for x in r['settings']}
    assert [h for h in r['hours'] if h['resource_id'] == place['doc']] == [
        {'resource_id': place['doc'], 'dow': 1, 'min_from': 540, 'min_to': 840}]
    assert call(env, f'resources/{place["doc"]}/hours', {'dow': 1}, a)[0] == 400
    s, r = call(env, 'users', {'username': 'tst_out', 'full_name': 'Νέος', 'role': 'VIEW', 'active': 'Y'}, a)
    assert s == 200
    assert 'tst_out' in [u['username'] for u in call(env, 'users', token=a)[1]]
    assert call(env, 'users', {'username': 'tst_out', 'role': 'BOSS'}, a)[0] == 400
    s, r = call(env, 'settings', {'SLOT_MIN': 'abc'}, a)
    assert s == 400 and r['error'] == 'RV-190'


def test_files(env, tok, place):
    doc = tok['tst_doc']
    c = new_client(env, tok, 'Ζήτα')
    data = os.urandom(5 * 1024 * 1024 + 123)
    assert call(env, f'clients/{c["id"]}/files', {'kind': 'US', 'file_name': 'a.mp4', 'mime': 'video/mp4', 'bytes': 9},
                tok['tst_desk'])[0] == 403
    s, r = call(env, f'clients/{c["id"]}/files', {'kind': 'PDF', 'file_name': 'a.mp4', 'mime': 'video/mp4', 'bytes': 9}, doc)
    assert s == 400 and r['error'] == 'RV-132'
    s, r = call(env, f'clients/{c["id"]}/files', {'kind': 'US', 'file_name': 'υπέρηχος 1.mp4', 'mime': 'video/mp4',
                                                  'bytes': len(data), 'taken_on': PAST, 'note': 'κοιλιά'}, doc)
    assert s == 200, r
    f = r['id']
    k = 2 * 1024 * 1024
    for off in range(0, len(data), k):
        s, r = call(env, f'files/{f}/chunk?offset={off}', token=doc, raw=data[off:off + k])
        assert s == 200 and r['bytes'] == min(len(data), off + k), r
    s, r = call(env, f'files/{f}/chunk?offset={k}', token=doc, raw=data[k:2 * k])
    assert s == 200 and r['bytes'] == len(data)                   # (a piece sent twice: not written twice)
    s, r = call(env, f'files/{f}/chunk?offset={len(data) + 5}', token=doc, raw=b'x')
    assert s == 409
    s, r = call(env, f'files/{f}/done', {}, doc)
    assert s == 200 and r['sha256'] == hashlib.sha256(data).hexdigest() and r['bytes'] == len(data) and r['status'] == 'R'
    assert call(env, f'files/{f}/chunk?offset={len(data)}', token=doc, raw=b'x')[0] == 404
    # seen with a ticket: whole, a part (a video played from the middle), never without it
    s, t = call(env, f'files/{f}/ticket', {}, doc)
    assert s == 200 and t['url'].startswith(f'/api/files/{f}/content?t=')
    with urllib.request.urlopen(env['base'] + t['url'], timeout=60) as r:
        assert r.status == 200 and r.read() == data and r.headers['Content-Type'] == 'video/mp4'
        assert r.headers['Accept-Ranges'] == 'bytes' and 'inline' in r.headers['Content-Disposition']
    req = urllib.request.Request(env['base'] + t['url'], headers={'Range': 'bytes=1000-1999'})
    with urllib.request.urlopen(req, timeout=60) as r:
        assert r.status == 206 and r.read() == data[1000:2000]
        assert r.headers['Content-Range'] == f'bytes 1000-1999/{len(data)}'
    req = urllib.request.Request(env['base'] + t['url'], headers={'Range': 'bytes=-10'})
    with urllib.request.urlopen(req, timeout=60) as r:
        assert r.status == 206 and r.read() == data[-10:]
    req = urllib.request.Request(env['base'] + t['url'], headers={'Range': f'bytes={len(data)}-'})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=60)
    assert e.value.code == 416
    for bad in (f'/api/files/{f}/content', f'/api/files/{f}/content?t=nope', f'/api/files/{f + 1}/content?t=' + t['url'].split('t=')[1]):
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(env['base'] + bad, timeout=60)
        assert e.value.code in (403, 404), bad
    assert call(env, f'files/{f}/ticket', {}, tok['tst_desk'])[0] == 403
    # an HTML file: never shown in the page, downloaded
    html = b'<script>alert(1)</script>'
    s, r = call(env, f'clients/{c["id"]}/files', {'kind': 'OTHER', 'file_name': 'x.html', 'mime': 'text/html', 'bytes': len(html)}, doc)
    h = r['id']
    assert call(env, f'files/{h}/chunk?offset=0', token=doc, raw=html)[0] == 200
    assert call(env, f'files/{h}/done', {}, doc)[0] == 200
    u = call(env, f'files/{h}/ticket', {}, doc)[1]['url']
    with urllib.request.urlopen(env['base'] + u, timeout=60) as r:
        assert r.headers['Content-Type'] == 'application/octet-stream' and r.headers['Content-Disposition'].startswith('attachment')
        assert r.headers['X-Content-Type-Options'] == 'nosniff' and 'sandbox' in r.headers['Content-Security-Policy']
    # the card of the doctor; hidden; who did what
    s, card = call(env, f'clients/{c["id"]}', token=doc)
    assert [x['id'] for x in card['files']] == [h, f] or {x['id'] for x in card['files']} == {f, h}
    assert call(env, f'files/{f}/note', {'taken_on': PAST, 'note': 'νέα'}, doc)[0] == 200
    assert call(env, f'files/{h}/hide', {'reason': 'λάθος πελάτης'}, doc)[0] == 200
    s, card = call(env, f'clients/{c["id"]}', token=tok['tst_adm'])
    hid = [x for x in card['files'] if x['id'] == h][0]
    assert hid['status'] == 'H' and hid['hide_reason'] == 'λάθος πελάτης'
    acts = {(x['username'], x['action'], x['ref_id']) for x in card['access']}
    assert {('tst_doc', 'ADD', f), ('tst_doc', 'GET', f), ('tst_doc', 'HIDE', h)} <= acts
    gets = [x for x in card['access'] if x['action'] == 'GET' and x['ref_id'] == f]
    assert len(gets) == 1                                         # (once: not for each part of the video)


def png(w, h, spot=None):
    """a PNG of w x h (a gradient), without a library; spot (x0, y0, x1, y1, as parts 0..1): a white box there"""
    def px(x, y):
        if spot and spot[0] * w <= x < spot[2] * w and spot[1] * h <= y < spot[3] * h:
            return b'\xff\xff\xff'
        return bytes((x * 255 // w, y * 255 // h, 128))
    raw = b''.join(b'\0' + b''.join(px(x, y) for x in range(w)) for y in range(h))

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))


def upload(env, token, client, data, **kw):
    s, r = call(env, f'clients/{client}/files', dict(kw, bytes=len(data)), token)
    assert s == 200, r
    assert call(env, f'files/{r["id"]}/chunk?offset=0', token=token, raw=data)[0] == 200
    s, r = call(env, f'files/{r["id"]}/done', {}, token)
    assert s == 200, r
    return r


def test_previews_and_comments(env, tok):
    doc = tok['tst_doc']
    c = new_client(env, tok, 'Θήτα')
    x = upload(env, doc, c['id'], png(1200, 800), kind='XRAY', file_name='θώρακας.png', mime='image/png', taken_on=PAST)
    p = upload(env, doc, c['id'], b'%PDF-1.4 lab', kind='PDF', file_name='εξέταση.pdf', mime='application/pdf')
    assert x['has_thumb'] == 'Y' and p['has_thumb'] == 'N'
    # the previews: a ticket each, a JPEG of 320 px; seen with the card (VIEW), not logged as GET
    s, urls = call(env, f'clients/{c["id"]}/thumbs', {}, doc)
    assert s == 200 and list(urls) == [str(x['id'])]
    with urllib.request.urlopen(env['base'] + urls[str(x['id'])], timeout=30) as r:
        jpg = r.read()
        assert r.headers['Content-Type'] == 'image/jpeg' and jpg[:2] == b'\xff\xd8'
        assert struct.unpack('>HH', jpg[jpg.index(b'\xff\xc0') + 5:][:4]) == (213, 320)      # (height, width)
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(env['base'] + f'/api/files/{x["id"]}/thumb?t=nope', timeout=30)
    assert e.value.code == 403
    assert call(env, f'clients/{c["id"]}/thumbs', {}, tok['tst_desk'])[0] == 403
    # the comments of an exam: who, when; removed by their writer only
    s, r = call(env, f'files/{x["id"]}/comments', {'body': '  Χωρίς ευρήματα.  '}, doc)
    assert s == 200 and [(m['body'], m['created_by']) for m in r] == [('Χωρίς ευρήματα.', 'tst_doc')]
    first = r[0]['id']
    s, r = call(env, f'files/{x["id"]}/comments', {'body': 'Σύγκριση με την προηγούμενη: ίδια.'}, tok['tst_adm'])
    assert s == 200 and len(r) == 2
    assert call(env, f'files/{x["id"]}/comments', {'body': ' '}, doc)[1]['error'] == 'RV-151'
    assert call(env, f'files/{x["id"]}/comments', {'body': 'x'}, tok['tst_desk'])[0] == 403
    s, r = call(env, f'comments/{first}/drop', {}, tok['tst_adm'])
    assert s == 400 and r['error'] == 'RV-152'                    # (not his)
    s, r = call(env, f'comments/{first}/drop', {}, doc)
    assert s == 200 and [m['created_by'] for m in r] == ['tst_adm']
    assert call(env, 'comments/999999999/drop', {}, doc)[0] == 404
    s, card = call(env, f'clients/{c["id"]}', token=doc)
    f = {y['id']: y for y in card['files']}
    assert f[x['id']]['comments'] == 1 and f[p['id']]['comments'] == 0
    assert [m['file_id'] for m in card['comments']] == [x['id']]
    s, card = call(env, f'clients/{c["id"]}', token=tok['tst_adm'])
    assert not [a for a in card['access'] if a['action'] == 'GET']                  # (the previews: not GET)


def test_medication(env, tok):
    doc = tok['tst_doc']
    c = new_client(env, tok, 'Ιώτα')
    today = datetime.date.today()
    s, r = call(env, f'clients/{c["id"]}/meds', {'drug': 'Amoxil', 'dose': '500 mg', 'how': '1x3 για 7 ημέρες',
                'start_on': today.isoformat(), 'end_on': (today + datetime.timedelta(6)).isoformat()}, doc)
    assert s == 200 and [(m['drug'], m['state']) for m in r['meds']] == [('Amoxil', 'A')] and r['allergies'] is None
    amox = r['meds'][0]['id']
    s, r = call(env, f'clients/{c["id"]}/meds', {'drug': 'Lipitor', 'dose': '10 mg', 'how': 'το βράδυ'}, doc)
    assert s == 200 and len(r['meds']) == 2
    assert call(env, f'clients/{c["id"]}/meds', {'drug': ' '}, doc)[1]['error'] == 'RV-161'
    assert call(env, f'clients/{c["id"]}/meds', {'drug': 'x'}, tok['tst_desk'])[0] == 403
    assert call(env, f'meds/{amox}/stop', {'reason': ' '}, doc)[1]['error'] == 'RV-164'
    s, r = call(env, f'meds/{amox}/stop', {'reason': 'εξάνθημα'}, doc)
    assert s == 200 and [(m['drug'], m['state']) for m in r['meds']] == [('Lipitor', 'A'), ('Amoxil', 'S')]
    assert call(env, f'meds/{amox}/stop', {'reason': 'ξανά'}, doc)[1]['error'] == 'RV-163'
    assert call(env, 'meds/999999999/stop', {'reason': 'x'}, doc)[0] == 404
    s, r = call(env, f'clients/{c["id"]}/allergies', {'allergies': 'Πενικιλίνη'}, doc)
    assert s == 200 and r['allergies'] == 'Πενικιλίνη'
    assert call(env, f'clients/{c["id"]}/allergies', {'allergies': 'x'}, tok['tst_desk'])[0] == 403
    s, card = call(env, f'clients/{c["id"]}', token=doc)
    assert card['allergies'] == 'Πενικιλίνη' and [m['stop_reason'] for m in card['meds']] == [None, 'εξάνθημα']
    s, card = call(env, f'clients/{c["id"]}', token=tok['tst_desk'])
    assert 'meds' not in card and 'allergies' not in card


def test_health_and_the_pages(env):
    with urllib.request.urlopen(env['base'] + '/api/health', timeout=10) as r:
        assert json.loads(r.read()) == {'ok': True}
    with urllib.request.urlopen(env['base'] + '/web/', timeout=10) as r:
        page = r.read().decode()
        assert 'app.js' in page and "default-src 'self'" in r.headers['Content-Security-Policy']
    with urllib.request.urlopen(env['base'] + '/web/app.js', timeout=10) as r:
        assert 'rv.session' in r.read().decode()
