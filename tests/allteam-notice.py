import sys, os, secrets, hmac
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'/'ops'))
from allteam_hide_notice import notice, select_batch
key=secrets.token_hex(32)
os.environ['ALLTEAM_RESTORE_SIGNING_KEY']=key
r=dict(event=44,post=77,kst='12-13 20:00',written='12-13 19:30',board='team',tags=10,summary='hello <@here> 010-1234-5678 https://example.com',reason='인사글')
s=notice(r)
assert 'event=44#'+hmac.digest(key.encode(),b'allteam:v1:44','sha256').hex() in s
assert all(k in s for k in ['#77','19:30','20:00','야구','10개','인사글','/admin/reports'])
assert all(k not in s for k in ['@here','010-','example.com'])
assert select_batch([r,dict(r,event=43)],set())==[dict(r,event=43)]
assert select_batch([r],{44})==[]
# Exercise target validation without a cron installation, network, or delivery.
import json
import tempfile
from unittest.mock import patch
from types import SimpleNamespace
import allteam_hide_notice as app


def check_target(target, allowed):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        cron = root / 'cron'
        cron.mkdir()
        job = {'script': Path(app.__file__).name, 'deliver': target}
        (cron / 'jobs.json').write_text(json.dumps({'jobs':[job]}))
        with patch.dict(os.environ, HERMES_HOME=tmp), \
             patch.object(app.subprocess, 'run', return_value=SimpleNamespace(stdout='{"rows":[]}')), \
             patch.object(sys, 'argv', ['allteam_hide_notice.py']), patch('builtins.print') as output:
            try:
                app.main()
            except ValueError:
                if allowed:
                    raise
            else:
                assert allowed, target
            assert (cron / 'allteam-hide-notice.json').exists() == allowed
            output.assert_not_called()


with patch.dict(os.environ, HERMES_HOME=''), patch.object(app.subprocess, 'run') as query:
    try:
        app.main()
    except ValueError as exc:
        assert 'HERMES_HOME' in str(exc)
    else:
        raise AssertionError('missing profile must not fall back to the scripts directory')
    query.assert_not_called()

# Current delivery policy permits threads only, even in the review channel.
check_target('slack:C0CRZ6NNS1K', False)
check_target('slack:C0CRZ6NNS1K:1797082228.957319', True)
for target in ('slack:COTHER', 'slack:COTHER:1797082228.957319', 'slack:C0CRZ6NNS1K:',
               'slack:C0CRZ6NNS1K:bad', 'slack:C0CRZ6NNS1K:1797082228.957319:extra',
               'slack:C0CRZ6NNS1KX', 'slack:C0CRZ6NNS1K,slack:COTHER', '', None):
    check_target(target, False)
print('NOTICE_PASS')
