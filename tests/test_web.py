"""test_web.py -- the pages of rv-api (api/src/main/resources/web) in a real browser: the jar, the little bank and
the users of test_api.py; tests/web_check.js with Playwright (Chromium).

    RV_DSN=rv/<password>@localhost:1521/FREEPDB1 python3 -m pytest -q tests

Without RV_DSN, java, node or Playwright: skipped. The screenshots: RV_WEB_SHOTS=<folder>.
"""
import datetime
import json
import os
import shutil
import subprocess

import pytest

import test_api

HERE = os.path.dirname(os.path.abspath(__file__))
pytestmark = [test_api.pytestmark,
              pytest.mark.skipif(not shutil.which('node'), reason='node missing')]
env = test_api.env
tok = test_api.tok
place = test_api.place


def test_the_pages_in_a_browser(env, tok, place):
    if subprocess.run(['node', '-e', "require('playwright')"], capture_output=True).returncode:
        pytest.skip('no Playwright for node')
    phone = '6900000777'
    c = test_api.new_client(env, tok, 'Ήτα', phone=phone,
                            last_name='<img src=x onerror="window.__xss=1"> Πελάτης ' + test_api.TAG)
    # two X-rays of another client, the newer with a white box (the difference to be found): x 60-75%, y 20-40%
    c2 = test_api.new_client(env, tok, 'Θήτα', phone='6900000778')
    for name, spot, ago in (('πριν.png', None, 30), ('μετά.png', (0.6, 0.2, 0.75, 0.4), 5)):
        test_api.upload(env, tok['tst_doc'], c2['id'], test_api.png(400, 300, spot), kind='XRAY', file_name=name,
                        mime='image/png', taken_on=(datetime.date.today() - datetime.timedelta(ago)).isoformat())
    e = dict(os.environ, CLIENT2=str(c2['id']), BASE=env['base'], PWS=json.dumps(test_api.PW), DAY=test_api.MON.isoformat(),
             RES=str(place['doc']), RES_NAME='Ιατρός ' + test_api.TAG, SVC=str(place['svc']), CLIENT=str(c['id']),
             PHONE=phone, SHOTS=os.environ.get('RV_WEB_SHOTS', ''))
    r = subprocess.run(['node', os.path.join(HERE, 'web_check.js')], env=e, capture_output=True, text=True, timeout=240)
    print(r.stdout, r.stderr)
    assert r.returncode == 0, r.stdout[-6000:] + r.stderr
