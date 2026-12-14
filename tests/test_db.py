"""test_db.py -- the appointments (db/INSTALL.sql demo) in a live database:

    RV_DSN=rv/<password>@localhost:1521/FREEPDB1 python3 -m pytest -q tests

Each test works in its own transaction and rolls it back: the database stays as it was. Without RV_DSN (or
oracledb) the tests are skipped. The dates of the tests: the year 2099, where the demo has nothing.
"""
import datetime
import hashlib
import os
import re

import pytest

oracledb = pytest.importorskip('oracledb')

DSN = os.environ.get('RV_DSN')
pytestmark = pytest.mark.skipif(not DSN, reason='RV_DSN not set (user/password@host:port/service)')

MON = datetime.date(2099, 3, 2)          # a Monday
assert MON.isoweekday() == 1


def at(day, h, m=0):
    return datetime.datetime(day.year, day.month, day.day, h, m)


@pytest.fixture(scope='module')
def conn():
    user, rest = DSN.split('/', 1)
    pw, where = rest.rsplit('@', 1)
    c = oracledb.connect(user=user, password=pw, dsn=where)
    yield c
    c.rollback()
    c.close()


@pytest.fixture
def cur(conn):
    c = conn.cursor()
    yield c
    conn.rollback()


def fn(cur, name, rtype, *args, **kw):
    return cur.callfunc('rv_core.' + name, rtype, list(args), kw)


def proc(cur, name, *args, **kw):
    cur.callproc('rv_core.' + name, list(args), kw)


def err(cur, code, call, *args, **kw):
    with pytest.raises(oracledb.DatabaseError) as e:
        call(cur, *args, **kw)
    assert code in str(e.value), str(e.value)
    return str(e.value)


@pytest.fixture
def setup(cur):
    """a doctor working Monday 9:00-14:00 and 17:00-20:00, a room Monday 9:00-15:00, a service of 30', two clients"""
    doc = fn(cur, 'set_resource', int, None, 'Ιατρός Τεστ (lab)', 'D')
    room = fn(cur, 'set_resource', int, None, 'Αίθουσα Τεστ (lab)', 'R')
    proc(cur, 'add_hours', doc, 1, 540, 840)
    proc(cur, 'add_hours', doc, 1, 1020, 1200)
    proc(cur, 'add_hours', room, 1, 540, 900)
    svc = fn(cur, 'set_service', int, None, 'Τεστ 30 (lab)', 30, 50)
    c1 = fn(cur, 'add_client', int, 'Τεστόπουλος (lab)', 'Άλφα', '6900000101')
    c2 = fn(cur, 'add_client', int, 'Τεστάκη (lab)', 'Βήτα')
    return dict(doc=doc, room=room, svc=svc, c1=c1, c2=c2)


def book(cur, s, client, when, resource=None, **kw):
    return fn(cur, 'book', int, s[client], s[resource or 'doc'], s['svc'], when, **kw)


def test_installed(cur):
    cur.execute("select count(*) from user_objects where status <> 'VALID'")
    assert cur.fetchone()[0] == 0
    cur.execute("select count(*) from user_tables where table_name like 'RV\\_%' escape '\\'")
    assert cur.fetchone()[0] == 16
    cur.execute("select securefile from user_lobs where table_name = 'RV_FILE' and column_name = 'CONTENT'")
    assert cur.fetchone()[0] == 'YES'
    cur.execute("select name, value from rv_setting order by name")
    assert dict(cur.fetchall()) == {'MAX_FILE_MB': '2048', 'SLOT_MIN': '15', 'UPLOAD_HOURS': '24', 'REMIND_ON': 'N',
                                    'REMIND_HOUR': '18', 'SMTP_PORT': '587', 'SMTP_SECURITY': 'STARTTLS'}


def test_demo(cur):
    cur.execute("select count(*) from rv_client where last_name like '%(lab)'")
    assert cur.fetchone()[0] >= 6
    cur.execute("select count(*) from rv_client where amka is not null and rv_core.amka_ok(amka) = 'N'")
    assert cur.fetchone()[0] == 0
    cur.execute("select f.bytes, f.sha256, f.content from rv_file f where f.file_name = 'exetaseis-aimatos-lab.pdf'")
    n, sha, lob = cur.fetchone()
    data = lob.read()
    assert data.startswith(b'%PDF-1.4') and len(data) == n and hashlib.sha256(data).hexdigest() == sha


@pytest.mark.parametrize('amka,ok', [('01018000008', 'Y'), ('01018000007', 'N'), ('0101800000', 'N'),
                                      ('0101800000a', 'N'), (None, 'N'), ('00000000000', 'Y')])
def test_amka(cur, amka, ok):
    assert fn(cur, 'amka_ok', str, amka) == ok


def test_clients(cur, setup):
    err(cur, 'RV-101', fn, 'add_client', int, ' ', 'Χ')
    err(cur, 'RV-102', fn, 'add_client', int, 'Α (lab)', 'Β', p_amka='01018000007')
    err(cur, 'RV-104', fn, 'add_client', int, 'Α (lab)', 'Β', p_email='όχι-email')
    err(cur, 'RV-105', fn, 'add_client', int, 'Α (lab)', 'Β', p_phone='69-00')
    err(cur, 'RV-106', fn, 'add_client', int, 'Α (lab)', 'Β', p_birth_date=datetime.date(2999, 1, 1))
    c = fn(cur, 'add_client', int, ' Α (lab) ', 'Β', '+30 6900000102', 'A@Lab.Example', datetime.date(1990, 1, 2),
           '11111111115')
    cur.execute('select last_name, phone, email, amka, created_by from rv_client where id = :1', [c])
    assert cur.fetchone() == ('Α (lab)', '+30 6900000102', 'a@lab.example', '11111111115', cur.connection.username.upper())
    err(cur, 'RV-103', fn, 'add_client', int, 'Γ (lab)', 'Δ', p_amka='11111111115')
    proc(cur, 'set_client', c, 'Α (lab)', 'Ββ', None, None, None, None, 'σημείωση')
    cur.execute('select first_name, amka, note, changed_by from rv_client where id = :1', [c])
    assert cur.fetchone()[:3] == ('Ββ', None, 'σημείωση')
    err(cur, 'RV-107', proc, 'set_client', -1, 'Α', 'Β', None, None, None, None, None)
    proc(cur, 'set_client_active', c, 'N')
    err(cur, 'RV-109', book, setup | {'x': c}, 'x', at(MON, 10))


def test_resources_services_hours(cur, setup):
    err(cur, 'RV-112', fn, 'set_resource', int, None, 'Ιατρός Τεστ (lab)')
    err(cur, 'RV-110', fn, 'set_resource', int, None, 'Χ (lab)', 'Z')
    err(cur, 'RV-110', fn, 'set_resource', int, None, 'Χ (lab)', 'D', None, 'red')
    err(cur, 'RV-113', fn, 'set_service', int, None, 'Χ (lab)', 3)
    err(cur, 'RV-113', fn, 'set_service', int, None, 'Χ (lab)', 30, -1)
    assert fn(cur, 'set_service', int, setup['svc'], 'Τεστ 40 (lab)', 40) == setup['svc']
    err(cur, 'RV-114', proc, 'add_hours', setup['doc'], 8, 540, 600)
    err(cur, 'RV-114', proc, 'add_hours', setup['doc'], 2, 600, 540)
    err(cur, 'RV-115', proc, 'add_hours', setup['doc'], 1, 800, 1100)
    proc(cur, 'add_hours', setup['doc'], 1, 840, 900)            # touching is not over
    proc(cur, 'clear_hours', setup['doc'], 1)
    cur.execute('select count(*) from rv_hours where resource_id = :1', [setup['doc']])
    assert cur.fetchone()[0] == 0


def test_book_in_the_hours(cur, setup):
    a = book(cur, setup, 'c1', at(MON, 9, 30, ))
    cur.execute('select starts_at, ends_at, status, created_by from rv_appt where id = :1', [a])
    s, e, st, by = cur.fetchone()
    assert (s, e, st) == (at(MON, 9, 30), at(MON, 10), 'B') and by
    book(cur, setup, 'c2', at(MON, 13, 30))                      # to 14:00: the end of the hours
    err(cur, 'RV-121', book, setup, 'c2', at(MON, 13, 45))       # to 14:15
    err(cur, 'RV-121', book, setup, 'c2', at(MON, 8, 45))
    err(cur, 'RV-121', book, setup, 'c2', at(MON, 15))           # between the two parts of the day
    err(cur, 'RV-121', book, setup, 'c2', at(MON + datetime.timedelta(1), 10))   # Tuesday: no hours
    book(cur, setup, 'c2', at(MON, 17))
    # outside the hours with p_force (an urgent one)
    book(cur, setup, 'c2', at(MON, 21), p_force='Y')
    err(cur, 'RV-125', book, setup, 'c2', datetime.datetime(2001, 1, 1, 10))
    err(cur, 'RV-126', book, setup, 'c2', None)


def test_no_overlap(cur, setup):
    book(cur, setup, 'c1', at(MON, 10))
    msg = err(cur, 'RV-123', book, setup, 'c2', at(MON, 10, 15))
    assert re.search('ήδη ραντεβού', msg)
    book(cur, setup, 'c2', at(MON, 10, 30))                      # right after: fine
    err(cur, 'RV-124', book, setup, 'c1', at(MON, 10, 15), 'room')   # the client: elsewhere at that time
    book(cur, setup, 'c2', at(MON, 11), 'room')                  # another resource, another time
    # even with p_force: never two at once
    err(cur, 'RV-123', book, setup, 'c2', at(MON, 10, 15), p_force='Y')


def test_days_off(cur, setup):
    off = fn(cur, 'add_off', int, setup['doc'], MON, MON, 'συνέδριο')
    err(cur, 'RV-122', book, setup, 'c1', at(MON, 10))
    book(cur, setup, 'c1', at(MON, 10), 'room')                  # the room works
    proc(cur, 'drop_off', off)
    book(cur, setup, 'c2', at(MON, 10))
    fn(cur, 'add_off', int, None, MON, MON, 'αργία')               # of all
    err(cur, 'RV-122', book, setup, 'c1', at(MON, 12), 'room')
    err(cur, 'RV-116', fn, 'add_off', int, None, MON, MON - datetime.timedelta(1))
    assert fn(cur, 'is_open', str, setup['room'], at(MON, 12), at(MON, 12, 30)) == 'N'


def test_move_and_status(cur, setup):
    a = book(cur, setup, 'c1', at(MON, 10))
    b = book(cur, setup, 'c2', at(MON, 11))
    proc(cur, 'set_status', a, 'C')
    err(cur, 'RV-123', proc, 'move', a, at(MON, 11, 15))
    proc(cur, 'move', a, at(MON, 12))
    cur.execute('select starts_at, ends_at, status from rv_appt where id = :1', [a])
    assert cur.fetchone() == (at(MON, 12), at(MON, 12, 30), 'B')   # moved: to be confirmed again
    proc(cur, 'move', a, at(MON, 12, 15))                        # over itself: fine
    proc(cur, 'move', a, at(MON, 9), setup['room'])
    cur.execute('select resource_id from rv_appt where id = :1', [a])
    assert cur.fetchone()[0] == setup['room']
    err(cur, 'RV-129', proc, 'set_status', b, 'X')
    proc(cur, 'set_status', b, 'X', 'δεν μπορεί')
    book(cur, setup, 'c1', at(MON, 11))                          # its time free again
    err(cur, 'RV-128', proc, 'set_status', b, 'C')
    err(cur, 'RV-128', proc, 'move', b, at(MON, 13))
    proc(cur, 'set_status', a, 'A')
    err(cur, 'RV-128', proc, 'move', a, at(MON, 13))
    proc(cur, 'set_status', a, 'D')
    err(cur, 'RV-128', proc, 'set_status', a, 'B')
    err(cur, 'RV-127', proc, 'set_status', -1, 'C')
    proc(cur, 'set_note', a, 'όλα καλά')


def test_missed_frees_the_time(cur, setup):
    a = book(cur, setup, 'c1', at(MON, 10))
    proc(cur, 'set_status', a, 'N')
    book(cur, setup, 'c2', at(MON, 10))


def test_free_slots(cur, setup):
    def slots():
        cur.execute('select starts_at from table(rv_core.free_slots(:1, :2, :3)) order by 1',
                    [setup['doc'], MON, setup['svc']])
        return [r[0].strftime('%H:%M') for r in cur.fetchall()]
    s = slots()
    assert s[0] == '09:00' and s[-1] == '19:30' and '13:30' in s and '13:45' not in s and '14:00' not in s
    assert len(s) == 19 + 11                                     # 9:00..13:30 by 15', 17:00..19:30
    book(cur, setup, 'c1', at(MON, 10))
    s2 = slots()
    assert '09:45' not in s2 and '10:00' not in s2 and '10:15' not in s2 and '09:30' in s2 and '10:30' in s2
    proc(cur, 'set_setting', 'SLOT_MIN', '30')
    assert slots()[:3] == ['09:00', '09:30', '10:30']
    err(cur, 'RV-190', proc, 'set_setting', 'SLOT_MIN', '0')
    fn(cur, 'add_off', int, setup['doc'], MON, MON)
    assert slots() == []


def new_file(cur, s, kind='PDF', mime='application/pdf', **kw):
    return fn(cur, 'new_file', int, s['c1'], kind, 'test.' + mime.split('/')[1], mime, **kw)


def write(cur, fid, data):
    cur.execute('select content from rv_file where id = :1 for update', [fid])
    lob = cur.fetchone()[0]
    step = 1 << 20
    for off in range(0, len(data), step):
        lob.write(data[off:off + step], off + 1)


def test_files(cur, setup):
    err(cur, 'RV-132', new_file, setup, 'XRAY', 'application/pdf')
    err(cur, 'RV-132', new_file, setup, 'PDF', 'image/png')
    err(cur, 'RV-132', new_file, setup, 'US', 'application/pdf')
    new_file(cur, setup, 'US', 'video/mp4')
    new_file(cur, setup, 'XRAY', 'application/dicom')
    new_file(cur, setup, 'OTHER', 'text/plain')
    other = book(cur, setup, 'c2', at(MON, 10))
    err(cur, 'RV-131', new_file, setup, p_appt_id=other)
    err(cur, 'RV-136', new_file, setup, p_taken_on=datetime.date(2999, 1, 1))
    mine = book(cur, setup, 'c1', at(MON, 11))
    f = new_file(cur, setup, 'US', 'video/mp4', p_appt_id=mine, p_taken_on=datetime.date(2020, 5, 1))
    data = os.urandom(5 * (1 << 20) + 123)                       # 5 MB and a bit: in pieces of 1 MB
    write(cur, f, data)
    err(cur, 'RV-135', proc, 'file_ready', f, len(data) - 1, hashlib.sha256(data).hexdigest())
    err(cur, 'RV-135', proc, 'file_ready', f, len(data), 'xyz')
    proc(cur, 'set_setting', 'MAX_FILE_MB', '4')
    err(cur, 'RV-137', proc, 'file_ready', f, len(data), hashlib.sha256(data).hexdigest())
    proc(cur, 'set_setting', 'MAX_FILE_MB', '2048')
    proc(cur, 'file_ready', f, len(data), hashlib.sha256(data).hexdigest().upper())
    err(cur, 'RV-134', proc, 'file_ready', f, len(data), hashlib.sha256(data).hexdigest())
    cur.execute('select f.content, f.sha256, v.files from rv_file f, rv_agenda v where f.id = :1 and v.id = :2',
                [f, mine])
    lob, sha, files = cur.fetchone()
    assert lob.read() == data and sha == hashlib.sha256(data).hexdigest() and files == 1
    err(cur, 'RV-138', proc, 'hide_file', f, ' ')
    proc(cur, 'hide_file', f, 'λάθος πελάτης')
    cur.execute('select status, hide_reason from rv_client_files where id = :1', [f])
    assert cur.fetchone() == ('H', 'λάθος πελάτης')
    err(cur, 'RV-133', proc, 'hide_file', f, 'ξανά')
    proc(cur, 'set_file_note', f, datetime.date(2020, 5, 2), 'νέα σημείωση')


def test_the_demo_files(cur):
    """INSTALL.sql demo: its files whole (their SHA-256), the images with a preview; each once"""
    cur.execute("""select f.file_name, f.kind, f.mime, f.bytes, f.sha256, f.content, f.thumb, f.status from rv_file f
                   join rv_client c on c.id = f.client_id where c.last_name like '%(lab)' and f.note like '%(demo)'""")
    rows = cur.fetchall()
    if not rows:
        pytest.skip('installed without demo')
    names = [r[0] for r in rows]
    assert len(names) == len(set(names)) and len(rows) >= 9
    assert {r[1] for r in rows} == {'XRAY', 'US', 'PDF'}
    for name, kind, mime, n, sha, content, thumb, status in rows:
        data = content.read()
        assert status == 'R' and len(data) == n and hashlib.sha256(data).hexdigest() == sha, name
        assert {'image/jpeg': data[:2] == b'\xff\xd8', 'application/pdf': data[:4] == b'%PDF',
                'video/mp4': data[4:8] == b'ftyp'}[mime], name
        if mime.startswith('image/') and name.endswith('-lab.jpg'):
            assert thumb is not None and thumb.read()[:2] == b'\xff\xd8', name
    cur.execute("select count(*) from rv_med m join rv_client c on c.id = m.client_id where m.drug like '%(demo)'")
    assert cur.fetchone()[0] == 5


def test_medication(cur, setup):
    today = datetime.date.today()
    err(cur, 'RV-160', fn, 'add_med', int, -1, 'Depon', None, None, today)
    err(cur, 'RV-161', fn, 'add_med', int, setup['c1'], ' ', '500 mg', None, today)
    err(cur, 'RV-162', fn, 'add_med', int, setup['c1'], 'Depon', None, None, today, p_end_on=today - datetime.timedelta(1))
    other = book(cur, setup, 'c2', at(MON, 10))
    err(cur, 'RV-131', fn, 'add_med', int, setup['c1'], 'Depon', None, None, today, p_appt_id=other)
    mine = book(cur, setup, 'c1', at(MON, 11))
    cur.execute("begin dbms_session.set_identifier('maria'); end;")
    try:
        a = fn(cur, 'add_med', int, setup['c1'], ' Amoxil ', '500 mg', '1x3 για 7 ημέρες', today,
               p_end_on=today + datetime.timedelta(6), p_appt_id=mine)
        b = fn(cur, 'add_med', int, setup['c1'], 'Ponstan', '500 mg', 'όταν πονά', today - datetime.timedelta(30),
               p_end_on=today - datetime.timedelta(20))
        c = fn(cur, 'add_med', int, setup['c1'], 'Lipitor', '10 mg', '1 το βράδυ', None)
        err(cur, 'RV-164', proc, 'stop_med', c, ' ')
        err(cur, 'RV-162', proc, 'stop_med', c, 'λάθος', p_on=today - datetime.timedelta(1))
        proc(cur, 'stop_med', c, 'μυαλγίες')
        err(cur, 'RV-163', proc, 'stop_med', c, 'ξανά')
        err(cur, 'RV-163', proc, 'stop_med', -1, 'καμία')
        proc(cur, 'set_allergies', setup['c1'], ' Πενικιλίνη ')
        err(cur, 'RV-160', proc, 'set_allergies', -1, 'x')
    finally:
        cur.execute("begin dbms_session.clear_identifier; end;")
    cur.execute('select id, drug, state, created_by, stopped_by, stop_reason from rv_client_meds where client_id = :1 order by id',
                [setup['c1']])
    assert cur.fetchall() == [(a, 'Amoxil', 'A', 'maria', None, None), (b, 'Ponstan', 'E', 'maria', None, None),
                              (c, 'Lipitor', 'S', 'maria', 'maria', 'μυαλγίες')]
    cur.execute('select allergies from rv_client where id = :1', [setup['c1']])
    assert cur.fetchone()[0] == 'Πενικιλίνη'


def test_comments(cur, setup):
    f = new_file(cur, setup, 'PDF', 'application/pdf')
    err(cur, 'RV-133', fn, 'add_comment', int, f, 'όχι ακόμα')         # (not ready yet)
    write(cur, f, b'%PDF-1.4 test')
    proc(cur, 'file_ready', f, 13, hashlib.sha256(b'%PDF-1.4 test').hexdigest())
    err(cur, 'RV-151', fn, 'add_comment', int, f, '  ')
    err(cur, 'RV-151', fn, 'add_comment', int, f, 'x' * 2001)
    cur.execute("begin dbms_session.set_identifier('maria'); end;")
    try:
        c1 = fn(cur, 'add_comment', int, f, ' Φυσιολογικά ευρήματα ')
        c2 = fn(cur, 'add_comment', int, f, 'Επανάληψη σε 6 μήνες')
        cur.execute("begin dbms_session.set_identifier('nikos'); end;")
        err(cur, 'RV-152', proc, 'drop_comment', c1)             # (not his)
        cur.execute("begin dbms_session.set_identifier('maria'); end;")
        proc(cur, 'drop_comment', c2)
        err(cur, 'RV-152', proc, 'drop_comment', c2)
    finally:
        cur.execute("begin dbms_session.clear_identifier; end;")
    cur.execute('select body, created_by from rv_comment where file_id = :1 and dropped_at is null', [f])
    assert cur.fetchall() == [('Φυσιολογικά ευρήματα', 'maria')]
    cur.execute('select comments, has_thumb from rv_client_files where id = :1', [f])
    assert cur.fetchone() == (1, 'N')


def test_uploads_left_half_way(cur, setup):
    f = new_file(cur, setup)
    cur.execute('select count(*) from rv_client_files where id = :1', [f])
    assert cur.fetchone()[0] == 0                                # not shown while uploading
    cur.execute("update rv_file set created_at = sysdate - 2 where id = :1", [f])
    assert fn(cur, 'purge_uploads', int) >= 1
    cur.execute('select count(*) from rv_file where id = :1', [f])
    assert cur.fetchone()[0] == 0


def test_who_looked(cur, setup):
    f = new_file(cur, setup)
    cur.execute("begin dbms_session.set_identifier('maria'); end;")
    try:
        proc(cur, 'seen', 'CLIENT', setup['c1'], 'VIEW')
        proc(cur, 'seen', 'FILE', f, 'GET')
        a = book(cur, setup, 'c1', at(MON, 10))
        cur.execute('select created_by from rv_appt where id = :1', [a])
        assert cur.fetchone()[0] == 'maria'
    finally:
        cur.execute("begin dbms_session.clear_identifier; end;")
    cur.execute('select username, what, action, client_id from rv_access where client_id = :1 order by id', [setup['c1']])
    assert cur.fetchall() == [('maria', 'CLIENT', 'VIEW', setup['c1']), ('maria', 'FILE', 'GET', setup['c1'])]
    err(cur, 'RV-139', proc, 'seen', 'FILE', -1, 'GET')
    err(cur, 'RV-139', proc, 'seen', 'CLIENT', setup['c1'], 'EDIT')


def test_views(cur, setup):
    a = book(cur, setup, 'c1', at(MON, 10))
    b = book(cur, setup, 'c2', at(MON, 11))
    proc(cur, 'set_status', b, 'N')
    cur.execute('select appts, minutes, missed, cancelled from rv_day where day = :1 and resource_id = :2',
                [MON, setup['doc']])
    assert cur.fetchone() == (1, 30, 1, 0)
    cur.execute('select last_name, resource_name, service_name, minutes from rv_agenda where id = :1', [a])
    assert cur.fetchone() == ('Τεστόπουλος (lab)', 'Ιατρός Τεστ (lab)', 'Τεστ 30 (lab)', 30)
    cur.execute('select next_appt, visits from rv_client_last where client_id = :1', [setup['c1']])
    assert cur.fetchone() == (at(MON, 10), 0)


def test_users(cur):
    def setu(*a):
        cur.callproc('rv_auth.set_user', list(a))
    cur.execute("update rv_user set active = 'N' where role = 'ADMIN'")     # (rolled back at the end)
    with pytest.raises(oracledb.DatabaseError, match='RV-141'):
        setu('dr.test', 'Γιατρός (lab)', 'DOCTOR')                 # no active ADMIN would be left
    setu('admin.test', 'Διαχειριστής (lab)', 'ADMIN')
    setu('Dr.Test', 'Γιατρός (lab)', 'DOCTOR')
    setu('desk.test', 'Γραμματεία (lab)', 'DESK')
    with pytest.raises(oracledb.DatabaseError, match='RV-144'):
        setu('x.test', None, 'EDIT')
    with pytest.raises(oracledb.DatabaseError, match='RV-143'):
        setu('κακό όνομα', None, 'VIEW')
    with pytest.raises(oracledb.DatabaseError, match='RV-141'):
        setu('admin.test', 'Διαχειριστής (lab)', 'DOCTOR')         # the last ADMIN stays
    cur.execute("select role from rv_user where username = 'dr.test'")
    assert cur.fetchone()[0] == 'DOCTOR'
    role = cur.var(str)
    exp = cur.var(oracledb.DATETIME)
    cur.callproc('rv_auth.open_session', ['dr.test', 'a' * 64, 'pytest', role, exp])
    assert role.getvalue() == 'DOCTOR'
    user = cur.var(str)
    cur.callproc('rv_auth.check_session', ['a' * 64, user, role])
    assert (user.getvalue(), role.getvalue()) == ('dr.test', 'DOCTOR')
    with pytest.raises(oracledb.DatabaseError, match='RV-140'):
        cur.callproc('rv_auth.open_session', ['nobody', 'b' * 64, 'pytest', role, exp])
    setu('dr.test', 'Γιατρός (lab)', 'DOCTOR', 'N')                # out: his sessions closed
    with pytest.raises(oracledb.DatabaseError, match='RV-142'):
        cur.callproc('rv_auth.check_session', ['a' * 64, user, role])


def test_payments(cur, setup):
    a = book(cur, setup, 'c1', at(MON, 10))
    err(cur, 'RV-170', fn, 'pay', int, a)                        # booked: not yet
    proc(cur, 'set_status', a, 'A')
    err(cur, 'RV-173', fn, 'pay', int, a, None, 'CHEQUE')
    err(cur, 'RV-172', fn, 'pay', int, a, 0)
    p = fn(cur, 'pay', int, a)                                   # the price of its service: 50, cash
    cur.execute('select amount, method, cancelled_at from rv_payment where id = :1', [p])
    assert cur.fetchone() == (50, 'CASH', None)
    err(cur, 'RV-171', fn, 'pay', int, a, 20)
    err(cur, 'RV-175', proc, 'set_status', a, 'B')               # paid: only on to done
    proc(cur, 'set_status', a, 'D')
    cur.execute('select payment_id, paid, paid_method from rv_agenda where id = :1', [a])
    assert cur.fetchone() == (p, 50, 'CASH')
    err(cur, 'RV-174', proc, 'cancel_payment', p, ' ')
    proc(cur, 'cancel_payment', p, 'λάθος')
    err(cur, 'RV-174', proc, 'cancel_payment', p, 'ξανά')
    cur.execute('select status, cancel_reason from rv_payments where id = :1', [p])
    assert cur.fetchone() == ('C', 'λάθος')
    q = fn(cur, 'pay', int, a, 42.5, 'card')
    cur.execute('select payment_id, paid, paid_method from rv_agenda where id = :1', [a])
    assert cur.fetchone() == (q, 42.5, 'CARD')
    # a service without a price: its amount said
    free = fn(cur, 'set_service', int, None, 'Χωρίς τιμή (lab)', 30)
    b = fn(cur, 'book', int, setup['c2'], setup['doc'], free, at(MON, 11))
    proc(cur, 'set_status', b, 'A')
    err(cur, 'RV-172', fn, 'pay', int, b)
    fn(cur, 'pay', int, b, 15)


def test_reminders_taken_once(cur, setup):
    # who agreed; tomorrow, from REMIND_HOUR; taken once (the other replica: null); moved: again; failed: again after
    # 10 minutes, at most 3 times
    err(cur, 'RV-176', proc, 'set_client_remind', setup['c1'], 'X')
    proc(cur, 'set_client_remind', setup['c1'], 'Y')
    proc(cur, 'set_setting', 'REMIND_HOUR', '0')
    err(cur, 'RV-191', proc, 'set_setting', 'REMIND_HOUR', '24')
    err(cur, 'RV-191', proc, 'set_setting', 'SMS_URL', 'ftp://x')
    tomorrow = datetime.date.today() + datetime.timedelta(days=1)
    a = book(cur, setup, 'c1', at(tomorrow, 7), p_force='Y')
    later = book(cur, setup, 'c1', at(tomorrow + datetime.timedelta(days=1), 7), p_force='Y')     # (the day after: not yet)
    cur.execute("select appt_id, channel, sent_to from rv_remind_due where appt_id in (:1, :2)", [a, later])
    assert cur.fetchall() == [(a, 'SMS', '6900000101')]                                       # (no email)
    err(cur, 'RV-177', fn, 'remind_take', int, a, 'FAX', 'x')
    m = fn(cur, 'remind_take', int, a, 'SMS', '+306900000101')
    assert m and fn(cur, 'remind_take', int, a, 'SMS', '+306900000101') is None
    cur.execute("select count(*) from rv_remind_due where appt_id = :1", [a])
    assert cur.fetchone()[0] == 0                                                              # (being sent)
    proc(cur, 'remind_done', m, 'Y')
    cur.execute("select reminded from rv_agenda where id = :1", [a])
    assert cur.fetchone()[0] == 'SMS'
    proc(cur, 'move', a, at(tomorrow, 8), p_force='Y')
    cur.execute("select reminded from rv_agenda where id = :1", [a])
    assert cur.fetchone()[0] is None
    assert fn(cur, 'remind_take', int, a, 'SMS', '+306900000101') == m                        # (the new time)
    proc(cur, 'remind_done', m, 'N', 'HTTP 500')
    assert fn(cur, 'remind_take', int, a, 'SMS', '+306900000101') is None                    # (not at once)
    for tries in (1, 2):
        cur.execute("update rv_remind set taken_at = sysdate - 1 / 24 where id = :1", [m])
        assert fn(cur, 'remind_take', int, a, 'SMS', '+306900000101') == m
        proc(cur, 'remind_done', m, 'N', 'HTTP 500')
    cur.execute("update rv_remind set taken_at = sysdate - 1 / 24 where id = :1", [m])
    assert fn(cur, 'remind_take', int, a, 'SMS', '+306900000101') is None                    # (3 times: enough)
    cur.execute("select status, tries, error from rv_reminders where id = :1", [m])
    assert cur.fetchone() == ('F', 3, 'HTTP 500')
    proc(cur, 'set_client_remind', setup['c1'], 'N')
    proc(cur, 'move', a, at(tomorrow, 9), p_force='Y')
    cur.execute("select count(*) from rv_remind_due where appt_id = :1", [a])
    assert cur.fetchone()[0] == 0                                                              # (no longer agrees)
