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
print('NOTICE_PASS')
