"""k3s/: rv-api in the cluster of the lab (ship.sh, deploy.sh, rv-api.yaml): no password in them, the port 8700."""
import os
import shutil
import subprocess

import pytest

K3S = os.path.join(os.path.dirname(__file__), '..', 'k3s')


def read(name):
    return open(os.path.join(K3S, name), encoding='utf-8').read()


def test_the_scripts_are_bash():
    for f in ('ship.sh', 'deploy.sh'):
        subprocess.run(['bash', '-n', os.path.join(K3S, f)], check=True)
        assert os.access(os.path.join(K3S, f), os.X_OK), f


@pytest.mark.skipif(not shutil.which('shellcheck'), reason='no shellcheck')
def test_shellcheck():
    subprocess.run(['shellcheck', os.path.join(K3S, 'ship.sh'), os.path.join(K3S, 'deploy.sh')], check=True)


def test_the_manifest():
    yaml = pytest.importorskip('yaml')
    docs = [d for d in yaml.safe_load_all(read('rv-api.yaml')) if d]
    kinds = {d['kind']: d for d in docs}
    assert set(kinds) == {'Namespace', 'Deployment', 'Service', 'PodDisruptionBudget'}
    assert all(d['metadata'].get('namespace', 'rv') == 'rv' for d in docs)
    svc = kinds['Service']['spec']
    assert svc['type'] == 'LoadBalancer' and svc['ports'][0]['port'] == 8700 and svc['ports'][0]['targetPort'] == 8096
    c = kinds['Deployment']['spec']['template']['spec']['containers'][0]
    env = {e['name']: e for e in c['env']}
    assert c['image'] == 'localhost/rv/rv-api:@TAG@' and env['RV_DB_URL']['value'] == '@DB_URL@'
    assert env['RV_DB_PASSWORD']['valueFrom']['secretKeyRef'] == {'name': 'rv-db', 'key': 'password'}
    assert env['RV_BANK_URL']['value'] == 'http://bk-api.bank.svc.cluster.local'
    assert c['readinessProbe']['httpGet'] == {'path': '/api/health', 'port': 8096}


def test_ship_and_deploy_agree():
    s, d = read('ship.sh'), read('deploy.sh')
    assert 'IMAGE=localhost/rv/rv-api:$TAG' in s and 'rv-k3s' in s
    assert '(SERVICE_NAME=rv_rw)' in d and '"s#@TAG@#$TAG#g"' in d and 'N=rv' in d
    # the passwords: asked, from stdin to the Secret; never an argument, never a file of the repo
    assert 'read -rsp' in d and '--from-file=password=/dev/stdin' in d
    for t in (s, d, read('rv-api.yaml')):
        assert 'PASSWORD=' not in t.replace('RV_DB_PASSWORD', '')
    assert 'link' not in s + d


def test_the_image():
    t = open(os.path.join(K3S, '..', 'api', 'Dockerfile'), encoding='utf-8').read()
    assert 'COPY target/rv-api.jar' in t and 'USER rv' in t and '"ok\\":true' in t


def test_the_reminders():
    """the passwords of the reminders: the Secret rv-remind (optional: without it rv-api starts), asked with
    --remind (read -s), to kubectl on stdin; the timer only in the lab (appdr: 0)"""
    yaml = pytest.importorskip('yaml')
    c = [d for d in yaml.safe_load_all(read('rv-api.yaml')) if d and d['kind'] == 'Deployment'][0]
    env = {e['name']: e for e in c['spec']['template']['spec']['containers'][0]['env']}
    assert env['RV_SMS_PASSWORD']['valueFrom']['secretKeyRef'] == {'name': 'rv-remind', 'key': 'sms', 'optional': True}
    assert env['RV_SMTP_PASSWORD']['valueFrom']['secretKeyRef'] == {'name': 'rv-remind', 'key': 'smtp', 'optional': True}
    assert env['RV_REMIND_MINUTES']['value'] == '@REMIND_MINUTES@'
    d = read('deploy.sh')
    part = d[d.index('if [ "${2:-}" = --remind ]'):d.index('"s#@TAG@#$TAG#g"')]
    assert part.count('read -rsp') == 2 and '| $K apply -f -' in part and 'unset P1 P2' in part
    assert '--from-literal' not in d and '[ "$(hostname -s)" = appdr ] && REMIND_MINUTES=0' in d
    assert '"s#@REMIND_MINUTES@#$REMIND_MINUTES#g"' in d
